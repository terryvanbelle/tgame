export const CHUNK_SIZE = 32;

export interface WorldCoord {
  x: number;
  y: number;
}

export interface ChunkCoord {
  cx: number;
  cy: number;
}

/**
 * Normalizes a world coordinate.
 * Currently an identity pass-through; acts as the single hook if east-west
 * cylindrical wrapping is added later.
 */
export function normalizeCoord(x: number, y: number): WorldCoord {
  return { x: Math.trunc(x), y: Math.trunc(y) };
}

export function worldToChunk(x: number, y: number): ChunkCoord {
  const n = normalizeCoord(x, y);
  return {
    cx: Math.floor(n.x / CHUNK_SIZE),
    cy: Math.floor(n.y / CHUNK_SIZE),
  };
}

export function worldToLocal(x: number, y: number): { lx: number; ly: number } {
  const n = normalizeCoord(x, y);
  const lx = ((n.x % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
  const ly = ((n.y % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
  return { lx, ly };
}

export function chunkKey(cx: number, cy: number): string {
  return `${cx}_${cy}`;
}

export function coordKey(x: number, y: number): string {
  const n = normalizeCoord(x, y);
  return `${n.x},${n.y}`;
}
