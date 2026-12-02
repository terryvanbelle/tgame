import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { buildClient } from "../../scripts/build.ts";
import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";
import { getPlayerComponent } from "../world/entities.ts";
import { WorldSimulation } from "../world/simulation.ts";
import { generateRuntimeIdentity } from "./nameGenerator.ts";
import { StateStore } from "./stateStore.ts";
import { UsageTracker } from "./usageTracker.ts";
import { WishQueue } from "./wishQueue.ts";
import { attachWebSocketServer, type WsConnection } from "./wsServer.ts";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const DIST_DIR = path.join(ROOT, "dist");
const TICK_MS = 50; // 20 Hz real-time simulation
const CHECKPOINT_MS = 10_000;

interface ClientSession {
  conn: WsConnection;
  playerId: string | null;
  token: string | null;
  cols: number;
  rows: number;
  needsFullFrame: boolean;
}

export interface GameServerOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  seed?: number;
  wishAllowlist?: readonly string[];
}

export interface RunningGameServer {
  readonly host: string;
  readonly port: number;
  readonly simulation: WorldSimulation;
  readonly store: StateStore;
  readonly wishQueue: WishQueue;
  readonly usageTracker: UsageTracker;
  readonly clientBuildHash: string;
  flushState(): void;
  close(): Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function ensureClientBuilt(): string {
  const metaPath = path.join(DIST_DIR, "client", "build-meta.json");
  if (!fs.existsSync(metaPath)) {
    return buildClient().clientBuildHash;
  }
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as { clientBuildHash?: string };
    return meta.clientBuildHash ?? buildClient().clientBuildHash;
  } catch {
    return buildClient().clientBuildHash;
  }
}

