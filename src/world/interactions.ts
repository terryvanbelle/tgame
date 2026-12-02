import { normalizeCoord } from "./coords.ts";
import { getPlayerComponent, setPlayerComponent, type Entity } from "./entities.ts";
import type { WorldContext, WorldFeature } from "./features/index.ts";
import { getTerrainDef } from "./terrains.ts";

export const BASE_STEP_MS = 180;

export interface MoveResult {
  moved: boolean;
  bumped: boolean;
  cooldownMs: number;
}

export function clampDelta(d: number): -1 | 0 | 1 {
  if (d > 0) return 1;
  if (d < 0) return -1;
  return 0;
}

/**
 * Attempts to move an entity by (dx, dy), respecting real-time terrain traversal
 * cooldowns and invoking bump-to-interact hooks on blocked tiles or entities.
 */
export function attemptMove(
  world: WorldContext,
  features: readonly WorldFeature[],
  actor: Entity,
  rawDx: number,
  rawDy: number,
  nowMs: number,
): MoveResult {
  const dx = clampDelta(rawDx);
  const dy = clampDelta(rawDy);
  if (dx === 0 && dy === 0) {
    return { moved: false, bumped: false, cooldownMs: 0 };
  }

  const p = getPlayerComponent(actor);
  if (nowMs < p.moveReadyAt) {
    return { moved: false, bumped: false, cooldownMs: p.moveReadyAt - nowMs };
  }

  const target = normalizeCoord(actor.x + dx, actor.y + dy);
  const targetTerrain = world.getTile(target.x, target.y);
  const targetDef = getTerrainDef(targetTerrain);
  const targetEntities = world.getEntitiesAt(target.x, target.y).filter((e) => e.id !== actor.id);

  // Update facing regardless of whether the step succeeds
  setPlayerComponent(actor, { facingDx: dx, facingDy: dy });

  // Give non-player entities or features first chance to handle bump-to-interact
  const hasInteractableEntities = targetEntities.some((e) => e.kind !== "player");
  const passable = world.isPassable(target.x, target.y, actor);

  if (!passable || hasInteractableEntities) {
    for (const feature of features) {
      if (
        feature.onBump?.(
          world,
          {
            actor,
            targetX: target.x,
            targetY: target.y,
            targetTerrain,
            targetEntities,
          },
          nowMs,
        )
      ) {
        world.markDirty();
        return { moved: false, bumped: true, cooldownMs: 0 };
      }
    }
  }

  if (!passable) {
    const hint = targetDef.bumpHint ?? `${targetDef.name} blocks your way.`;
    setPlayerComponent(actor, {
      statusMessage: hint,
      moveReadyAt: nowMs + Math.round(BASE_STEP_MS * 0.75),
    });
    return { moved: false, bumped: true, cooldownMs: Math.round(BASE_STEP_MS * 0.75) };
  }

  // Diagonal movement scales slightly by ~1.18x for natural feel
  const diagonalFactor = dx !== 0 && dy !== 0 ? 1.18 : 1.0;
  let moveCost = targetDef.moveCost;
  for (const feature of features) {
    if (feature.modifyMoveCost) {
      moveCost = feature.modifyMoveCost(world, actor, target.x, target.y, targetTerrain, moveCost);
    }
  }

  const stepDuration = Math.max(60, Math.round(BASE_STEP_MS * moveCost * diagonalFactor));
  actor.x = target.x;
  actor.y = target.y;

  // Clear transient bump message on successful step
  setPlayerComponent(actor, {
    moveReadyAt: nowMs + stepDuration,
    statusMessage: "",
  });
  world.markDirty();

  return { moved: true, bumped: false, cooldownMs: stepDuration };
}

export function attemptInteract(
  world: WorldContext,
  features: readonly WorldFeature[],
  actor: Entity,
  nowMs: number,
): boolean {
  const p = getPlayerComponent(actor);
  const facing = normalizeCoord(actor.x + p.facingDx, actor.y + p.facingDy);

  for (const feature of features) {
    if (feature.onInteract?.(world, { actor, facingX: facing.x, facingY: facing.y }, nowMs)) {
      world.markDirty();
      return true;
    }
  }

  const terrain = getTerrainDef(world.getTile(facing.x, facing.y));
  setPlayerComponent(actor, {
    statusMessage: `Nothing responds at the ${terrain.name.toLowerCase()}.`,
  });
  return false;
}

/**
 * Graceful unsticking: if world-gen changes strand an entity on an impassable tile
 * after reload, find the nearest passable tile using expanding BFS rings.
 */
export function findNearestPassableTile(
  world: WorldContext,
  startX: number,
  startY: number,
  actor?: Entity,
  maxRadius = 64,
): { x: number; y: number } | null {
  const origin = normalizeCoord(startX, startY);
  if (world.isPassable(origin.x, origin.y, actor)) {
    return origin;
  }

  for (let r = 1; r <= maxRadius; r++) {
    let best: { x: number; y: number; distSq: number } | null = null;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const c = normalizeCoord(origin.x + dx, origin.y + dy);
        if (world.isPassable(c.x, c.y, actor)) {
          const distSq = dx * dx + dy * dy;
          if (!best || distSq < best.distSq) {
            best = { x: c.x, y: c.y, distSq };
          }
        }
      }
    }
    if (best) {
      return { x: best.x, y: best.y };
    }
  }
  return null;
}
