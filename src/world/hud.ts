import type { CommandHint, HudState, WishQuotaStatus } from "../shared/protocol.ts";
import { getPlayerComponent, type Entity } from "./entities.ts";
import type { WorldContext, WorldFeature } from "./features/index.ts";
import { getTerrainDef } from "./terrains.ts";

const BASE_COMMANDS: readonly CommandHint[] = [
  { key: "Arrows / WASD / hjkl", label: "Move (bump to interact)" },
  { key: "Space / e", label: "Interact" },
  { key: "Hover", label: "Inspect tile" },
  { key: "/", label: "Whisper a wish" },
  { key: "?", label: "Toggle this help" },
];

export function buildCommandsList(features: readonly WorldFeature[]): CommandHint[] {
  const cmds: CommandHint[] = [...BASE_COMMANDS];
  for (const feature of features) {
    if (feature.contributeCommands) {
      cmds.push(...feature.contributeCommands());
    }
  }
  return cmds;
}

export function buildHudState(
  world: WorldContext,
  features: readonly WorldFeature[],
  player: Entity,
  onlineCount: number,
  wishQuota: WishQuotaStatus,
): HudState {
  const p = getPlayerComponent(player);
  const terrain = getTerrainDef(world.getTile(player.x, player.y));

  const extraLines: string[] = [];
  for (const feature of features) {
    if (feature.contributeHud) {
      extraLines.push(...feature.contributeHud(world, player));
    }
  }

  return {
    x: player.x,
    y: player.y,
    terrainName: terrain.name,
    biomeName: terrain.biome,
    statusMessage: p.statusMessage,
    playerName: p.name,
    playerColor: p.color,
    onlineCount,
    extraLines: extraLines.length > 0 ? extraLines : undefined,
    commands: buildCommandsList(features),
    wishQuota,
  };
}
