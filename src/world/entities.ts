import crypto from "node:crypto";

export interface Entity {
  id: string;
  kind: string;
  x: number;
  y: number;
  glyph?: string;
  fg?: string;
  bg?: string;
  /** Schema-tolerant feature property bag. */
  components: Record<string, unknown>;
}

export interface PlayerComponent {
  name: string;
  color: string;
  token: string;
  facingDx: number;
  facingDy: number;
  statusMessage: string;
  moveReadyAt: number;
  connected: boolean;
}

export const STARTER_NAMES: readonly string[] = [
  "Alder",
  "Bram",
  "Cinder",
  "Dusk",
  "Elowen",
  "Fen",
  "Gale",
  "Hawthorn",
  "Ivor",
  "Jora",
  "Kestrel",
  "Lark",
  "Marrow",
  "Nyx",
  "Oren",
  "Pebble",
  "Quill",
  "Rowan",
  "Sable",
  "Thistle",
  "Umber",
  "Vesper",
  "Wren",
  "Yarrow",
  "Zephyr",
  "Bramble",
  "Corvus",
  "Drift",
  "Flint",
  "Grove",
  "Hearth",
  "Juniper",
  "Lichen",
  "Moss",
  "Osprey",
  "Pippin",
  "Reed",
  "Sorrel",
  "Tarn",
  "Vale",
  "Wisp",
  "Ash",
  "Birch",
  "Clover",
  "Fable",
  "Harbor",
  "Mire",
  "Rime",
];

export const PLAYER_COLORS: readonly string[] = [
  "#f4c542", // warm amber
  "#ff6b6b", // coral red
  "#5ce1e6", // bright cyan
  "#c77dff", // vivid lavender
  "#ff9f43", // tangerine
  "#ff7eb6", // rose pink
  "#a3ff66", // lime spark
  "#70a1ff", // sky blue
  "#ffd166", // marigold
  "#64dfdf", // seafoam bright
  "#f78fb3", // blossom
  "#eccc68", // ochre gold
];

export function isPlayer(entity: Entity): boolean {
  return entity.kind === "player";
}

/**
 * Forward-compatible accessor: always defaults missing player fields cleanly
 * after code/schema upgrades.
 */
export function getPlayerComponent(entity: Entity): PlayerComponent {
  const raw = (entity.components.player ?? {}) as Partial<PlayerComponent>;
  return {
    name: typeof raw.name === "string" && raw.name.length > 0 ? raw.name : "Wanderer",
    color: typeof raw.color === "string" && raw.color.length > 0 ? raw.color : PLAYER_COLORS[0]!,
    token: typeof raw.token === "string" && raw.token.length > 0 ? raw.token : crypto.randomUUID(),
    facingDx: typeof raw.facingDx === "number" ? raw.facingDx : 0,
    facingDy: typeof raw.facingDy === "number" ? raw.facingDy : 1,
    statusMessage: typeof raw.statusMessage === "string" ? raw.statusMessage : "",
    moveReadyAt: typeof raw.moveReadyAt === "number" ? raw.moveReadyAt : 0,
    connected: Boolean(raw.connected),
  };
}

export function setPlayerComponent(entity: Entity, patch: Partial<PlayerComponent>): PlayerComponent {
  const next: PlayerComponent = { ...getPlayerComponent(entity), ...patch };
  entity.components.player = next;
  entity.fg = next.color;
  entity.glyph = "@";
  return next;
}

export function pickRandomStarterName(existingNames: ReadonlySet<string>): string {
  const available = STARTER_NAMES.filter((n) => !existingNames.has(n));
  if (available.length > 0) {
    return available[Math.floor(Math.random() * available.length)]!;
  }
  const base = STARTER_NAMES[Math.floor(Math.random() * STARTER_NAMES.length)]!;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base} ${i}`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return `${base}-${crypto.randomBytes(2).toString("hex")}`;
}

export function pickPlayerColor(existingColors: ReadonlySet<string>): string {
  const unused = PLAYER_COLORS.filter((c) => !existingColors.has(c));
  if (unused.length > 0) {
    return unused[Math.floor(Math.random() * unused.length)]!;
  }
  return PLAYER_COLORS[Math.floor(Math.random() * PLAYER_COLORS.length)]!;
}

export function createPlayerEntity(opts: {
  x: number;
  y: number;
  name: string;
  color: string;
  token?: string;
}): Entity {
  const id = `p_${crypto.randomBytes(6).toString("hex")}`;
  const token = opts.token ?? crypto.randomBytes(16).toString("hex");
  const entity: Entity = {
    id,
    kind: "player",
    x: opts.x,
    y: opts.y,
    glyph: "@",
    fg: opts.color,
    components: {},
  };
  setPlayerComponent(entity, {
    name: opts.name,
    color: opts.color,
    token,
    facingDx: 0,
    facingDy: 1,
    statusMessage: "You step into the world.",
    moveReadyAt: 0,
    connected: true,
  });
  return entity;
}
