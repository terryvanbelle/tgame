import { CHUNK_SIZE, chunkKey, normalizeCoord, worldToChunk, worldToLocal } from "./coords.ts";
import { SimplexNoise2D } from "./noise.ts";
import { getTerrainDef, type TerrainId } from "./terrains.ts";

export interface GeneratedChunk {
  cx: number;
  cy: number;
  /** Row-major array of CHUNK_SIZE * CHUNK_SIZE terrain IDs. */
  tiles: TerrainId[];
}

export class WorldGenerator {
  readonly seed: number;
  private readonly elevationNoise: SimplexNoise2D;
  private readonly detailNoise: SimplexNoise2D;
  private readonly moistureNoise: SimplexNoise2D;
  private readonly tempNoise: SimplexNoise2D;
  private readonly riverNoise: SimplexNoise2D;
  private readonly volcanicNoise: SimplexNoise2D;
  private readonly trailNoise: SimplexNoise2D;
  private readonly chunkCache = new Map<string, GeneratedChunk>();
  private readonly maxCachedChunks: number;

  constructor(seed: number, maxCachedChunks = 256) {
    this.seed = seed | 0;
    this.maxCachedChunks = maxCachedChunks;
    this.elevationNoise = new SimplexNoise2D(this.seed ^ 0x1a2b3c4d);
    this.detailNoise = new SimplexNoise2D(this.seed ^ 0x2b3c4d5e);
    this.moistureNoise = new SimplexNoise2D(this.seed ^ 0x3c4d5e6f);
    this.tempNoise = new SimplexNoise2D(this.seed ^ 0x4d5e6f70);
    this.riverNoise = new SimplexNoise2D(this.seed ^ 0x5e6f7081);
    this.volcanicNoise = new SimplexNoise2D(this.seed ^ 0x6f708192);
    this.trailNoise = new SimplexNoise2D(this.seed ^ 0x708192a3);
  }

  sampleTerrain(rawX: number, rawY: number): TerrainId {
    const { x, y } = normalizeCoord(rawX, rawY);

    // Macro continental elevation + fine ridge detail
    const cont = this.elevationNoise.fbm(x * 0.0085, y * 0.0085, 4);
    const ridges = this.detailNoise.ridged(x * 0.022, y * 0.022, 3);
    const elevation = cont * 0.78 + (ridges - 0.5) * 0.34;

    // Moisture & temperature bands
    const moisture = this.moistureNoise.fbm(x * 0.012, y * 0.012, 3);
    const temp = this.tempNoise.fbm(x * 0.007, y * 0.007, 3) - Math.max(0, elevation - 0.25) * 0.55;

    // Oceans & coastlines
    if (elevation < -0.22) return "deep_ocean";
    if (elevation < -0.09) return "coastal_shallows";
    if (elevation < -0.03) {
      return moisture > 0.35 ? "swamp" : "sandy_beach";
    }

    // Winding river channels across lowlands/midlands
    if (elevation < 0.36) {
      const riverBand = Math.abs(this.riverNoise.fbm(x * 0.015, y * 0.015, 2));
      if (riverBand < 0.024) {
        return "river";
      }
    }

    // Rare volcanic basalt ridges
    const volcanic = this.volcanicNoise.fbm(x * 0.018, y * 0.018, 2);
    if (volcanic > 0.58 && elevation > 0.08 && elevation < 0.52) {
      return "volcanic_basalt";
    }

    // High mountains & impassable peaks
    if (elevation > 0.56) return "sheer_cliff";
    if (elevation > 0.43) {
      return temp < -0.15 ? "snowfield" : "rocky_highlands";
    }
    if (elevation > 0.31) {
      return temp < -0.28 ? "snowfield" : "rolling_hills";
    }

    // Occasional natural gravel tracks winding across dry lowlands
    if (elevation > 0.02 && elevation < 0.26 && moisture < 0.28) {
      const trailBand = Math.abs(this.trailNoise.fbm(x * 0.02, y * 0.02, 2));
      if (trailBand < 0.015) {
        return "gravel_trail";
      }
    }

    // Cold tundra
    if (temp < -0.34) return "snowfield";

    // Lowland/midland biomes by moisture & temperature
    if (moisture < -0.26) {
      return temp > 0.02 ? "desert_dunes" : "scrubland";
    }
    if (moisture < -0.06) {
      return "scrubland";
    }
    if (moisture < 0.14) {
      return "meadow";
    }
    if (moisture < 0.31) {
      return "light_woodland";
    }
    if (elevation < 0.08 && moisture > 0.36) {
      return "swamp";
    }
    return "dense_forest";
  }

  getChunk(cx: number, cy: number): GeneratedChunk {
    const key = chunkKey(cx, cy);
    const cached = this.chunkCache.get(key);
    if (cached) {
      // Refresh LRU ordering
      this.chunkCache.delete(key);
      this.chunkCache.set(key, cached);
      return cached;
    }

    const tiles: TerrainId[] = new Array(CHUNK_SIZE * CHUNK_SIZE);
    const baseX = cx * CHUNK_SIZE;
    const baseY = cy * CHUNK_SIZE;
    let idx = 0;
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        tiles[idx++] = this.sampleTerrain(baseX + lx, baseY + ly);
      }
    }

    const chunk: GeneratedChunk = { cx, cy, tiles };
    this.chunkCache.set(key, chunk);
    if (this.chunkCache.size > this.maxCachedChunks) {
      const oldestKey = this.chunkCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.chunkCache.delete(oldestKey);
      }
    }
    return chunk;
  }

  getBaseTile(x: number, y: number): TerrainId {
    const n = normalizeCoord(x, y);
    const { cx, cy } = worldToChunk(n.x, n.y);
    const { lx, ly } = worldToLocal(n.x, n.y);
    const chunk = this.getChunk(cx, cy);
    return chunk.tiles[ly * CHUNK_SIZE + lx]!;
  }

  /**
   * Searches outward from (0, 0) for a scenic walkable spawn point near a coastline
   * with visible terrain variety (water + walkable land + woods/hills nearby).
   */
  findScenicSpawn(maxRadius = 240): { x: number; y: number } {
    let bestFallback: { x: number; y: number } | null = null;

    for (let r = 0; r <= maxRadius; r += 4) {
      for (let dx = -r; dx <= r; dx += 4) {
        const candidates: Array<[number, number]> =
          r === 0
            ? [[0, 0]]
            : [
                [dx, -r],
                [dx, r],
                [-r, dx],
                [r, dx],
              ];

        for (const [cx, cy] of candidates) {
          const center = this.getBaseTile(cx, cy);
          const def = getTerrainDef(center);
          if (!def.passable) continue;
          if (!bestFallback) bestFallback = { x: cx, y: cy };

          if (center !== "meadow" && center !== "sandy_beach" && center !== "gravel_trail") {
            continue;
          }

          let hasOcean = false;
          let hasFoliageOrHills = false;
          const seen = new Set<TerrainId>();
          for (let sy = -10; sy <= 10; sy += 2) {
            for (let sx = -10; sx <= 10; sx += 2) {
              const t = this.getBaseTile(cx + sx, cy + sy);
              seen.add(t);
              if (t === "deep_ocean" || t === "coastal_shallows") hasOcean = true;
              if (t === "light_woodland" || t === "dense_forest" || t === "rolling_hills") {
                hasFoliageOrHills = true;
              }
            }
          }

          if (hasOcean && hasFoliageOrHills && seen.size >= 4) {
            return { x: cx, y: cy };
          }
        }
      }
    }

    return bestFallback ?? { x: 0, y: 0 };
  }
}
