import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface AgentRunRequest {
  worktreeDir: string;
  prompt: string;
  systemGuide: string;
}

export interface AgentRunResult {
  ok: boolean;
  summary: string;
  inputTokens: number;
  outputTokens: number;
  providerResetAtMs?: number;
  error?: string;
}

export interface AgentRunner {
  readonly kind: string;
  run(request: AgentRunRequest): Promise<AgentRunResult>;
}

/**
 * Invokes the locally installed headless `gemini` CLI using the host's signed-in
 * Google/Gemini account (automatically respecting consumer/plan 5h & weekly limits).
 */
export class GeminiCliRunner implements AgentRunner {
  readonly kind = "gemini-cli";
  private readonly bin: string;

  constructor(bin = process.env.TGAME_GEMINI_BIN ?? "gemini") {
    this.bin = bin;
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const combinedPrompt = `${request.systemGuide}\n\n---\n\n${request.prompt}`;
    const res = spawnSync(this.bin, ["-p", combinedPrompt, "--yolo"], {
      cwd: request.worktreeDir,
      encoding: "utf8",
      timeout: 5 * 60 * 1000,
      maxBuffer: 10 * 1024 * 1024,
    });

    if (res.error) {
      return {
        ok: false,
        summary: "",
        inputTokens: 0,
        outputTokens: 0,
        error: res.error.message,
      };
    }

    const stdout = res.stdout ?? "";
    const stderr = res.stderr ?? "";

    // Heuristic token estimate if CLI doesn't emit structured token counts
    const estInput = Math.ceil(combinedPrompt.length / 4);
    const estOutput = Math.ceil(stdout.length / 4);

    if (res.status !== 0) {
      const rateLimited = /429|quota|rate limit/i.test(stderr + stdout);
      return {
        ok: false,
        summary: stdout.slice(-1000),
        inputTokens: estInput,
        outputTokens: estOutput,
        providerResetAtMs: rateLimited ? Date.now() + 15 * 60 * 1000 : undefined,
        error: stderr || `gemini exited with code ${res.status}`,
      };
    }

    return {
      ok: true,
      summary: stdout.slice(-1000),
      inputTokens: estInput,
      outputTokens: estOutput,
    };
  }
}

/**
 * Direct Gemini REST API runner with a minimal file read/write/list tool loop
 * using GEMINI_API_KEY (zero external SDK dependencies).
 */
export class GeminiApiRunner implements AgentRunner {
  readonly kind = "gemini-api";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly maxTurns: number;

  constructor(apiKey: string, model = process.env.TGAME_WISH_MODEL ?? "gemini-2.5-pro", maxTurns = 16) {
    this.apiKey = apiKey;
    this.model = model;
    this.maxTurns = maxTurns;
  }

  private resolveSafePath(worktreeDir: string, relPath: string): string {
    const resolved = path.resolve(worktreeDir, relPath);
    const root = path.resolve(worktreeDir);
    if (!resolved.startsWith(root + path.sep) && resolved !== root) {
      throw new Error(`Path escapes worktree: ${relPath}`);
    }
    return resolved;
  }

  private executeTool(worktreeDir: string, name: string, args: Record<string, unknown>): Record<string, unknown> {
    try {
      if (name === "list_files") {
        const dir = this.resolveSafePath(worktreeDir, String(args.dir ?? "."));
        const entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({
          name: e.name,
          isDir: e.isDirectory(),
        }));
        return { entries };
      }
      if (name === "read_file") {
        const file = this.resolveSafePath(worktreeDir, String(args.path ?? ""));
        return { content: fs.readFileSync(file, "utf8") };
      }
      if (name === "write_file") {
        const file = this.resolveSafePath(worktreeDir, String(args.path ?? ""));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, String(args.content ?? ""), "utf8");
        return { ok: true };
      }
      return { error: `Unknown tool: ${name}` };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const tools = [
      {
        functionDeclarations: [
          {
            name: "list_files",
            description: "List files in a directory inside the repository.",
            parameters: {
              type: "OBJECT",
              properties: { dir: { type: "STRING" } },
            },
          },
          {
            name: "read_file",
            description: "Read a UTF-8 file inside the repository.",
            parameters: {
              type: "OBJECT",
              properties: { path: { type: "STRING" } },
              required: ["path"],
            },
          },
          {
            name: "write_file",
            description: "Write a UTF-8 file inside the repository.",
            parameters: {
              type: "OBJECT",
              properties: { path: { type: "STRING" }, content: { type: "STRING" } },
              required: ["path", "content"],
            },
          },
        ],
      },
    ];

    const contents: unknown[] = [{ role: "user", parts: [{ text: request.prompt }] }];
    let totalIn = 0;
    let totalOut = 0;
    let lastText = "";

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    for (let turn = 0; turn < this.maxTurns; turn++) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.systemGuide }] },
          contents,
          tools,
        }),
      });

      if (res.status === 429) {
        return {
          ok: false,
          summary: lastText,
          inputTokens: totalIn,
          outputTokens: totalOut,
          providerResetAtMs: Date.now() + 15 * 60 * 1000,
          error: "HTTP 429 rate/quota limit reached",
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          summary: lastText,
          inputTokens: totalIn,
          outputTokens: totalOut,
          error: `Gemini API HTTP ${res.status}: ${await res.text()}`,
        };
      }

      const json = (await res.json()) as {
        candidates?: Array<{
          content?: {
            role?: string;
            parts?: Array<{
              text?: string;
              functionCall?: { name: string; args?: Record<string, unknown> };
            }>;
          };
        }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };

      totalIn += json.usageMetadata?.promptTokenCount ?? 0;
      totalOut += json.usageMetadata?.candidatesTokenCount ?? 0;

      const modelContent = json.candidates?.[0]?.content;
      const parts = modelContent?.parts ?? [];
      contents.push({ role: "model", parts });

      const calls = parts.filter((p) => p.functionCall);
      for (const p of parts) {
        if (p.text) lastText = p.text;
      }

      if (calls.length === 0) {
        return { ok: true, summary: lastText, inputTokens: totalIn, outputTokens: totalOut };
      }

      const responseParts = calls.map((c) => {
        const fc = c.functionCall!;
        const result = this.executeTool(request.worktreeDir, fc.name, fc.args ?? {});
        return { functionResponse: { name: fc.name, response: result } };
      });
      contents.push({ role: "user", parts: responseParts });
    }

    return {
      ok: true,
      summary: lastText || "Reached max tool turns",
      inputTokens: totalIn,
      outputTokens: totalOut,
    };
  }
}

/**
 * Deterministic zero-token runner for automated pipeline tests.
 */
export class MockAgentRunner implements AgentRunner {
  readonly kind = "mock";
  private readonly handler: (request: AgentRunRequest) => Promise<AgentRunResult> | AgentRunResult;

  constructor(handler: (request: AgentRunRequest) => Promise<AgentRunResult> | AgentRunResult) {
    this.handler = handler;
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    return await this.handler(request);
  }
}

export function createDefaultAgentRunner(): AgentRunner {
  const mode = process.env.TGAME_AGENT_RUNNER;
  if (mode === "api" || (!mode && process.env.GEMINI_API_KEY)) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      throw new Error("TGAME_AGENT_RUNNER=api requires GEMINI_API_KEY");
    }
    return new GeminiApiRunner(key);
  }
  return new GeminiCliRunner();
}
