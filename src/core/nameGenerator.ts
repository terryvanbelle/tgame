import { pickPlayerColor, pickRandomStarterName } from "../world/entities.ts";
import type { UsageTracker } from "./usageTracker.ts";

export interface GeneratedIdentity {
  name: string;
  color: string;
  source: "llm" | "table";
}

function sanitizeCandidateName(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^["'`*#\-\s]+|["'`*#\s.,!?:;]+$/g, "")
    .split(/\s+/)[0];
  if (!cleaned) return null;
  if (!/^[A-Za-z][A-Za-z'-]{1,15}$/.test(cleaned)) return null;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/**
 * Generates a starter player name and color dynamically at initial join time.
 * Uses a fast Gemini API call when GEMINI_API_KEY is configured (with a short
 * timeout so joining never stalls), otherwise picks randomly from the built-in
 * table of evocative names and high-contrast colors.
 */
export async function generateRuntimeIdentity(opts: {
  existingNames: ReadonlySet<string>;
  existingColors: ReadonlySet<string>;
  usageTracker?: UsageTracker;
  timeoutMs?: number;
}): Promise<GeneratedIdentity> {
  const color = pickPlayerColor(opts.existingColors);
  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey && process.env.TGAME_DISABLE_LLM_NAMES !== "1") {
    const model = process.env.TGAME_NAME_MODEL ?? "gemini-2.5-flash";
    const timeoutMs = opts.timeoutMs ?? 1800;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const avoid = [...opts.existingNames].slice(0, 20).join(", ");
      const prompt =
        "Invent a single evocative, classic fantasy/MUD wanderer first name (one word, 3-10 letters, no punctuation). " +
        (avoid ? `Avoid these taken names: ${avoid}. ` : "") +
        "Reply with ONLY the name.";

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 16, temperature: 1.0 },
        }),
        signal: controller.signal,
      });

      if (res.ok) {
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        };

        if (opts.usageTracker && json.usageMetadata) {
          opts.usageTracker.record({
            source: "name_gen",
            inputTokens: json.usageMetadata.promptTokenCount ?? 0,
            outputTokens: json.usageMetadata.candidatesTokenCount ?? 0,
          });
        }

        const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
        const candidate = sanitizeCandidateName(text);
        if (candidate && !opts.existingNames.has(candidate)) {
          return { name: candidate, color, source: "llm" };
        }
      }
    } catch {
      // Fall through cleanly to local name table on timeout or offline error
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    name: pickRandomStarterName(opts.existingNames),
    color,
    source: "table",
  };
}
