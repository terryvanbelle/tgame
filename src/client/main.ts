import type { ClientMessage, HudState, ServerMessage } from "../shared/protocol.ts";
import { CanvasGridRenderer } from "./canvasGrid.ts";

const TOKEN_STORAGE_KEY = "tgame_player_token";

const canvas = document.getElementById("grid") as HTMLCanvasElement;
const stage = document.getElementById("stage") as HTMLDivElement;
const hudPlayer = document.getElementById("hud-player") as HTMLSpanElement;
const hudTerrain = document.getElementById("hud-terrain") as HTMLSpanElement;
const hudCenter = document.getElementById("hud-center") as HTMLDivElement;
const hudExtra = document.getElementById("hud-extra") as HTMLSpanElement;
const hudCoords = document.getElementById("hud-coords") as HTMLSpanElement;
const wishBar = document.getElementById("wish-bar") as HTMLDivElement;
const wishInput = document.getElementById("wish-input") as HTMLInputElement;
const wishQuotaEl = document.getElementById("wish-quota") as HTMLSpanElement;
const helpModal = document.getElementById("help-modal") as HTMLDivElement;
const helpList = document.getElementById("help-list") as HTMLUListElement;

const renderer = new CanvasGridRenderer(canvas);

let ws: WebSocket | null = null;
let knownClientBuildHash: string | null = null;
let latestHud: HudState | null = null;
let hoverDesc: string | null = null;
let wishOpen = false;
let helpOpen = false;

const heldKeys = new Set<string>();

function send(msg: ClientMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function measureAndResize(notifyServer: boolean): { cols: number; rows: number } {
  const rect = stage.getBoundingClientRect();
  const dims = renderer.resizeToContainer(rect.width, rect.height);
  if (notifyServer) {
    send({ type: "resize", cols: dims.cols, rows: dims.rows });
  }
  return dims;
}

function renderHud(hud: HudState): void {
  latestHud = hud;

  hudPlayer.textContent = `@ ${hud.playerName}`;
  hudPlayer.style.color = hud.playerColor;
  hudTerrain.textContent = `${hud.terrainName} · ${hud.biomeName}`;
  hudCoords.textContent = `(${hud.x}, ${hud.y})`;

  const extraParts: string[] = [];
  if (hud.onlineCount > 1) extraParts.push(`${hud.onlineCount} online`);
  if (hud.extraLines && hud.extraLines.length > 0) extraParts.push(...hud.extraLines);
  hudExtra.textContent = extraParts.join(" · ");

  hudCenter.textContent = hoverDesc ?? hud.statusMessage ?? "";

  // Update '?' help list
  helpList.innerHTML = "";
  for (const cmd of hud.commands) {
    const li = document.createElement("li");
    const keySpan = document.createElement("span");
    keySpan.className = "cmd-key";
    keySpan.textContent = cmd.key;
    const labelSpan = document.createElement("span");
    labelSpan.className = "cmd-label";
    labelSpan.textContent = cmd.label;
    li.appendChild(keySpan);
    li.appendChild(labelSpan);
    helpList.appendChild(li);
  }

  // Update quota indicator shown only when '/' wish bar is open
  wishQuotaEl.className = "";
  if (hud.wishQuota.level !== "ok" && hud.wishQuota.hint) {
    wishQuotaEl.textContent = hud.wishQuota.hint;
    wishQuotaEl.classList.add(hud.wishQuota.level);
  } else {
    wishQuotaEl.textContent = "";
  }
}

function openWishBar(): void {
  if (helpOpen) setHelpOpen(false);
  wishOpen = true;
  heldKeys.clear();
  wishBar.classList.add("open");
  wishInput.value = "";
  wishInput.focus();
}

function closeWishBar(): void {
  wishOpen = false;
  wishInput.value = "";
  wishInput.blur();
  wishBar.classList.remove("open");
}

function setHelpOpen(open: boolean): void {
  helpOpen = open;
  if (open) {
    heldKeys.clear();
    helpModal.classList.add("open");
  } else {
    helpModal.classList.remove("open");
  }
}

function keyToDirection(key: string): { dx: -1 | 0 | 1; dy: -1 | 0 | 1 } | null {
  switch (key) {
    case "ArrowUp":
    case "w":
    case "W":
    case "k":
      return { dx: 0, dy: -1 };
    case "ArrowDown":
    case "s":
    case "S":
    case "j":
      return { dx: 0, dy: 1 };
    case "ArrowLeft":
    case "a":
    case "A":
    case "h":
      return { dx: -1, dy: 0 };
    case "ArrowRight":
    case "d":
    case "D":
    case "l":
      return { dx: 1, dy: 0 };
    case "y":
      return { dx: -1, dy: -1 };
    case "u":
      return { dx: 1, dy: -1 };
    case "b":
      return { dx: -1, dy: 1 };
    case "n":
      return { dx: 1, dy: 1 };
    default:
      return null;
  }
}

function getHeldMoveDelta(): { dx: -1 | 0 | 1; dy: -1 | 0 | 1 } | null {
  let dx = 0;
  let dy = 0;
  for (const k of heldKeys) {
    const d = keyToDirection(k);
    if (d) {
      dx += d.dx;
      dy += d.dy;
    }
  }
  const cdx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const cdy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  if (cdx === 0 && cdy === 0) return null;
  return { dx: cdx as -1 | 0 | 1, dy: cdy as -1 | 0 | 1 };
}

window.addEventListener("keydown", (e) => {
  if (wishOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeWishBar();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const text = wishInput.value.trim();
      closeWishBar();
      if (text) {
        send({ type: "wish", text });
      }
    }
    return;
  }

  if (e.key === "?") {
    e.preventDefault();
    setHelpOpen(!helpOpen);
    return;
  }

  if (helpOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      setHelpOpen(false);
    }
    return;
  }

  if (e.key === "/") {
    e.preventDefault();
    openWishBar();
    return;
  }

  if (e.key === " " || e.key === "e" || e.key === "E") {
    e.preventDefault();
    send({ type: "interact" });
    return;
  }

  const dir = keyToDirection(e.key);
  if (dir) {
    e.preventDefault();
    heldKeys.add(e.key);
    if (!e.repeat) {
      send({ type: "move", dx: dir.dx, dy: dir.dy });
    }
  }
});

