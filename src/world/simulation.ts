import type { CellPatch, HudState, WishQuotaStatus } from "../shared/protocol.ts";
import { chunkKey, coordKey, normalizeCoord, worldToChunk } from "./coords.ts";
import {
  createPlayerEntity,
  getPlayerComponent,
  isPlayer,
  pickPlayerColor,
  pickRandomStarterName,
  setPlayerComponent,
  type Entity,
} from "./entities.ts";
import { WORLD_FEATURES, type WorldContext, type WorldFeature } from "./features/index.ts";
import { WorldGenerator } from "./generator.ts";
import { buildHudState } from "./hud.ts";
import { attemptInteract, attemptMove, clampDelta, findNearestPassableTile } from "./interactions.ts";
import {
  composeViewport,
  diffViewports,
  renderWishContextSnapshot,
  type RenderedViewport,
  type WishVisualSnapshot,
} from "./render.ts";
import { getTerrainDef, type TerrainId } from "./terrains.ts";

export interface WorldMetadata {
  schemaVersion: number;
  worldSeed: number;
  tickCount: number;
  spawn: { x: number; y: number };
  globals: Record<string, unknown>;
}

export type ChunkDeltaMap = Map<string, Map<string, TerrainId>>;

export interface PersistedState {
  metadata: WorldMetadata;
  chunkDeltas: ChunkDeltaMap;
  entities: Entity[];
}

export interface SimulationOptions {
  state?: PersistedState;
  seed?: number;
  features?: WorldFeature[];
}

export class WorldSimulation implements WorldContext {
  readonly seed: number;
  tickCount: number;
  spawn: { x: number; y: number };
  globals: Record<string, unknown>;

  private readonly generator: WorldGenerator;
  private readonly features: WorldFeature[];
  private readonly chunkDeltas: ChunkDeltaMap;
  private readonly entities = new Map<string, Entity>();
  private readonly tokenToPlayerId = new Map<string, string>();
  private readonly bufferedMoves = new Map<string, { dx: -1 | 0 | 1; dy: -1 | 0 | 1 }>();
  private readonly lastViewports = new Map<string, RenderedViewport>();
  private dirty = false;
  private dirtyChunkKeys = new Set<string>();

  constructor(options: SimulationOptions = {}) {
    this.features = options.features ?? WORLD_FEATURES;

    if (options.state) {
      this.seed = options.state.metadata.worldSeed;
      this.tickCount = options.state.metadata.tickCount ?? 0;
      this.globals = { ...(options.state.metadata.globals ?? {}) };
      this.generator = new WorldGenerator(this.seed);
      this.spawn = options.state.metadata.spawn ?? this.generator.findScenicSpawn();
      this.chunkDeltas = options.state.chunkDeltas;

      for (const raw of options.state.entities) {
        const entity: Entity = {
          ...raw,
          components: raw.components && typeof raw.components === "object" ? { ...raw.components } : {},
        };
        if (isPlayer(entity)) {
          // On cold boot, mark all players disconnected until their socket reattaches
          const p = setPlayerComponent(entity, { connected: false, moveReadyAt: 0 });
          this.tokenToPlayerId.set(p.token, entity.id);
        }
        this.entities.set(entity.id, entity);
      }
    } else {
      this.seed = options.seed ?? Math.floor(Math.random() * 0x7fffffff);
      this.tickCount = 0;
      this.globals = {};
      this.generator = new WorldGenerator(this.seed);
      this.spawn = this.generator.findScenicSpawn();
      this.chunkDeltas = new Map();
      this.dirty = true;
    }

    // Run feature boot hooks first, then perform minimal unsticking on any stranded players
    for (const feature of this.features) {
      feature.onBoot?.(this);
    }
    this.unstickStrandedPlayers();
  }

  private unstickStrandedPlayers(): void {
    for (const entity of this.entities.values()) {
      if (!isPlayer(entity)) continue;
      if (!this.isPassable(entity.x, entity.y, entity)) {
        const safe = findNearestPassableTile(this, entity.x, entity.y, entity);
        if (safe) {
          entity.x = safe.x;
          entity.y = safe.y;
          this.dirty = true;
        }
      }
    }
  }

  isDirty(): boolean {
    return this.dirty || this.dirtyChunkKeys.size > 0;
  }

