import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startGameServer } from "../src/core/server.ts";
import type { ServerMessage } from "../src/shared/protocol.ts";

function connectWs(url: string): Promise<{
  ws: WebSocket;
  nextMessage: <T extends ServerMessage["type"]>(type: T, timeoutMs?: number) => Promise<Extract<ServerMessage, { type: T }>>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue: ServerMessage[] = [];
    const waiters: Array<(msg: ServerMessage) => void> = [];

    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as ServerMessage;
      const waiter = waiters.shift();
      if (waiter) waiter(msg);
      else queue.push(msg);
    });

    ws.addEventListener("open", () => {
      const nextRaw = (timeoutMs = 3000): Promise<ServerMessage> => {
        if (queue.length > 0) return Promise.resolve(queue.shift()!);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error("Timed out waiting for WS message")), timeoutMs);
          waiters.push((m) => {
            clearTimeout(timer);
            res(m);
          });
        });
      };

      const nextMessage = async <T extends ServerMessage["type"]>(
        type: T,
        timeoutMs = 3000,
      ): Promise<Extract<ServerMessage, { type: T }>> => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const msg = await nextRaw(Math.max(100, deadline - Date.now()));
          if (msg.type === type) {
            return msg as Extract<ServerMessage, { type: T }>;
          }
        }
        throw new Error(`Timed out waiting for message type "${type}"`);
      };

      const close = (): Promise<void> =>
        new Promise((res) => {
          if (ws.readyState === WebSocket.CLOSED) {
            res();
            return;
          }
          ws.addEventListener("close", () => res(), { once: true });
          ws.close();
        });

      resolve({ ws, nextMessage, close });
    });

    ws.addEventListener("error", (err) => reject(err));
  });
}

test("end-to-end server smoke test: multiplayer WebSockets, wish capture, and state-preserving restart", async () => {
  const smokeDir = process.env.TGAME_SMOKE_DATA_DIR;
  const tempDir = smokeDir
    ? fs.mkdtempSync(path.join(os.tmpdir(), "tgame-smoke-copy-"))
    : fs.mkdtempSync(path.join(os.tmpdir(), "tgame-e2e-"));

  if (smokeDir && fs.existsSync(smokeDir)) {
    fs.cpSync(smokeDir, tempDir, { recursive: true });
  }

  try {
    // 1. Boot server
    const server1 = await startGameServer({ host: "127.0.0.1", port: 0, dataDir: tempDir, seed: 2026 });
    const baseUrl = `http://${server1.host}:${server1.port}`;
    const wsUrl = `ws://${server1.host}:${server1.port}/ws`;

    // Health check & static client HTML
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Terry's Game/);

    // 2. Connect Player 1 and Player 2 concurrently
    const c1 = await connectWs(wsUrl);
    c1.ws.send(JSON.stringify({ type: "hello", cols: 31, rows: 15 }));
    const w1 = await c1.nextMessage("welcome");
    const f1 = await c1.nextMessage("frame");

    assert.ok(w1.name.length > 0);
    assert.ok(w1.color.startsWith("#"));
    assert.equal(f1.full, true);
    assert.equal(f1.cols, 31);
    assert.equal(f1.rows, 15);

    const c2 = await connectWs(wsUrl);
    c2.ws.send(JSON.stringify({ type: "hello", cols: 31, rows: 15 }));
    const w2 = await c2.nextMessage("welcome");
    const f2 = await c2.nextMessage("frame");

    assert.notEqual(w1.playerId, w2.playerId);
    assert.notEqual(w1.name, w2.name);
    assert.equal(f2.hud.onlineCount, 2);

    // 3. Ensure walkable neighbor, move Player 1, and submit a '/' wish
    const p1 = server1.simulation.getEntityById(w1.playerId)!;
    const origX = p1.x;
    const origY = p1.y;
    server1.simulation.setTile(origX + 1, origY, "meadow");

    c1.ws.send(JSON.stringify({ type: "move", dx: 1, dy: 0 }));
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(server1.simulation.getEntityById(w1.playerId)!.x, origX + 1);

    c1.ws.send(JSON.stringify({ type: "wish", text: "This game needs boats" }));
    await new Promise((r) => setTimeout(r, 80));
    const pendingWishes = server1.wishQueue.listPendingFiles();
    assert.equal(pendingWishes.length, 1);
    const envelope = server1.wishQueue.readEnvelope(pendingWishes[0]!);
    assert.equal(envelope.wishText, "This game needs boats");
    assert.equal(envelope.playerPos.x, origX + 1);

    await c1.close();
    await c2.close();
    await server1.close();

    // 4. Simulate hot-swap restart against persisted data and verify state preservation
    const server2 = await startGameServer({ host: "127.0.0.1", port: 0, dataDir: tempDir });
    const wsUrl2 = `ws://${server2.host}:${server2.port}/ws`;

    const c1Rejoin = await connectWs(wsUrl2);
    c1Rejoin.ws.send(JSON.stringify({ type: "hello", token: w1.token, cols: 31, rows: 15 }));
    const w1Rejoin = await c1Rejoin.nextMessage("welcome");
    const f1Rejoin = await c1Rejoin.nextMessage("frame");

    assert.equal(w1Rejoin.playerId, w1.playerId);
    assert.equal(w1Rejoin.name, w1.name);
    assert.equal(f1Rejoin.hud.x, origX + 1);
    assert.equal(f1Rejoin.hud.y, origY);

    await c1Rejoin.close();
    await server2.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
