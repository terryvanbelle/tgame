import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { StateStore } from "../src/core/stateStore.ts";
import { UsageTracker } from "../src/core/usageTracker.ts";
import { WishQueue } from "../src/core/wishQueue.ts";
import { WorldSimulation } from "../src/world/simulation.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("StateStore persists and restores world metadata, sparse chunk deltas, and entities", () => {
  const dir = makeTempDir("tgame-store-");
  try {
    const store = new StateStore(dir);
    const sim1 = new WorldSimulation({ seed: 777 });
    const { player } = sim1.joinOrResumePlayer({ preferredName: "Archivist" });

    sim1.setTile(player.x + 2, player.y - 1, "volcanic_basalt");
    sim1.globals.season = "autumn";

    const dirty = sim1.consumeDirtyChunkKeys();
    store.save(sim1.exportState(), dirty);

    const loaded = store.load();
    assert.ok(loaded);
    const sim2 = new WorldSimulation({ state: loaded });

    assert.equal(sim2.seed, 777);
    assert.equal(sim2.globals.season, "autumn");
    assert.equal(sim2.getTile(player.x + 2, player.y - 1), "volcanic_basalt");
    assert.ok(sim2.getEntityById(player.id));

    // Verify snapshotTo copies complete loadable state
    const snapDir = makeTempDir("tgame-snap-");
    try {
      store.snapshotTo(snapDir);
      const snapStore = new StateStore(snapDir);
      const snapLoaded = snapStore.load();
      assert.ok(snapLoaded);
      assert.equal(snapLoaded.metadata.worldSeed, 777);
    } finally {
      fs.rmSync(snapDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("UsageTracker detects 5-hour and weekly warning/exhausted windows", () => {
  const dir = makeTempDir("tgame-usage-");
  try {
    const tracker = new UsageTracker({
      dataDir: dir,
      fiveHourTokenLimit: 1000,
      weeklyTokenLimit: 3000,
      warningThreshold: 0.8,
    });

    const now = 1_700_000_000_000;
    assert.equal(tracker.getQuotaStatus(now).level, "ok");

    tracker.record({ ts: now - 60_000, source: "wish", inputTokens: 600, outputTokens: 250 });
    const warn = tracker.getQuotaStatus(now);
    assert.equal(warn.level, "warning");
    assert.match(warn.hint ?? "", /5h usage ~85%/);

    tracker.record({ ts: now - 30_000, source: "wish", inputTokens: 200, outputTokens: 0 });
    const exhausted = tracker.getQuotaStatus(now);
    assert.equal(exhausted.level, "exhausted");
    assert.match(exhausted.hint ?? "", /5h quota reached/);

    // 6 hours later, 5h window cleared, still below weekly warning
    const later = now + 6 * 60 * 60 * 1000;
    assert.equal(tracker.getQuotaStatus(later).level, "ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("WishQueue captures Wish Envelopes and enforces optional allowlist", () => {
  const dir = makeTempDir("tgame-wish-");
  try {
    const sim = new WorldSimulation({ seed: 888 });
    const { player } = sim.joinOrResumePlayer({ preferredName: "Wisher" });
    const snapshot = sim.buildWishSnapshot(player.id)!;

    const queue = new WishQueue(dir, [player.id]);
    assert.equal(
      queue.enqueue({
        playerId: "p_intruder",
        playerName: "Intruder",
        playerPos: { x: 0, y: 0 },
        wishText: "Hack everything",
        statusMessage: "",
        visualContext: snapshot,
      }),
      null,
    );

    const env = queue.enqueue({
      playerId: player.id,
      playerName: "Wisher",
      playerPos: { x: player.x, y: player.y },
      wishText: "This game needs boats",
      statusMessage: "",
      visualContext: snapshot,
    });
    assert.ok(env);

    const pending = queue.listPendingFiles();
    assert.equal(pending.length, 1);
    const read = queue.readEnvelope(pending[0]!);
    assert.equal(read.wishText, "This game needs boats");
    assert.ok(read.visualContext.asciiMap.includes("@"));

    queue.archive(pending[0]!, "applied", { commitHash: "abc123" });
    assert.equal(queue.listPendingFiles().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
