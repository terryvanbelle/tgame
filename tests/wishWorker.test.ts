import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MockAgentRunner } from "../src/core/agentRunner.ts";
import { StateStore } from "../src/core/stateStore.ts";
import { WishQueue } from "../src/core/wishQueue.ts";
import { checkDiffGuardrails, formatWishPrompt, WishWorker } from "../src/core/wishWorker.ts";
import { WorldSimulation } from "../src/world/simulation.ts";

function git(args: string[], cwd: string): void {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
}

test(
  "WishWorker executes full isolated worktree pipeline, enforces diff guardrails, commits, and signals swap",
  { skip: Boolean(process.env.TGAME_SMOKE_DATA_DIR) },
  async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tgame-worker-e2e-"));
  const repoDir = path.join(tmpRoot, "repo");
  const dataDir = path.join(tmpRoot, "data");

  try {
    // Copy current repo files (excluding .git, data, dist, .worktrees) into a fresh test git repo
    fs.mkdirSync(repoDir, { recursive: true });
    const sourceRoot = path.resolve(import.meta.dirname, "..");
    for (const entry of fs.readdirSync(sourceRoot)) {
      if ([".git", "data", "dist", ".worktrees", "node_modules"].includes(entry)) continue;
      fs.cpSync(path.join(sourceRoot, entry), path.join(repoDir, entry), { recursive: true });
    }

    git(["init", "-b", "main"], repoDir);
    git(["config", "user.name", "Test Bot"], repoDir);
    git(["config", "user.email", "test@example.com"], repoDir);
    git(["add", "-A"], repoDir);
    git(["commit", "-m", "init"], repoDir);

    // Prepare persisted live world state + a pending wish
    const sim = new WorldSimulation({ seed: 1234 });
    const { player } = sim.joinOrResumePlayer({ preferredName: "Pioneer" });
    const store = new StateStore(dataDir);
    store.save(sim.exportState());

    const queue = new WishQueue(dataDir);
    const snap = sim.buildWishSnapshot(player.id)!;
    const envelope = queue.enqueue({
      playerId: player.id,
      playerName: "Pioneer",
      playerPos: { x: player.x, y: player.y },
      wishText: "Add a gentle breeze message in the HUD",
      statusMessage: "",
      visualContext: snap,
    })!;

    const formatted = formatWishPrompt(envelope);
    assert.match(formatted, /Add a gentle breeze message/);
    assert.match(formatted, /@/);

    // First attempt deliberately violates protected core guardrail; second attempt writes cleanly to src/world/
    let attempts = 0;
    const runner = new MockAgentRunner(({ worktreeDir }) => {
      attempts++;
      if (attempts === 1) {
        fs.appendFileSync(path.join(worktreeDir, "src", "core", "server.ts"), "\n// unauthorized\n");
        assert.match(checkDiffGuardrails(worktreeDir, false) ?? "", /Protected core files/);
        return { ok: true, summary: "bad edit", inputTokens: 100, outputTokens: 20 };
      }

      // Revert unauthorized core edit and add a clean world feature instead
      git(["checkout", "--", "src/core/server.ts"], worktreeDir);
      fs.writeFileSync(
        path.join(worktreeDir, "src", "world", "features", "breeze.ts"),
        [
          `import type { WorldFeature } from "./index.ts";`,
          `export const breezeFeature: WorldFeature = {`,
          `  name: "breeze",`,
          `  contributeHud: () => ["A cool breeze blows."],`,
          `};`,
          "",
        ].join("\n"),
        "utf8",
      );
      return { ok: true, summary: "added breeze feature", inputTokens: 200, outputTokens: 50 };
    });

    const worker = new WishWorker({
      repoRoot: repoDir,
      dataDir,
      runner,
      maxRepairAttempts: 3,
    });

    const result = await worker.processNextWish();
    assert.ok(result);
    assert.equal(result.status, "applied", `Expected applied, got: ${result.reason}`);
    assert.equal(attempts, 2);
    assert.ok(result.commitHash && result.commitHash.length >= 7);

    // Verify file landed on main repo, wish archived, and swap signal created
    assert.equal(fs.existsSync(path.join(repoDir, "src", "world", "features", "breeze.ts")), true);
    assert.equal(queue.listPendingFiles().length, 0);
    assert.equal(fs.existsSync(path.join(dataDir, ".swap-requested")), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
