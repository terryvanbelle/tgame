import fs from "node:fs";
import path from "node:path";
import type { WishQuotaStatus } from "../shared/protocol.ts";

export interface UsageEntry {
  ts: number;
  source: "wish" | "name_gen" | "other";
  inputTokens: number;
  outputTokens: number;
  /** Optional provider-reported window utilization (0..1) or reset epoch ms. */
  providerFiveHourRatio?: number;
  providerWeeklyRatio?: number;
  providerResetAtMs?: number;
}

export interface UsageTrackerConfig {
  dataDir: string;
  /** Soft rolling 5-hour token budget (default 500k tokens). */
  fiveHourTokenLimit?: number;
  /** Soft rolling 7-day token budget (default 5M tokens). */
  weeklyTokenLimit?: number;
  /** Ratio at which subtle warning appears when opening '/' (default 0.8). */
  warningThreshold?: number;
}

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function formatDuration(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export class UsageTracker {
  private readonly usageFile: string;
  private readonly fiveHourLimit: number;
  private readonly weeklyLimit: number;
  private readonly warningThreshold: number;

  constructor(config: UsageTrackerConfig) {
    this.usageFile = path.join(path.resolve(config.dataDir), "usage.jsonl");
    this.fiveHourLimit =
      config.fiveHourTokenLimit ??
      (Number(process.env.TGAME_5H_TOKEN_LIMIT) || 500_000);
    this.weeklyLimit =
      config.weeklyTokenLimit ??
      (Number(process.env.TGAME_WEEKLY_TOKEN_LIMIT) || 5_000_000);
    this.warningThreshold = config.warningThreshold ?? 0.8;
  }

  record(entry: Omit<UsageEntry, "ts"> & { ts?: number }): void {
    const full: UsageEntry = {
      ts: entry.ts ?? Date.now(),
      source: entry.source,
      inputTokens: Math.max(0, Math.floor(entry.inputTokens)),
      outputTokens: Math.max(0, Math.floor(entry.outputTokens)),
      providerFiveHourRatio: entry.providerFiveHourRatio,
      providerWeeklyRatio: entry.providerWeeklyRatio,
      providerResetAtMs: entry.providerResetAtMs,
    };
    fs.mkdirSync(path.dirname(this.usageFile), { recursive: true });
    fs.appendFileSync(this.usageFile, JSON.stringify(full) + "\n", "utf8");
  }

  readEntries(nowMs = Date.now()): UsageEntry[] {
    if (!fs.existsSync(this.usageFile)) return [];
    const cutoff = nowMs - SEVEN_DAYS_MS;
    const lines = fs.readFileSync(this.usageFile, "utf8").split("\n");
    const out: UsageEntry[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as UsageEntry;
        if (typeof parsed.ts === "number" && parsed.ts >= cutoff) {
          out.push(parsed);
        }
      } catch {
        // Ignore malformed lines
      }
    }
    return out;
  }

  getQuotaStatus(nowMs = Date.now()): WishQuotaStatus {
    const entries = this.readEntries(nowMs);
    const fiveHourCutoff = nowMs - FIVE_HOURS_MS;

    let fiveHourTokens = 0;
    let weeklyTokens = 0;
    let oldestFiveHourTs: number | null = null;
    let oldestWeeklyTs: number | null = null;
    let latestProviderFiveHour: number | undefined;
    let latestProviderWeekly: number | undefined;
    let activeProviderResetAt: number | undefined;

    for (const e of entries) {
      const tokens = (e.inputTokens || 0) + (e.outputTokens || 0);
      weeklyTokens += tokens;
      if (oldestWeeklyTs === null || e.ts < oldestWeeklyTs) oldestWeeklyTs = e.ts;

      if (e.ts >= fiveHourCutoff) {
        fiveHourTokens += tokens;
        if (oldestFiveHourTs === null || e.ts < oldestFiveHourTs) oldestFiveHourTs = e.ts;
        if (typeof e.providerFiveHourRatio === "number") {
          latestProviderFiveHour = e.providerFiveHourRatio;
        }
      }
      if (typeof e.providerWeeklyRatio === "number") {
        latestProviderWeekly = e.providerWeeklyRatio;
      }
      if (typeof e.providerResetAtMs === "number" && e.providerResetAtMs > nowMs) {
        activeProviderResetAt = e.providerResetAtMs;
      }
    }

    const fiveHourRatio = Math.max(
      this.fiveHourLimit > 0 ? fiveHourTokens / this.fiveHourLimit : 0,
      latestProviderFiveHour ?? 0,
    );
    const weeklyRatio = Math.max(
      this.weeklyLimit > 0 ? weeklyTokens / this.weeklyLimit : 0,
      latestProviderWeekly ?? 0,
    );

    if (activeProviderResetAt && activeProviderResetAt > nowMs) {
      return {
        level: "exhausted",
        hint: `LLM quota paused — resets in ${formatDuration(activeProviderResetAt - nowMs)}`,
      };
    }

    if (weeklyRatio >= 1) {
      const resetMs = oldestWeeklyTs ? Math.max(60_000, oldestWeeklyTs + SEVEN_DAYS_MS - nowMs) : 3_600_000;
      return {
        level: "exhausted",
        hint: `weekly quota reached — resets in ${formatDuration(resetMs)}`,
      };
    }

    if (fiveHourRatio >= 1) {
      const resetMs = oldestFiveHourTs ? Math.max(60_000, oldestFiveHourTs + FIVE_HOURS_MS - nowMs) : 600_000;
      return {
        level: "exhausted",
        hint: `5h quota reached — resets in ${formatDuration(resetMs)}`,
      };
    }

    if (weeklyRatio >= this.warningThreshold || fiveHourRatio >= this.warningThreshold) {
      if (weeklyRatio >= fiveHourRatio) {
        return {
          level: "warning",
          hint: `weekly usage ~${Math.round(weeklyRatio * 100)}%`,
        };
      }
      return {
        level: "warning",
        hint: `5h usage ~${Math.round(fiveHourRatio * 100)}%`,
      };
    }

    return { level: "ok" };
  }
}