window.addEventListener("keyup", (e) => {
  heldKeys.delete(e.key);
});

window.addEventListener("blur", () => {
  heldKeys.clear();
});

// Continuous smooth step polling while directional keys are held
setInterval(() => {
  if (wishOpen || helpOpen || heldKeys.size === 0) return;
  const delta = getHeldMoveDelta();
  if (delta) {
    send({ type: "move", dx: delta.dx, dy: delta.dy });
  }
}, 60);

// Hover-to-inspect in HUD
canvas.addEventListener("mousemove", (e) => {
  const pos = renderer.pixelToCell(e.clientX, e.clientY);
  if (!pos) {
    hoverDesc = null;
    if (latestHud) hudCenter.textContent = latestHud.statusMessage;
    return;
  }
  const cell = renderer.getCell(pos.vx, pos.vy);
  hoverDesc = cell?.desc ?? null;
  if (latestHud) {
    hudCenter.textContent = hoverDesc ?? latestHud.statusMessage;
  }
});

canvas.addEventListener("mouseleave", () => {
  hoverDesc = null;
  if (latestHud) hudCenter.textContent = latestHud.statusMessage;
});

// Click-to-step one tile toward the clicked cell
canvas.addEventListener("click", (e) => {
  if (wishOpen) {
    closeWishBar();
    return;
  }
  if (helpOpen) {
    setHelpOpen(false);
    return;
  }
  const pos = renderer.pixelToCell(e.clientX, e.clientY);
  if (!pos) return;
  const { cols, rows } = renderer.getDimensions();
  const centerX = Math.floor(cols / 2);
  const centerY = Math.floor(rows / 2);
  const dx = pos.vx > centerX ? 1 : pos.vx < centerX ? -1 : 0;
  const dy = pos.vy > centerY ? 1 : pos.vy < centerY ? -1 : 0;
  if (dx === 0 && dy === 0) {
    send({ type: "interact" });
  } else {
    send({ type: "move", dx: dx as -1 | 0 | 1, dy: dy as -1 | 0 | 1 });
  }
});

window.addEventListener("resize", () => {
  measureAndResize(true);
});

function connect(): void {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${proto}//${window.location.host}/ws`);
  ws = socket;

  socket.addEventListener("open", () => {
    const dims = measureAndResize(false);
    const savedToken = localStorage.getItem(TOKEN_STORAGE_KEY) ?? undefined;
    send({ type: "hello", token: savedToken, cols: dims.cols, rows: dims.rows });
  });

  socket.addEventListener("message", (event) => {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(String(event.data)) as ServerMessage;
    } catch {
      return;
    }

    if (msg.type === "welcome") {
      localStorage.setItem(TOKEN_STORAGE_KEY, msg.token);
      if (knownClientBuildHash && knownClientBuildHash !== msg.clientBuildHash) {
        // Client assets changed during a wish hot-swap: quietly reload into same session
        window.location.reload();
        return;
      }
      knownClientBuildHash = msg.clientBuildHash;
      return;
    }

    if (msg.type === "frame") {
      renderer.applyFrame(msg.full, msg.cols, msg.rows, msg.cells);
      renderHud(msg.hud);
    }
  });

  socket.addEventListener("close", () => {
    // Silent continuity: hold the last rendered frame with no error banner,
    // and reconnect automatically once the server finishes hot-swapping.
    if (ws === socket) {
      ws = null;
    }
    setTimeout(connect, 600);
  });

  socket.addEventListener("error", () => {
    socket.close();
  });
}

measureAndResize(false);
connect();
