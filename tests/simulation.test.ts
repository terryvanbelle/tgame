import assert from "node:assert/strict";
import test from "node:test";
import { getPlayerComponent } from "../src/world/entities.ts";
import type { WorldFeature } from "../src/world/features/index.ts";
import { BASE_STEP_MS } from "../src/world/interactions.ts";
import { WorldSimulation } from "../src/world/simulation.ts";

test("movement respects real-time terrain traversal costs and buffers one step", () => {
  const sim = new WorldSimulation({ seed: 101 });
  const { player } = sim.joinOrResumePlayer({ preferredName: "Tester" });

  // Lay a fast gravel track and a slow swamp next to the player
  sim.setTile(player.x + 1, player.y, "gravel_trail");
  sim.setTile(player.x + 2, player.y, "swamp");

  const t0 = 10_000;
  assert.equal(sim.requestMove(player.id, 1, 0, t0), true);
  assert.equal(player.x, sim.spawn.x + 1);

  const gravelReadyAt = getPlayerComponent(player).moveReadyAt;
  assert.equal(gravelReadyAt, t0 + Math.round(BASE_STEP_MS * 0.85));

  // Requesting another move before cooldown elapses buffers it instead of stepping immediately
  assert.equal(sim.requestMove(player.id, 1, 0, t0 + 50), false);
  assert.equal(player.x, sim.spawn.x + 1);

  // Ticking after cooldown expires executes the buffered move into the swamp
  sim.tick(gravelReadyAt + 1);
  assert.equal(player.x, sim.spawn.x + 2);
  const swampReadyAt = getPlayerComponent(player).moveReadyAt;
  assert.ok(swampReadyAt - (gravelReadyAt + 1) > BASE_STEP_MS * 2, "Swamp should impose >2x traversal cooldown");
});

test("bumping an impassable tile blocks movement and surfaces a hint", () => {
  const sim = new WorldSimulation({ seed: 202 });
  const { player } = sim.joinOrResumePlayer({ preferredName: "Sailor" });
  const startX = player.x;

  sim.setTile(startX + 1, player.y, "deep_ocean");
  const moved = sim.requestMove(player.id, 1, 0, 20_000);

  assert.equal(moved, false);
  assert.equal(player.x, startX);
  assert.match(getPlayerComponent(player).statusMessage, /deep ocean/i);
});

test("graceful unsticking nudges a player stranded by terrain changes on boot", () => {
  const sim1 = new WorldSimulation({ seed: 303 });
  const { player } = sim1.joinOrResumePlayer({ preferredName: "Climber" });
  const strandedX = player.x;
  const strandedY = player.y;

  // Turn the player's tile into an impassable sheer cliff while leaving neighbors passable
  sim1.setTile(strandedX, strandedY, "sheer_cliff");
  sim1.setTile(strandedX + 1, strandedY, "meadow");

  const exported = sim1.exportState();
  const sim2 = new WorldSimulation({ state: exported });
  const reloaded = sim2.getEntityById(player.id)!;

  assert.equal(sim2.isPassable(reloaded.x, reloaded.y, reloaded), true);
  assert.ok(reloaded.x !== strandedX || reloaded.y !== strandedY, "Stranded player should be nudged");
});

test("sparse frame diffing emits full frame first, then minimal patches", () => {
  const sim = new WorldSimulation({ seed: 404 });
  const { player } = sim.joinOrResumePlayer({ preferredName: "Watcher" });

  const frame1 = sim.buildFrameForPlayer(player.id, 21, 11, { level: "ok" })!;
  assert.equal(frame1.full, true);
  assert.equal(frame1.cells.length, 21 * 11);
  assert.ok(frame1.hud.commands.some((c) => c.key === "?"));

  // Without movement or world changes, second frame has zero cell patches
  const frame2 = sim.buildFrameForPlayer(player.id, 21, 11, { level: "ok" })!;
  assert.equal(frame2.full, false);
  assert.equal(frame2.cells.length, 0);
});

test("WorldFeature hooks can handle bump-to-interact and add commands to '?' help", () => {
  let bumpedCount = 0;
  const testFeature: WorldFeature = {
    name: "test-bump",
    onBump(world, event) {
      if (event.targetTerrain === "deep_ocean") {
        bumpedCount++;
        world.setPlayerStatus(event.actor, "You launch a wooden skiff!");
        return true;
      }
      return false;
    },
    contributeCommands() {
      return [{ key: "b", label: "Board skiff" }];
    },
  };

  const sim = new WorldSimulation({ seed: 505, features: [testFeature] });
  const { player } = sim.joinOrResumePlayer({ preferredName: "Captain" });
  sim.setTile(player.x + 1, player.y, "deep_ocean");

  sim.requestMove(player.id, 1, 0, 50_000);
  assert.equal(bumpedCount, 1);
  assert.equal(getPlayerComponent(player).statusMessage, "You launch a wooden skiff!");

  const frame = sim.buildFrameForPlayer(player.id, 21, 11, { level: "ok" })!;
  assert.ok(frame.hud.commands.some((c) => c.key === "b" && c.label === "Board skiff"));
});

test("wish context snapshot captures player centered in ASCII map with legend", () => {
  const sim = new WorldSimulation({ seed: 606 });
  const { player } = sim.joinOrResumePlayer({ preferredName: "Dreamer" });

  const snap = sim.buildWishSnapshot(player.id, 21, 11)!;
  const lines = snap.asciiMap.split("\n");
  assert.equal(lines.length, 11);
  assert.equal(lines[5]![10], "@");
  assert.ok(snap.legend.length >= 1);
  assert.equal(snap.nearbyTiles.length, 9);
});
