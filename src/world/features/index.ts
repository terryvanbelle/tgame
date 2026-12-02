import type { CommandHint, GridCell } from "../../shared/protocol.ts";
import type { Entity } from "../entities.ts";
import type { TerrainId } from "../terrains.ts";

export interface WorldContext {
  readonly tickCount: number;
  readonly seed: number;
  readonly globals: Record<string, unknown>;
  getTile(x: number, y: number): TerrainId;
  setTile(x: number, y: number, terrain: TerrainId): void;
  getEntities(): Iterable<Entity>;
  getEntitiesAt(x: number, y: number): Entity[];
  getEntityById(id: string): Entity | undefined;
  addEntity(entity: Entity): void;
  removeEntity(id: string): boolean;
  isPassable(x: number, y: number, actor?: Entity): boolean;
  setPlayerStatus(player: Entity, message: string): void;
  markDirty(): void;
}

export interface BumpEvent {
  actor: Entity;
  targetX: number;
  targetY: number;
  targetTerrain: TerrainId;
  targetEntities: Entity[];
}

export interface InteractEvent {
  actor: Entity;
  facingX: number;
  facingY: number;
}

/**
 * Lightweight, revisable hook interface for modular world features.
 * Wishes can register new feature modules here or revise/remove existing ones.
 */
export interface WorldFeature {
  readonly name: string;
  onBoot?(world: WorldContext): void;
  onTick?(world: WorldContext, nowMs: number): void;
  /** Return true to consume the bump (suppress default impassable message). */
  onBump?(world: WorldContext, event: BumpEvent, nowMs: number): boolean | void;
  /** Return true if interaction handled the action. */
  onInteract?(world: WorldContext, event: InteractEvent, nowMs: number): boolean | void;
  /** Optional custom passability override (e.g. player in a boat crossing deep_ocean). */
  canTraverse?(world: WorldContext, actor: Entity, x: number, y: number, terrain: TerrainId): boolean | undefined;
  /** Optional move-cost override. */
  modifyMoveCost?(world: WorldContext, actor: Entity, x: number, y: number, terrain: TerrainId, baseCost: number): number;
  /** Optional cell rendering override at world coordinate (x, y). */
  renderCell?(world: WorldContext, viewer: Entity, x: number, y: number, baseCell: GridCell): GridCell | void;
  /** Optional extra HUD status lines for a player. */
  contributeHud?(world: WorldContext, player: Entity): string[];
  /** Optional concise commands added to the '?' help list. */
  contributeCommands?(): CommandHint[];
}

/**
 * Active world features. Day 0 starts intentionally empty — wishes can append,
 * revise, or replace features here cleanly.
 */
export const WORLD_FEATURES: WorldFeature[] = [];
