import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDefaultAgentRunner, type AgentRunner } from "./agentRunner.ts";
import { StateStore } from "./stateStore.ts";
import { UsageTracker } from "./usageTracker.ts";
import { WishQueue, type WishEnvelope } from "./wishQueue.ts";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const PROTECTED_PREFIXES = ["src/core/", "package.json", "scripts/"];

export interface WishWorkerOptions {
  repoRoot?: string;
  dataDir?: string;
  runner?: AgentRunner;
  maxRepairAttempts?: number;
  allowCoreEdits?: boolean;
}

export interface WishProcessResult {
  wishId: string;
  status: "applied" | "failed";
  commitHash?: string;
  reason?: string;
}

function runCmd(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): { ok: boolean; output: string } {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: 2 * 60 * 1000,
    maxBuffer: 10 * 1024 * 1024,
  });
  const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  return { ok: res.status === 0, output };
}

export function formatWishPrompt(envelope: WishEnvelope, repairError?: string): string {
  const legendLines = envelope.visualContext.legend
    .map((l) => `  ${l.glyph} = ${l.name} (${l.terrain}, ${l.passable ? "passable" : "impassable"})`)
    .join("\n");

  const nearbyLines = envelope.visualContext.nearbyTiles
    .map((t) => `(${t.dx},${t.dy}): ${t.terrain}`)
    .join(", ");

  let prompt = [
    `Player "${envelope.playerName}" (${envelope.playerId}) at (${envelope.playerPos.x}, ${envelope.playerPos.y}) whispered this wish:`,
    "",
    `> ${envelope.wishText}`,
    "",
    "Viewport snapshot around the player (@ = player at center):",
    "```",
    envelope.visualContext.asciiMap,
    "```",
    "",
    "Visible terrain legend:",
    legendLines,
    "",
    `Immediate 3x3 tiles: ${nearbyLines}`,
    envelope.statusMessage ? `Current HUD status: ${envelope.statusMessage}` : "",
    "",
    "Implement this wish cleanly inside `src/world/` (and add/update tests in `tests/`).",
    "Do not ask questions or expect a reply. Make the new behavior organically discoverable in-world.",
  ]
    .filter(Boolean)
    .join("\n");

  if (repairError) {
    prompt += `\n\nThe previous attempt failed verification. Fix the following error:\n\`\`\`\n${repairError.slice(-3000)}\n\`\`\``;
  }

  return prompt;
}

export function checkDiffGuardrails(worktreeDir: string, allowCoreEdits: boolean): string | null {
  const res = spawnSync("git", ["status", "--porcelain"], {
    cwd: worktreeDir,
    encoding: "utf8",
    timeout: 30_000,
  });
  if (res.status !== 0) return `git status failed: ${res.stderr ?? ""}`;

  const rawLines = (res.stdout ?? "").split(/\r?\n/).filter((l) => l.length > 0);
  if (rawLines.length === 0) return "No files were modified by the agent.";

  const changedFiles = rawLines
    .map((line) => {
      const pathPart = line.slice(3).trim();
      // Handle rename lines ("old -> new")
      const arrowIdx = pathPart.indexOf(" -> ");
      return arrowIdx >= 0 ? pathPart.slice(arrowIdx + 4) : pathPart;
    })
    .filter(Boolean);

  if (!allowCoreEdits) {
    const violations = changedFiles.filter((file) =>
      PROTECTED_PREFIXES.some((prefix) => file === prefix || file.startsWith(prefix)),
    );
    if (violations.length > 0) {
      return `Protected core files modified without authorization: ${violations.join(", ")}`;
    }
  }

  return null;
}

export class WishWorker {
  private readonly repoRoot: string;
  private readonly dataDir: string;
  private readonly queue: WishQueue;
  private readonly store: StateStore;
  private readonly usageTracker: UsageTracker;
  private readonly runner: AgentRunner;
  private readonly maxRepairAttempts: number;
  private readonly allowCoreEdits: boolean;

  constructor(options: WishWorkerOptions = {}) {
    this.repoRoot = path.resolve(options.repoRoot ?? ROOT);
    this.dataDir = path.resolve(options.dataDir ?? process.env.TGAME_DATA_DIR ?? path.join(this.repoRoot, "data"));
    this.queue = new WishQueue(this.dataDir);
    this.store = new StateStore(this.dataDir);
    this.usageTracker = new UsageTracker({ dataDir: this.dataDir });
    this.runner = options.runner ?? createDefaultAgentRunner();
    this.maxRepairAttempts = options.maxRepairAttempts ?? 3;
    this.allowCoreEdits = options.allowCoreEdits ?? false;
  }

  private getCurrentBranch(): string {
    const res = runCmd("git", ["rev-parse", "--abbrev-ref", "HEAD"], this.repoRoot);
    return res.ok && res.output.trim() ? res.output.trim() : "main";
  }

