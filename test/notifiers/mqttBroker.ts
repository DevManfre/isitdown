import { createServer, type AddressInfo, type Socket } from "node:net";
import { once } from "node:events";

/**
 * A broker on the loopback that speaks just enough of MQTT 3.1.1 to answer:
 * CONNACK to a CONNECT, PUBACK to a QoS 1 PUBLISH. It records what it was
 * sent, so the packets themselves are under test — the mqtt channel and the
 * Home Assistant mirror have no client library to trust instead.
 */
export interface Published {
  topic: string;
  retain: boolean;
  qos: number;
  raw: string;
  payload: Record<string, unknown>;
}

interface Connected {
  clientId: string;
  username?: string;
  password?: string;
}

function readString(buffer: Buffer, offset: number): [string, number] {
  const length = buffer.readUInt16BE(offset);
  return [buffer.subarray(offset + 2, offset + 2 + length).toString("utf8"), offset + 2 + length];
}

/** Splits a byte stream into packets: type byte, varint length, body. */
function packets(buffer: Buffer): { first: number; body: Buffer }[] {
  const out: { first: number; body: Buffer }[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const first = buffer[offset] as number;
    let length = 0;
    let multiplier = 1;
    let cursor = offset + 1;
    for (;;) {
      const byte = buffer[cursor] as number;
      length += (byte & 0x7f) * multiplier;
      multiplier *= 128;
      cursor += 1;
      if ((byte & 0x80) === 0) break;
    }
    out.push({ first, body: buffer.subarray(cursor, cursor + length) });
    offset = cursor + length;
  }
  return out;
}

export async function broker(options: { connack?: number; puback?: boolean } = {}) {
  const published: Published[] = [];
  const connected: Connected[] = [];
  let disconnects = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket: Socket) => {
    sockets.add(socket);
    let buffered = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      const all = packets(buffered);
      buffered = Buffer.alloc(0);
      for (const { first, body } of all) {
        const type = first & 0xf0;
        if (type === 0x10) {
          let [, cursor] = readString(body, 0); // "MQTT"
          const flags = body[cursor + 1] as number;
          cursor += 4;
          const [clientId, afterId] = readString(body, cursor);
          cursor = afterId;
          const entry: Connected = { clientId };
          if (flags & 0x80) [entry.username, cursor] = readString(body, cursor);
          if (flags & 0x40) [entry.password, cursor] = readString(body, cursor);
          connected.push(entry);
          socket.write(Buffer.from([0x20, 0x02, 0x00, options.connack ?? 0]));
        } else if (type === 0x30) {
          const [topic, cursor] = readString(body, 0);
          const id = body.readUInt16BE(cursor);
          published.push({
            topic,
            retain: (first & 0x01) === 1,
            qos: (first >> 1) & 0x03,
            raw: body.subarray(cursor + 2).toString("utf8"),
            // An empty payload is how a retained message is cleared.
            payload: body.length === cursor + 2 ? {} : (JSON.parse(body.subarray(cursor + 2).toString("utf8")) as Record<string, unknown>),
          });
          if (options.puback !== false) socket.write(Buffer.from([0x40, 0x02, id >> 8, id & 0xff]));
        } else if (type === 0xe0) {
          disconnects += 1;
        }
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`,
    published,
    connected,
    disconnects: () => disconnects,
    /** Drops every open connection, the way a broker that dies mid-publish would. */
    hangUp: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: () => server.close(),
  };
}
