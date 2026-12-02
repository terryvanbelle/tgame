import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const DATA_DIR = path.resolve(process.env.TGAME_DATA_DIR ?? path.join(ROOT, "data"));
const SWAP_SIGNAL_FILE = path.join(DATA_DIR, ".swap-requested");
const HEALTH_WINDOW_MS = 5_000;

function getHeadCommit(): string | null {
  const res = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim() : null;
}

function rollbackToCommit(commitHash: string): boolean {
  console.error(`[supervisor] Rolling back to last known-good commit ${commitHash}...`);
  const res = spawnSync("git", ["reset", "--hard", commitHash], { cwd: ROOT, encoding: "utf8" });
  if (res.status !== 0) {
    console.error("[supervisor] Rollback failed:", res.stderr);
    return false;
  }
  spawnSync("npm", ["run", "build"], { cwd: ROOT, stdio: "inherit" });
  return true;
}

class Supervisor {
  private child: ChildProcess | null = null;
  private lastKnownGoodCommit: string | null = getHeadCommit();
  private startedAt = 0;
  private swapping = false;
  private shuttingDown = false;
  private healthTimer: NodeJS.Timeout | null = null;

  start(): void {
    this.spawnServer();

    const pollTimer = setInterval(() => {
      if (this.swapping || this.shuttingDown) return;
      if (fs.existsSync(SWAP_SIGNAL_FILE)) {
        try {
          fs.unlinkSync(SWAP_SIGNAL_FILE);
        } catch {
          // Ignore race
        }
        void this.hotSwap();
      }
    }, 1000);

    process.on("SIGUSR2", () => {
      if (!this.swapping && !this.shuttingDown) {
        void this.hotSwap();
      }
    });

    const shutdown = () => {
      this.shuttingDown = true;
      clearInterval(pollTimer);
      if (this.healthTimer) clearTimeout(this.healthTimer);
      if (this.child && !this.child.killed) {
        this.child.kill("SIGTERM");
      }
      setTimeout(() => process.exit(0), 500);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }

  private spawnServer(): void {
    this.startedAt = Date.now();
    const child = spawn(process.execPath, [path.join(ROOT, "src", "core", "server.ts")], {
      cwd: ROOT,
      stdio: "inherit",
      env: process.env,
    });
    this.child = child;

    if (this.healthTimer) clearTimeout(this.healthTimer);
    this.healthTimer = setTimeout(() => {
      if (this.child === child && !child.killed) {
        const head = getHeadCommit();
        if (head) this.lastKnownGoodCommit = head;
      }
    }, HEALTH_WINDOW_MS);

    child.on("exit", (code, signal) => {
      if (this.healthTimer) clearTimeout(this.healthTimer);
      if (this.shuttingDown || this.swapping) return;

      const uptime = Date.now() - this.startedAt;
      console.error(`[supervisor] Server exited unexpectedly (code=${code}, signal=${signal}, uptime=${uptime}ms)`);

      const currentHead = getHeadCommit();
      if (
        uptime < HEALTH_WINDOW_MS &&
        this.lastKnownGoodCommit &&
        currentHead &&
        currentHead !== this.lastKnownGoodCommit
      ) {
        rollbackToCommit(this.lastKnownGoodCommit);
      }

      setTimeout(() => {
        if (!this.shuttingDown) this.spawnServer();
      }, 500);
    });
  }

  private async hotSwap(): Promise<void> {
    this.swapping = true;
    console.log("[supervisor] Hot-swapping server to new verified build...");

    const oldChild = this.child;
    if (oldChild && !oldChild.killed) {
      await new Promise<void>((resolve) => {
        const forceTimer = setTimeout(() => {
          oldChild.kill("SIGKILL");
          resolve();
        }, 4000);
        oldChild.once("exit", () => {
          clearTimeout(forceTimer);
          resolve();
        });
        oldChild.kill("SIGTERM");
      });
    }

    this.swapping = false;
    if (!this.shuttingDown) {
      this.spawnServer();
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const supervisor = new Supervisor();
  supervisor.start();
}
