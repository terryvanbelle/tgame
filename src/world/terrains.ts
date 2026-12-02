import { hashInt } from "./noise.ts";

export type TerrainId =
  | "deep_ocean"
  | "coastal_shallows"
  | "river"
  | "sandy_beach"
  | "gravel_trail"
  | "meadow"
  | "scrubland"
  | "light_woodland"
  | "dense_forest"
  | "swamp"
  | "desert_dunes"
  | "rolling_hills"
  | "rocky_highlands"
  | "sheer_cliff"
  | "snowfield"
  | "volcanic_basalt";

export interface TerrainDef {
  id: TerrainId;
  name: string;
  biome: string;
  /** Single-width monospace Unicode variants (with \uFE0E on emoji-prone symbols). */
  glyphs: readonly string[];
  fg: readonly string[];
  bg: string;
  /** Multiplier applied to BASE_STEP_MS (ignored when passable === false). */
  moveCost: number;
  passable: boolean;
  bumpHint?: string;
  description: string;
}

// Text-presentation selector prevents browsers from rendering symbols as wide color emojis.
const VS15 = "\uFE0E";

export const TERRAINS: Readonly<Record<TerrainId, TerrainDef>> = {
  deep_ocean: {
    id: "deep_ocean",
    name: "Deep Ocean",
    biome: "Ocean",
    glyphs: ["≈", "~"],
    fg: ["#2b6cb0", "#2c5282"],
    bg: "#071426",
    moveCost: 99,
    passable: false,
    bumpHint: "Deep ocean blocks your way.",
    description: "Dark, fathomless swells stretching toward the horizon.",
  },
  coastal_shallows: {
    id: "coastal_shallows",
    name: "Coastal Shallows",
    biome: "Coast",
    glyphs: ["~", "≈"],
    fg: ["#4fd1c5", "#38b2ac"],
    bg: "#0b2938",
    moveCost: 2.4,
    passable: true,
    description: "Clear tidal water lapping lazily over sand and stone.",
  },
  river: {
    id: "river",
    name: "River",
    biome: "Waterway",
    glyphs: ["~", "≈"],
    fg: ["#63b3ed", "#4299e1"],
    bg: "#0b2239",
    moveCost: 2.5,
    passable: true,
    description: "A brisk, fordable current cutting through the land.",
  },
  sandy_beach: {
    id: "sandy_beach",
    name: "Sandy Beach",
    biome: "Coast",
    glyphs: ["·", "░", "."],
    fg: ["#ecc94b", "#d69e2e", "#e2c275"],
    bg: "#231e12",
    moveCost: 1.15,
    passable: true,
    description: "Warm sun-bleached sand littered with tiny shells.",
  },
  gravel_trail: {
    id: "gravel_trail",
    name: "Gravel Track",
    biome: "Lowlands",
    glyphs: ["·", ":", "."],
    fg: ["#cbd5e0", "#a0aec0"],
    bg: "#1d1b18",
    moveCost: 0.85,
    passable: true,
    description: "Firm, packed gravel that makes for swift footing.",
  },
  meadow: {
    id: "meadow",
    name: "Meadow",
    biome: "Grasslands",
    glyphs: [",", ".", "\"", "'"],
    fg: ["#68d391", "#48bb78", "#81e6a5"],
    bg: "#0d1f14",
    moveCost: 1.0,
    passable: true,
    description: "Soft swaying grasses and faint wildflowers.",
  },
  scrubland: {
    id: "scrubland",
    name: "Scrubland",
    biome: "Steppe",
    glyphs: [";", "'", ","],
    fg: ["#b7b756", "#9a9e46"],
    bg: "#191c10",
    moveCost: 1.25,
    passable: true,
    description: "Dry brush, hardy weeds, and sun-baked earth.",
  },
  light_woodland: {
    id: "light_woodland",
    name: "Light Woodland",
    biome: "Woodland",
    glyphs: [`♣${VS15}`, "τ", `♣${VS15}`],
    fg: ["#48bb78", "#38a169", "#68d391"],
    bg: "#0a1b11",
    moveCost: 1.3,
    passable: true,
    description: "Dappled sunlight filtering through open boughs.",
  },
  dense_forest: {
    id: "dense_forest",
    name: "Dense Forest",
    biome: "Deep Woods",
    glyphs: [`♠${VS15}`, `♣${VS15}`],
    fg: ["#2f855a", "#276749", "#38a169"],
    bg: "#07140d",
    moveCost: 1.65,
    passable: true,
    description: "Tangled evergreens and thick mossy undergrowth.",
  },
  swamp: {
    id: "swamp",
    name: "Swamp",
    biome: "Wetlands",
    glyphs: ["\"", "~", ";"],
    fg: ["#7f9c54", "#6b8e4e", "#5b7d53"],
    bg: "#121a12",
    moveCost: 2.6,
    passable: true,
    description: "Squelching peat, reeds, and stagnant pools.",
  },
  desert_dunes: {
    id: "desert_dunes",
    name: "Desert Dunes",
    biome: "Arid Desert",
    glyphs: ["░", "≈", "·"],
    fg: ["#f6ad55", "#dd9442", "#ed8936"],
    bg: "#24190d",
    moveCost: 1.5,
    passable: true,
    description: "Wind-sculpted ridges of shifting golden sand.",
  },
  rolling_hills: {
    id: "rolling_hills",
    name: "Rolling Hills",
    biome: "Uplands",
    glyphs: ["∩", "⌒", ","],
    fg: ["#9ae6b4", "#7fb37c", "#a3b87c"],
    bg: "#161d14",
    moveCost: 1.45,
    passable: true,
    description: "Broad grassy swells with long views of the countryside.",
  },
  rocky_highlands: {
    id: "rocky_highlands",
    name: "Rocky Highlands",
    biome: "Highlands",
    glyphs: ["^", "∩", "·"],
    fg: ["#a0aec0", "#8e9aaf", "#cbd5e0"],
    bg: "#1a1d22",
    moveCost: 1.95,
    passable: true,
    description: "Wind-scoured scree and jagged outcrops.",
  },
  sheer_cliff: {
    id: "sheer_cliff",
    name: "Sheer Peak",
    biome: "Mountains",
    glyphs: [`▲${VS15}`, "△"],
    fg: ["#e2e8f0", "#cbd5e0"],
    bg: "#1f242d",
    moveCost: 99,
    passable: false,
    bumpHint: "Sheer granite cliffs bar your ascent.",
    description: "Towering crags too steep to climb on foot.",
  },
  snowfield: {
    id: "snowfield",
    name: "Snowfield",
    biome: "Tundra",
    glyphs: ["*", "·", "░"],
    fg: ["#edf2f7", "#cbd5e0", "#bee3f8"],
    bg: "#17202b",
    moveCost: 1.75,
    passable: true,
    description: "Crisp wind-packed snow stretching across the frozen expanse.",
  },
  volcanic_basalt: {
    id: "volcanic_basalt",
    name: "Volcanic Basalt",
    biome: "Ashlands",
    glyphs: ["▒", "▓", "^"],
    fg: ["#9b8f8c", "#fc8181", "#718096"],
    bg: "#1a1213",
    moveCost: 1.4,
    passable: true,
    description: "Cracked obsidian flats veined with faint mineral ash.",
  },
};

export const ALL_TERRAIN_IDS: readonly TerrainId[] = Object.keys(TERRAINS) as TerrainId[];

export function getTerrainDef(id: TerrainId): TerrainDef {
  return TERRAINS[id] ?? TERRAINS.meadow;
}

export function renderTerrainVisual(
  id: TerrainId,
  x: number,
  y: number,
  seed = 1337,
): { g: string; fg: string; bg: string } {
  const def = getTerrainDef(id);
  const h = hashInt(x, y, seed);
  const g = def.glyphs[h % def.glyphs.length]!;
  const fg = def.fg[(h >>> 8) % def.fg.length]!;
  return { g, fg, bg: def.bg };
}
