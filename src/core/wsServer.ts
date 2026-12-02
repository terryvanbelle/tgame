import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import type http from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD_BYTES = 1024 * 1024; // 1 MiB safety cap

export class WsConnection extends EventEmitter {
  private readonly socket: Duplex;
  private buffer: Buffer = Buffer.alloc(0);
  private fragmentedChunks: Buffer[] = [];
  private fragmentedOpcode: number | null = null;
  private closed = false;

  constructor(socket: Duplex) {
    super();
    this.socket = socket;

    socket.on("data", (chunk: Buffer) => this.handleData(chunk));
    socket.on("close", () => this.markClosed());
    socket.on("end", () => this.markClosed());
    socket.on("error", () => this.markClosed());
  }

  get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed;
  }

  sendText(text: string): void {
    if (!this.isOpen) return;
    const payload = Buffer.from(text, "utf8");
    this.writeFrame(0x1, payload);
  }

  ping(): void {
    if (!this.isOpen) return;
    this.writeFrame(0x9, Buffer.alloc(0));
  }

  close(code = 1000): void {
    if (!this.isOpen) return;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    try {
      this.writeFrame(0x8, payload);
    } catch {
      // Ignore write errors during shutdown
    }
    this.socket.end();
    this.markClosed();
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit("close");
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    const len = payload.length;
    let header: Buffer;

    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }

    this.socket.write(Buffer.concat([header, payload]));
  }

  private handleData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < offset + 2) return;
        payloadLen = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (this.buffer.length < offset + 8) return;
        const bigLen = this.buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close(1009);
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009);
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) {
        return;
      }

      let maskKey: Buffer | null = null;
      if (masked) {
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const rawPayload = this.buffer.subarray(offset, offset + payloadLen);
      this.buffer = this.buffer.subarray(offset + payloadLen);

      let payload: Buffer;
      if (maskKey) {
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = rawPayload[i]! ^ maskKey[i & 3]!;
        }
      } else {
        payload = Buffer.from(rawPayload);
      }

      // Control frames
      if (opcode === 0x8) {
        this.close(1000);
        return;
      }
      if (opcode === 0x9) {
        this.writeFrame(0xA, payload); // Pong
        continue;
      }
      if (opcode === 0xA) {
        continue; // Ignore Pong
      }

      // Data frames (supports fragmented messages)
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (opcode === 0x1) {
            this.emit("message", payload.toString("utf8"));
          }
        } else {
          this.fragmentedOpcode = opcode;
          this.fragmentedChunks = [payload];
        }
      } else if (opcode === 0x0 && this.fragmentedOpcode !== null) {
        this.fragmentedChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragmentedChunks);
          const op = this.fragmentedOpcode;
          this.fragmentedOpcode = null;
          this.fragmentedChunks = [];
          if (op === 0x1) {
            this.emit("message", full.toString("utf8"));
          }
        }
      }
    }
  }
}

/**
 * Attaches an RFC 6455 WebSocket upgrade handler to a Node HTTP server.
 */
export function attachWebSocketServer(
  server: http.Server,
  wsPath: string,
  onConnection: (conn: WsConnection, req: http.IncomingMessage) => void,
): void {
  server.on("upgrade", (req, socket, head) => {
    const urlPath = (req.url ?? "/").split("?")[0];
    if (urlPath !== wsPath) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string" || key.length === 0) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );

    const conn = new WsConnection(socket);
    onConnection(conn, req);
    if (head && head.length > 0) {
      socket.emit("data", head);
    }
  });
}
