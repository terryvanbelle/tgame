import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WishVisualSnapshot } from "../world/render.ts";

export interface WishEnvelope {
  id: string;
  createdAt: string;
  playerId: string;
  playerName: string;
  playerPos: { x: number; y: number };
  wishText: string;
  statusMessage: string;
  visualContext: WishVisualSnapshot;
}

export class WishQueue {
  readonly pendingDir: string;
  readonly appliedDir: string;
  readonly failedDir: string;
  private readonly allowlist: Set<string> | null;

  constructor(dataDir: string, allowlist?: readonly string[]) {
    const base = path.join(path.resolve(dataDir), "wishes");
    this.pendingDir = path.join(base, "pending");
    this.appliedDir = path.join(base, "applied");
    this.failedDir = path.join(base, "failed");

    const envList = process.env.TGAME_WISH_ALLOWLIST?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const effective = allowlist ?? (envList && envList.length > 0 ? envList : null);
    this.allowlist = effective ? new Set(effective) : null;
  }

  isAllowed(playerId: string, token?: string): boolean {
    if (!this.allowlist) return true;
    return this.allowlist.has(playerId) || (token ? this.allowlist.has(token) : false);
  }

  enqueue(opts: {
    playerId: string;
    playerToken?: string;
    playerName: string;
    playerPos: { x: number; y: number };
    wishText: string;
    statusMessage: string;
    visualContext: WishVisualSnapshot;
  }): WishEnvelope | null {
    const trimmed = opts.wishText.trim();
    if (!trimmed) return null;
    if (!this.isAllowed(opts.playerId, opts.playerToken)) {
      return null;
    }

    fs.mkdirSync(this.pendingDir, { recursive: true });
    const id = `w_${crypto.randomBytes(4).toString("hex")}`;
    const createdAt = new Date().toISOString();
    const envelope: WishEnvelope = {
      id,
      createdAt,
      playerId: opts.playerId,
      playerName: opts.playerName,
      playerPos: opts.playerPos,
      wishText: trimmed,
      statusMessage: opts.statusMessage,
      visualContext: opts.visualContext,
    };

    const fileName = `${Date.now()}_${id}.json`;
    const filePath = path.join(this.pendingDir, fileName);
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(envelope, null, 2) + "\n", "utf8");
    fs.renameSync(tmpPath, filePath);
    return envelope;
  }

  listPendingFiles(): string[] {
    if (!fs.existsSync(this.pendingDir)) return [];
    return fs
      .readdirSync(this.pendingDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => path.join(this.pendingDir, f));
  }

  readEnvelope(filePath: string): WishEnvelope {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as WishEnvelope;
  }

  archive(filePath: string, outcome: "applied" | "failed", diagnostics?: Record<string, unknown>): string {
    const destDir = outcome === "applied" ? this.appliedDir : this.failedDir;
    fs.mkdirSync(destDir, { recursive: true });
    const baseName = path.basename(filePath);
    const destPath = path.join(destDir, baseName);

    if (diagnostics) {
      const envelope = this.readEnvelope(filePath);
      const enriched = { ...envelope, outcome, diagnostics, archivedAt: new Date().toISOString() };
      fs.writeFileSync(destPath, JSON.stringify(enriched, null, 2) + "\n", "utf8");
      fs.unlinkSync(filePath);
    } else {
      fs.renameSync(filePath, destPath);
    }
    return destPath;
  }
}
