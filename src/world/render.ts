import type { CellPatch, GridCell } from "../shared/protocol.ts";
import { normalizeCoord } from "./coords.ts";
import { getPlayerComponent, isPlayer, type Entity } from "./entities.ts";
import type { WorldContext, WorldFeature } from "./features/index.ts";
import { getTerrainDef, renderTerrainVisual, type TerrainId } from "./terrains.ts";

export interface ViewportSpec {
  cols: number;
  rows: number;
}

export interface RenderedViewport {
  cols: number;
  rows: number;
  originX: number;
  originY: number;
  cells: GridCell[];
}

export function clampViewport(cols: number, rows: number): ViewportSpec {
  return {
    cols: Math.max(15, Math.min(160, Math.floor(cols))),
    rows: Math.max(9, Math.min(80, Math.floor(rows))),
  };
}

export function composeViewport(
  world: WorldContext,
  features: readonly WorldFeature[],
  viewer: Entity,
  rawCols: number,
  rawRows: number,
): RenderedViewport {
  const { cols, rows } = clampViewport(rawCols, rawRows);
  const halfX = Math.floor(cols / 2);
  const halfY = Math.floor(rows / 2);
  const originX = viewer.x - halfX;
  const originY = viewer.y - halfY;

  // Index visible entities by local viewport slot
  const entityMap = new Map<number, Entity[]>();
  for (const entity of world.getEntities()) {
    if (isPlayer(entity) && entity.id !== viewer.id && !getPlayerComponent(entity).connected) {
      continue;
    }
    const vx = entity.x - originX;
    const vy = entity.y - originY;
    if (vx >= 0 && vx < cols && vy >= 0 && vy < rows) {
      const idx = vy * cols + vx;
      const list = entityMap.get(idx);
      if (list) list.push(entity);
      else entityMap.set(idx, [entity]);
    }
  }

  const cells: GridCell[] = new Array(cols * rows);
  let idx = 0;

  for (let vy = 0; vy < rows; vy++) {
    for (let vx = 0; vx < cols; vx++) {
      const coord = normalizeCoord(originX + vx, originY + vy);
      const terrainId = world.getTile(coord.x, coord.y);
      const terrainDef = getTerrainDef(terrainId);
      const visual = renderTerrainVisual(terrainId, coord.x, coord.y, world.seed);

      let cell: GridCell = {
        g: visual.g,
        fg: visual.fg,
        bg: visual.bg,
        desc: `${terrainDef.name} (${terrainDef.biome}) — ${terrainDef.description}`,
      };

      const slotEntities = entityMap.get(idx);
      if (slotEntities && slotEntities.length > 0) {
        // Viewer always renders on top; otherwise connected players, then other entities
        let top = slotEntities[0]!;
        for (const e of slotEntities) {
          if (e.id === viewer.id) {
            top = e;
            break;
          }
          if (isPlayer(e) && !isPlayer(top)) {
            top = e;
          }
        }

        if (isPlayer(top)) {
          const p = getPlayerComponent(top);
          cell = {
            g: "@",
            fg: p.color,
            bg: cell.bg,
            desc: top.id === viewer.id ? `${p.name} (you) — ${terrainDef.name}` : `${p.name} — ${terrainDef.name}`,
          };
        } else {
          cell = {
            g: top.glyph ?? "?",
            fg: top.fg ?? "#ffffff",
            bg: top.bg ?? cell.bg,
            desc: typeof top.components.label === "string" ? top.components.label : top.kind,
          };
        }
      }

      for (const feature of features) {
        const override = feature.renderCell?.(world, viewer, coord.x, coord.y, cell);
        if (override) {
          cell = override;
        }
      }

      cells[idx++] = cell;
    }
  }

  return { cols, rows, originX, originY, cells };
}

function cellsEqual(a: GridCell, b: GridCell): boolean {
  return a.g === b.g && a.fg === b.fg && a.bg === b.bg && a.desc === b.desc;
}

export function diffViewports(
  prev: RenderedViewport | undefined,
  next: RenderedViewport,
): { full: boolean; patches: CellPatch[] } {
  const full = !prev || prev.cols !== next.cols || prev.rows !== next.rows;
  const patches: CellPatch[] = [];

  for (let vy = 0; vy < next.rows; vy++) {
    for (let vx = 0; vx < next.cols; vx++) {
      const idx = vy * next.cols + vx;
      const cell = next.cells[idx]!;
      if (full || !cellsEqual(prev.cells[idx]!, cell)) {
        patches.push({ x: vx, y: vy, cell });
      }
    }
  }

  return { full, patches };
}

export interface WishVisualSnapshot {
  asciiMap: string;
  legend: Array<{ glyph: string; terrain: TerrainId; name: string; passable: boolean }>;
  nearbyTiles: Array<{ dx: number; dy: number; terrain: TerrainId; name: string; passable: boolean }>;
  nearbyEntities: Array<{ id: string; kind: string; dx: number; dy: number; label?: string }>;
}

/**
 * Produces a plain-text Unicode map around the player plus a compact legend so
 * the LLM wish-worker immediately sees what the player is looking at.
 */
export function renderWishContextSnapshot(
  world: WorldContext,
  features: readonly WorldFeature[],
  player: Entity,
  cols = 41,
  rows = 19,
): WishVisualSnapshot {
  const rendered = composeViewport(world, features, player, cols, rows);
  const lines: string[] = [];
  const seenTerrains = new Map<TerrainId, string>();

  for (let vy = 0; vy < rendered.rows; vy++) {
    let line = "";
    for (let vx = 0; vx < rendered.cols; vx++) {
      const cell = rendered.cells[vy * rendered.cols + vx]!;
      // Strip variation selector for cleaner plain-text LLM inspection
      const cleanGlyph = cell.g.replaceAll("\uFE0E", "");
      line += cleanGlyph;

      const wx = rendered.originX + vx;
      const wy = rendered.originY + vy;
      const tid = world.getTile(wx, wy);
      if (!seenTerrains.has(tid)) {
        const def = getTerrainDef(tid);
        seenTerrains.set(tid, def.glyphs[0]!.replaceAll("\uFE0E", ""));
      }
    }
    lines.push(line);
  }

  const legend = [...seenTerrains.entries()].map(([terrain, glyph]) => {
    const def = getTerrainDef(terrain);
    return { glyph, terrain, name: def.name, passable: def.passable };
  });

  const nearbyTiles: WishVisualSnapshot["nearbyTiles"] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const tid = world.getTile(player.x + dx, player.y + dy);
      const def = getTerrainDef(tid);
      nearbyTiles.push({ dx, dy, terrain: tid, name: def.name, passable: def.passable });
    }
  }

  const nearbyEntities: WishVisualSnapshot["nearbyEntities"] = [];
  for (const e of world.getEntities()) {
    if (e.id === player.id) continue;
    const dx = e.x - player.x;
    const dy = e.y - player.y;
    if (Math.abs(dx) <= Math.floor(cols / 2) && Math.abs(dy) <= Math.floor(rows / 2)) {
      const label = isPlayer(e)
        ? getPlayerComponent(e).name
        : typeof e.components.label === "string"
          ? e.components.label
          : undefined;
      nearbyEntities.push({ id: e.id, kind: e.kind, dx, dy, label });
    }
  }

  return {
    asciiMap: lines.join("\n"),
    legend,
    nearbyTiles,
    nearbyEntities,
  };
}