  consumeDirtyChunkKeys(): string[] {
    const keys = [...this.dirtyChunkKeys];
    this.dirtyChunkKeys.clear();
    this.dirty = false;
    return keys;
  }

  markDirty(): void {
    this.dirty = true;
  }

  getTile(x: number, y: number): TerrainId {
    const n = normalizeCoord(x, y);
    const { cx, cy } = worldToChunk(n.x, n.y);
    const delta = this.chunkDeltas.get(chunkKey(cx, cy));
    if (delta) {
      const override = delta.get(coordKey(n.x, n.y));
      if (override) return override;
    }
    return this.generator.getBaseTile(n.x, n.y);
  }

  setTile(x: number, y: number, terrain: TerrainId): void {
    const n = normalizeCoord(x, y);
    const { cx, cy } = worldToChunk(n.x, n.y);
    const cKey = chunkKey(cx, cy);
    let delta = this.chunkDeltas.get(cKey);
    if (!delta) {
      delta = new Map();
      this.chunkDeltas.set(cKey, delta);
    }
    delta.set(coordKey(n.x, n.y), terrain);
    this.dirtyChunkKeys.add(cKey);
    this.dirty = true;
  }

  getEntities(): Iterable<Entity> {
    return this.entities.values();
  }

  getEntitiesAt(x: number, y: number): Entity[] {
    const n = normalizeCoord(x, y);
    const out: Entity[] = [];
    for (const entity of this.entities.values()) {
      if (entity.x === n.x && entity.y === n.y) {
        out.push(entity);
      }
    }
    return out;
  }

  getEntityById(id: string): Entity | undefined {
    return this.entities.get(id);
  }

  addEntity(entity: Entity): void {
    this.entities.set(entity.id, entity);
    if (isPlayer(entity)) {
      const p = getPlayerComponent(entity);
      this.tokenToPlayerId.set(p.token, entity.id);
    }
    this.dirty = true;
  }

  removeEntity(id: string): boolean {
    const existing = this.entities.get(id);
    if (!existing) return false;
    if (isPlayer(existing)) {
      const p = getPlayerComponent(existing);
      this.tokenToPlayerId.delete(p.token);
    }
    this.bufferedMoves.delete(id);
    this.lastViewports.delete(id);
    this.dirty = true;
    return this.entities.delete(id);
  }

  isPassable(x: number, y: number, actor?: Entity): boolean {
    const n = normalizeCoord(x, y);
    const terrain = this.getTile(n.x, n.y);
    if (actor) {
      for (const feature of this.features) {
        const override = feature.canTraverse?.(this, actor, n.x, n.y, terrain);
        if (typeof override === "boolean") {
          return override;
        }
      }
    }
    return getTerrainDef(terrain).passable;
  }

  setPlayerStatus(player: Entity, message: string): void {
    setPlayerComponent(player, { statusMessage: message });
  }

  findPlayerByToken(token: string): Entity | undefined {
    const id = this.tokenToPlayerId.get(token);
    return id ? this.entities.get(id) : undefined;
  }

  getExistingPlayerNames(): Set<string> {
    const names = new Set<string>();
    for (const e of this.entities.values()) {
      if (isPlayer(e)) names.add(getPlayerComponent(e).name);
    }
    return names;
  }

  getExistingPlayerColors(): Set<string> {
    const colors = new Set<string>();
    for (const e of this.entities.values()) {
      if (isPlayer(e)) colors.add(getPlayerComponent(e).color);
    }
    return colors;
  }

  getOnlinePlayerCount(): number {
    let count = 0;
    for (const e of this.entities.values()) {
      if (isPlayer(e) && getPlayerComponent(e).connected) count++;
    }
    return count;
  }

  joinOrResumePlayer(opts: {
    token?: string;
    preferredName?: string;
    preferredColor?: string;
  }): { player: Entity; isNew: boolean } {
    if (opts.token) {
      const existing = this.findPlayerByToken(opts.token);
      if (existing) {
        setPlayerComponent(existing, { connected: true });
        if (!this.isPassable(existing.x, existing.y, existing)) {
          const safe = findNearestPassableTile(this, existing.x, existing.y, existing);
          if (safe) {
            existing.x = safe.x;
            existing.y = safe.y;
          }
        }
        this.lastViewports.delete(existing.id);
        return { player: existing, isNew: false };
      }
    }

    const existingNames = this.getExistingPlayerNames();
    const existingColors = this.getExistingPlayerColors();
    const name =
      opts.preferredName && !existingNames.has(opts.preferredName)
        ? opts.preferredName
        : pickRandomStarterName(existingNames);
    const color = opts.preferredColor ?? pickPlayerColor(existingColors);

    const safeSpawn = findNearestPassableTile(this, this.spawn.x, this.spawn.y) ?? this.spawn;
    const player = createPlayerEntity({
      x: safeSpawn.x,
      y: safeSpawn.y,
      name,
      color,
    });
    this.addEntity(player);
    return { player, isNew: true };
  }

