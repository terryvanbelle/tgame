export interface GridCell {
  /** Single monospace-width Unicode glyph (with \uFE0E where needed). */
  g: string;
  /** 24-bit hex foreground color (e.g. "#4caf50"). */
  fg: string;
  /** 24-bit hex background color (e.g. "#0f1712"). */
  bg: string;
  /** Optional short hover/inspect description. */
  desc?: string;
}

export interface CellPatch {
  x: number;
  y: number;
  cell: GridCell;
}

export interface CommandHint {
  key: string;
  label: string;
}

export type WishQuotaLevel = "ok" | "warning" | "exhausted";

export interface WishQuotaStatus {
  level: WishQuotaLevel;
  hint?: string;
}

export interface HudState {
  x: number;
  y: number;
  terrainName: string;
  biomeName: string;
  statusMessage: string;
  playerName: string;
  playerColor: string;
  onlineCount: number;
  extraLines?: string[];
  commands: CommandHint[];
  wishQuota: WishQuotaStatus;
}

export type ServerMessage =
  | {
      type: "welcome";
      playerId: string;
      token: string;
      name: string;
      color: string;
      clientBuildHash: string;
    }
  | {
      type: "frame";
      full: boolean;
      cols: number;
      rows: number;
      cells: CellPatch[];
      hud: HudState;
    };

export type ClientMessage =
  | {
      type: "hello";
      token?: string;
      cols: number;
      rows: number;
    }
  | {
      type: "resize";
      cols: number;
      rows: number;
    }
  | {
      type: "move";
      dx: -1 | 0 | 1;
      dy: -1 | 0 | 1;
    }
  | {
      type: "interact";
    }
  | {
      type: "look";
      vx: number;
      vy: number;
    }
  | {
      type: "wish";
      text: string;
    };
