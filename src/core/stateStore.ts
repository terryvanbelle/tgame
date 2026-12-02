import fs from "node:fs";
import path from "node:path";
import type { Entity } from "../world/entities.ts";
import type { ChunkDeltaMap, PersistedState, WorldMetadata } from "../world/simulation.ts";
import type { TerrainId } from "../world/terrains.ts";

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify(data, null, 2) + "\n";
  const fd = fs.openSync(tmpPath, "w");
  try {
    fs.writeSync(fd, payload, 0, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

/**
 * Three-layer atomic JSON StateStore:
 *   - data/world.json            (metadata + globals)
 *   - data/chunks/<cx>_<cy>.json (sparse modified tile deltas only)
 *   - data/entities.json         (players + all world entities)
 */
export class StateStore {
  readonly dataDir: string;
  private readonly worldPath: string;
  private readonly entitiesPath: string;
  private readonly chunksDir: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.worldPath = path.join(this.dataDir, "world.json");
    this.entitiesPath = path.join(this.dataDir, "entities.json");
    this.chunksDir = path.join(this.dataDir, "chunks");
  }

  exists(): boolean {
    return fs.existsSync(this.worldPath);
  }

  load(): PersistedState | null {
    if (!this.exists()) return null;

    const metadata = JSON.parse(fs.readFileSync(this.worldPath, "utf8")) as WorldMetadata;
    const entities: Entity[] = fs.existsSync(this.entitiesPath)
      ? (JSON.parse(fs.readFileSync(this.entitiesPath, "utf8")) as Entity[])
      : [];

    const chunkDeltas: ChunkDeltaMap = new Map();
    if (fs.existsSync(this.chunksDir)) {
      for (const file of fs.readdirSync(this.chunksDir)) {
        if (!file.endsWith(".json")) continue;
        const cKey = file.slice(0, -5);
        const raw = JSON.parse(
          fs.readFileSync(path.join(this.chunksDir, file), "utf8"),
        ) as Record<string, TerrainId>;
        const map = new Map<string, TerrainId>();
        for (const [coord, terrain] of Object.entries(raw)) {
          map.set(coord, terrain);
        }
        chunkDeltas.set(cKey, map);
      }
    }

    return { metadata, chunkDeltas, entities };
  }

  save(state: PersistedState, dirtyChunkKeys?: readonly string[]): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    atomicWriteJson(this.worldPath, state.metadata);
    atomicWriteJson(this.entitiesPath, state.entities);

    const keysToWrite = dirtyChunkKeys ?? [...state.chunkDeltas.keys()];
    if (keysToWrite.length > 0) {
      fs.mkdirSync(this.chunksDir, { recursive: true });
      for (const cKey of keysToWrite) {
        const delta = state.chunkDeltas.get(cKey);
        if (!delta || delta.size === 0) continue;
        const obj: Record<string, TerrainId> = {};
        for (const [coord, terrain] of delta.entries()) {
          obj[coord] = terrain;
        }
        atomicWriteJson(path.join(this.chunksDir, `${cKey}.json`), obj);
      }
    }
  }

  /**
   * Copies persisted world data into a clean snapshot directory so the wish
   * worker can boot-test candidate builds against live state safely.
   */
  snapshotTo(destDir: string): void {
    fs.mkdirSync(destDir, { recursive: true });
    for (const name of ["world.json", "entities.json"]) {
      const src = path.join(this.dataDir, name);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(destDir, name));
      }
    }
    if (fs.existsSync(this.chunksDir)) {
      const destChunks = path.join(destDir, "chunks");
      fs.mkdirSync(destChunks, { recursive: true });
      for (const file of fs.readdirSync(this.chunksDir)) {
        if (file.endsWith(".json")) {
          fs.copyFileSync(path.join(this.chunksDir, file), path.join(destChunks, file));
        }
      }
    }
  }
}
