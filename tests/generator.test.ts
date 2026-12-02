import assert from "node:assert/strict";
import test from "node:test";
import { CHUNK_SIZE, normalizeCoord, worldToChunk, worldToLocal } from "../src/world/coords.ts";
import { WorldGenerator } from "../src/world/generator.ts";
import { ALL_TERRAIN_IDS, getTerrainDef, renderTerrainVisual } from "../src/world/terrains.ts";

test("coordinate helpers handle negative and positive coordinates cleanly", () => {
  assert.deepEqual(normalizeCoord(-1.9, 4.7), { x: -1, y: 4 });
  assert.deepEqual(worldToChunk(0, 0), { cx: 0, cy: 0 });
  assert.deepEqual(worldToChunk(-1, -1), { cx: -1, cy: -1 });
  assert.deepEqual(worldToLocal(-1, -1), { lx: CHUNK_SIZE - 1, ly: CHUNK_SIZE - 1 });
  assert.deepEqual(worldToLocal(CHUNK_SIZE, 0), { lx: 0, ly: 0 });
});

test("WorldGenerator is strictly deterministic for a given seed", () => {
  const genA = new WorldGenerator(424242);
  const genB = new WorldGenerator(424242);

  for (let y = -40; y <= 40; y += 5) {
    for (let x = -40; x <= 40; x += 5) {
      assert.equal(genA.getBaseTile(x, y), genB.getBaseTile(x, y));
    }
  }
});

test("WorldGenerator produces rich biome and terrain variety across large areas", () => {
  const gen = new WorldGenerator(987654);
  const seen = new Set<string>();

  for (let y = -200; y <= 200; y += 3) {
    for (let x = -200; x <= 200; x += 3) {
      seen.add(gen.getBaseTile(x, y));
    }
  }

  // Expect broad variety including water, lowlands, woods, and highlands
  assert.ok(seen.size >= 10, `Expected >= 10 terrain types, got ${seen.size}: ${[...seen].join(", ")}`);
  assert.ok(seen.has("deep_ocean"), "Expected deep_ocean");
  assert.ok(seen.has("meadow") || seen.has("scrubland"), "Expected open grasslands");
});

test("findScenicSpawn always returns a passable tile", () => {
  for (const seed of [1, 42, 1337, 99999]) {
    const gen = new WorldGenerator(seed);
    const spawn = gen.findScenicSpawn();
    const def = getTerrainDef(gen.getBaseTile(spawn.x, spawn.y));
    assert.equal(def.passable, true, `Spawn for seed ${seed} was not passable (${def.id})`);
  }
});

test("all terrains have valid visuals and traversal costs", () => {
  for (const id of ALL_TERRAIN_IDS) {
    const def = getTerrainDef(id);
    assert.ok(def.glyphs.length > 0);
    assert.ok(def.fg.length > 0);
    assert.ok(def.moveCost > 0);
    const v = renderTerrainVisual(id, 12, -7, 55);
    assert.ok(v.g.length >= 1);
    assert.ok(v.fg.startsWith("#"));
    assert.ok(v.bg.startsWith("#"));
  }
});