  private signalSupervisorSwap(commitHash: string): void {
    const signalFile = path.join(this.dataDir, ".swap-requested");
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(
      signalFile,
      JSON.stringify({ commitHash, requestedAt: new Date().toISOString() }, null, 2) + "\n",
      "utf8",
    );
  }

  async processNextWish(): Promise<WishProcessResult | null> {
    const pending = this.queue.listPendingFiles();
    if (pending.length === 0) return null;

    const quota = this.usageTracker.getQuotaStatus();
    if (quota.level === "exhausted") {
      return null;
    }

    const wishPath = pending[0]!;
    const envelope = this.queue.readEnvelope(wishPath);
    const branch = this.getCurrentBranch();
    const worktreesRoot = path.join(this.repoRoot, ".worktrees");
    const worktreeDir = path.join(worktreesRoot, envelope.id);
    const snapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), `tgame-smoke-${envelope.id}-`));
    const systemGuidePath = path.join(this.repoRoot, "AGENT_GUIDE.md");
    const systemGuide = fs.existsSync(systemGuidePath) ? fs.readFileSync(systemGuidePath, "utf8") : "";

    fs.mkdirSync(worktreesRoot, { recursive: true });
    const addWt = runCmd("git", ["worktree", "add", "--detach", worktreeDir, "HEAD"], this.repoRoot);
    if (!addWt.ok) {
      this.queue.archive(wishPath, "failed", { error: `git worktree add failed: ${addWt.output}` });
      return { wishId: envelope.id, status: "failed", reason: addWt.output };
    }

    try {
      this.store.snapshotTo(snapshotDir);

      let lastError: string | undefined;
      for (let attempt = 1; attempt <= this.maxRepairAttempts; attempt++) {
        const prompt = formatWishPrompt(envelope, lastError);
        const runResult = await this.runner.run({ worktreeDir, prompt, systemGuide });

        this.usageTracker.record({
          source: "wish",
          inputTokens: runResult.inputTokens,
          outputTokens: runResult.outputTokens,
          providerResetAtMs: runResult.providerResetAtMs,
        });

        if (!runResult.ok) {
          lastError = runResult.error ?? "Agent run failed";
          continue;
        }

        const guardrailError = checkDiffGuardrails(worktreeDir, this.allowCoreEdits);
        if (guardrailError) {
          lastError = guardrailError;
          continue;
        }

        const typecheck = runCmd("npm", ["run", "typecheck"], worktreeDir);
        if (!typecheck.ok) {
          lastError = `typecheck failed:\n${typecheck.output}`;
          continue;
        }

        const build = runCmd("npm", ["run", "build"], worktreeDir);
        if (!build.ok) {
          lastError = `build failed:\n${build.output}`;
          continue;
        }

        const test = runCmd("npm", ["test"], worktreeDir, {
          TGAME_SMOKE_DATA_DIR: snapshotDir,
        });
        if (!test.ok) {
          lastError = `tests failed:\n${test.output}`;
          continue;
        }

        // Commit inside worktree and fast-forward main repo branch
        runCmd("git", ["add", "-A"], worktreeDir);
        const shortWish = envelope.wishText.replace(/\s+/g, " ").slice(0, 72);
        const commitMsg = `wish: ${shortWish} (${envelope.id})`;
        const commit = runCmd("git", ["commit", "-m", commitMsg], worktreeDir);
        if (!commit.ok) {
          lastError = `git commit failed:\n${commit.output}`;
          continue;
        }

        const rev = runCmd("git", ["rev-parse", "HEAD"], worktreeDir);
        const commitHash = rev.output.trim();

        const ff = runCmd("git", ["merge", "--ff-only", commitHash], this.repoRoot);
        if (!ff.ok) {
          lastError = `fast-forward to ${branch} failed:\n${ff.output}`;
          continue;
        }

        // Rebuild client in primary repo root before hot-swap
        runCmd("npm", ["run", "build"], this.repoRoot);

        this.queue.archive(wishPath, "applied", { commitHash, attempt, summary: runResult.summary });
        this.signalSupervisorSwap(commitHash);
        return { wishId: envelope.id, status: "applied", commitHash };
      }

      this.queue.archive(wishPath, "failed", { error: lastError ?? "Exceeded repair attempts" });
      return { wishId: envelope.id, status: "failed", reason: lastError };
    } finally {
      runCmd("git", ["worktree", "remove", "--force", worktreeDir], this.repoRoot);
      fs.rmSync(snapshotDir, { recursive: true, force: true });
    }
  }

  startPolling(intervalMs = 3000): () => void {
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void this.processNextWish()
        .catch((err) => console.error("[wish-worker] error:", err))
        .finally(() => {
          busy = false;
        });
    }, intervalMs);

    return () => clearInterval(timer);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const worker = new WishWorker();
  console.log("[wish-worker] watching for pending wishes...");
  const stop = worker.startPolling();
  const shutdown = () => {
    stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