  disconnectPlayer(playerId: string): void {
    const entity = this.entities.get(playerId);
    if (!entity || !isPlayer(entity)) return;
    setPlayerComponent(entity, { connected: false });
    this.bufferedMoves.delete(playerId);
    this.lastViewports.delete(playerId);
  }

  requestMove(playerId: string, rawDx: number, rawDy: number, nowMs = Date.now()): boolean {
    const entity = this.entities.get(playerId);
    if (!entity || !isPlayer(entity)) return false;
    const dx = clampDelta(rawDx);
    const dy = clampDelta(rawDy);
    if (dx === 0 && dy === 0) return false;

    const p = getPlayerComponent(entity);
    if (nowMs >= p.moveReadyAt) {
      this.bufferedMoves.delete(playerId);
      const result = attemptMove(this, this.features, entity, dx, dy, nowMs);
      return result.moved;
    }

    // Buffer at most one next step so holding keys feels smooth across terrain speeds
    this.bufferedMoves.set(playerId, { dx, dy });
    return false;
  }

  requestInteract(playerId: string, nowMs = Date.now()): boolean {
    const entity = this.entities.get(playerId);
    if (!entity || !isPlayer(entity)) return false;
    return attemptInteract(this, this.features, entity, nowMs);
  }

  inspectViewportCell(playerId: string, vx: number, vy: number): string | null {
    const vp = this.lastViewports.get(playerId);
    if (!vp) return null;
    if (vx < 0 || vy < 0 || vx >= vp.cols || vy >= vp.rows) return null;
    return vp.cells[vy * vp.cols + vx]?.desc ?? null;
  }

  tick(nowMs = Date.now()): void {
    this.tickCount++;

    // Drain any buffered steps whose cooldown has elapsed
    for (const [playerId, move] of this.bufferedMoves.entries()) {
      const entity = this.entities.get(playerId);
      if (!entity || !isPlayer(entity)) {
        this.bufferedMoves.delete(playerId);
        continue;
      }
      const p = getPlayerComponent(entity);
      if (nowMs >= p.moveReadyAt) {
        this.bufferedMoves.delete(playerId);
        attemptMove(this, this.features, entity, move.dx, move.dy, nowMs);
      }
    }

    for (const feature of this.features) {
      feature.onTick?.(this, nowMs);
    }
  }

  buildFrameForPlayer(
    playerId: string,
    cols: number,
    rows: number,
    wishQuota: WishQuotaStatus,
    forceFull = false,
  ): { full: boolean; cols: number; rows: number; cells: CellPatch[]; hud: HudState } | null {
    const entity = this.entities.get(playerId);
    if (!entity || !isPlayer(entity)) return null;

    const next = composeViewport(this, this.features, entity, cols, rows);
    const prev = forceFull ? undefined : this.lastViewports.get(playerId);
    const { full, patches } = diffViewports(prev, next);
    this.lastViewports.set(playerId, next);

    const hud = buildHudState(this, this.features, entity, this.getOnlinePlayerCount(), wishQuota);
    return {
      full,
      cols: next.cols,
      rows: next.rows,
      cells: patches,
      hud,
    };
  }

  buildWishSnapshot(playerId: string, cols = 41, rows = 19): WishVisualSnapshot | null {
    const entity = this.entities.get(playerId);
    if (!entity || !isPlayer(entity)) return null;
    return renderWishContextSnapshot(this, this.features, entity, cols, rows);
  }

  exportState(): PersistedState {
    return {
      metadata: {
        schemaVersion: 1,
        worldSeed: this.seed,
        tickCount: this.tickCount,
        spawn: this.spawn,
        globals: this.globals,
      },
      chunkDeltas: this.chunkDeltas,
      entities: [...this.entities.values()],
    };
  }
}