export async function startGameServer(options: GameServerOptions = {}): Promise<RunningGameServer> {
  const host = options.host ?? process.env.TGAME_HOST ?? "127.0.0.1";
  const requestedPort = options.port ?? (Number(process.env.TGAME_PORT) || 3000);
  const dataDir = options.dataDir ?? process.env.TGAME_DATA_DIR ?? path.join(ROOT, "data");

  const clientBuildHash = ensureClientBuilt();
  const store = new StateStore(dataDir);
  const wishQueue = new WishQueue(dataDir, options.wishAllowlist);
  const usageTracker = new UsageTracker({ dataDir });

  const loaded = store.load();
  const simulation = new WorldSimulation({
    state: loaded ?? undefined,
    seed: options.seed ?? (Number(process.env.TGAME_SEED) || undefined),
  });

  // Persist initial world creation right away
  if (!loaded) {
    store.save(simulation.exportState());
    simulation.consumeDirtyChunkKeys();
  }

  const sessions = new Set<ClientSession>();
  const playerSessions = new Map<string, ClientSession>();

  const sendJson = (conn: WsConnection, msg: ServerMessage): void => {
    conn.sendText(JSON.stringify(msg));
  };

  const broadcastFrames = (): void => {
    const quota = usageTracker.getQuotaStatus();
    for (const session of sessions) {
      if (!session.playerId || !session.conn.isOpen) continue;
      const frame = simulation.buildFrameForPlayer(
        session.playerId,
        session.cols,
        session.rows,
        quota,
        session.needsFullFrame,
      );
      if (!frame) continue;
      session.needsFullFrame = false;
      sendJson(session.conn, {
        type: "frame",
        full: frame.full,
        cols: frame.cols,
        rows: frame.rows,
        cells: frame.cells,
        hud: frame.hud,
      });
    }
  };

  const flushState = (): void => {
    if (!simulation.isDirty()) return;
    const dirtyChunks = simulation.consumeDirtyChunkKeys();
    store.save(simulation.exportState(), dirtyChunks);
  };

  const httpServer = http.createServer((req, res) => {
    const rawUrl = (req.url ?? "/").split("?")[0] ?? "/";

    if (rawUrl === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          tickCount: simulation.tickCount,
          online: simulation.getOnlinePlayerCount(),
          clientBuildHash,
        }),
      );
      return;
    }

    let filePath: string;
    if (rawUrl === "/" || rawUrl === "/index.html") {
      filePath = path.join(DIST_DIR, "client", "index.html");
    } else if (rawUrl.startsWith("/client/") || rawUrl.startsWith("/shared/")) {
      const normalized = path.normalize(rawUrl).replace(/^(\.\.(\/|\\|$))+/, "");
      filePath = path.join(DIST_DIR, normalized);
    } else {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
      return;
    }

    if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
      return;
    }

    const ext = path.extname(filePath);
    res.writeHead(200, {
      "content-type": MIME_TYPES[ext] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  });

  attachWebSocketServer(httpServer, "/ws", (conn) => {
    const session: ClientSession = {
      conn,
      playerId: null,
      token: null,
      cols: 61,
      rows: 27,
      needsFullFrame: true,
    };
    sessions.add(session);

    conn.on("message", (raw: string) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw) as ClientMessage;
      } catch {
        return;
      }

      if (msg.type === "hello") {
        session.cols = typeof msg.cols === "number" ? msg.cols : 61;
        session.rows = typeof msg.rows === "number" ? msg.rows : 27;

        const existingByToken = msg.token ? simulation.findPlayerByToken(msg.token) : undefined;
        const attach = (preferredName?: string, preferredColor?: string) => {
          if (!conn.isOpen) return;
          const { player } = simulation.joinOrResumePlayer({
            token: msg.token,
            preferredName,
            preferredColor,
          });
          const prevSession = playerSessions.get(player.id);
          if (prevSession && prevSession !== session) {
            prevSession.playerId = null;
            prevSession.conn.close(1000);
          }

          const p = getPlayerComponent(player);
          session.playerId = player.id;
          session.token = p.token;
          session.needsFullFrame = true;
          playerSessions.set(player.id, session);

          sendJson(conn, {
            type: "welcome",
            playerId: player.id,
            token: p.token,
            name: p.name,
            color: p.color,
            clientBuildHash,
          });
          broadcastFrames();
        };

        if (existingByToken) {
          attach();
        } else {
          void generateRuntimeIdentity({
            existingNames: simulation.getExistingPlayerNames(),
            existingColors: simulation.getExistingPlayerColors(),
            usageTracker,
          }).then((identity) => attach(identity.name, identity.color));
        }
        return;
      }

      if (!session.playerId) return;

      if (msg.type === "resize") {
        session.cols = msg.cols;
        session.rows = msg.rows;
        session.needsFullFrame = true;
        return;
      }

      if (msg.type === "move") {
        simulation.requestMove(session.playerId, msg.dx, msg.dy, Date.now());
        return;
      }

      if (msg.type === "interact") {
        simulation.requestInteract(session.playerId, Date.now());
        return;
      }

      if (msg.type === "look") {
        const desc = simulation.inspectViewportCell(session.playerId, msg.vx, msg.vy);
        if (desc) {
          const player = simulation.getEntityById(session.playerId);
          if (player) simulation.setPlayerStatus(player, desc);
        }
        return;
      }

      if (msg.type === "wish") {
        const player = simulation.getEntityById(session.playerId);
        if (!player) return;
        const p = getPlayerComponent(player);
        const snapshot = simulation.buildWishSnapshot(player.id);
        if (!snapshot) return;
        // One-way wish capture: intentionally sends NO reply to the player.
        wishQueue.enqueue({
          playerId: player.id,
          playerToken: session.token ?? undefined,
          playerName: p.name,
          playerPos: { x: player.x, y: player.y },
          wishText: msg.text,
          statusMessage: p.statusMessage,
          visualContext: snapshot,
        });
      }
    });

    conn.on("close", () => {
      sessions.delete(session);
      if (session.playerId && playerSessions.get(session.playerId) === session) {
        playerSessions.delete(session.playerId);
        simulation.disconnectPlayer(session.playerId);
      }
    });
  });

  const tickTimer = setInterval(() => {
    simulation.tick(Date.now());
    broadcastFrames();
  }, TICK_MS);

  const checkpointTimer = setInterval(() => {
    flushState();
  }, CHECKPOINT_MS);

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;

  const close = async (): Promise<void> => {
    clearInterval(tickTimer);
    clearInterval(checkpointTimer);
    for (const session of sessions) {
      session.conn.close(1001);
    }
    sessions.clear();
    playerSessions.clear();
    // Force full flush on shutdown so zero state is ever lost across hot-swaps
    store.save(simulation.exportState());
    simulation.consumeDirtyChunkKeys();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  };

  return {
    host,
    port: actualPort,
    simulation,
    store,
    wishQueue,
    usageTracker,
    clientBuildHash,
    flushState,
    close,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startGameServer()
    .then((srv) => {
      console.log(`tgame server listening at http://${srv.host}:${srv.port} (seed: ${srv.simulation.seed})`);
      const shutdown = () => {
        void srv.close().then(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error("Failed to start tgame server:", err);
      process.exit(1);
    });
}
