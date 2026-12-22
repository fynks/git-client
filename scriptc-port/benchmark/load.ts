// A small HTTP load generator. It shares the CPUs with the server under test,
// so it keeps its own cost low: raw sockets, one reused read buffer each.
import { connect, type Socket } from "node:net";
import type { Server } from "../test/harness.ts";

interface Reply {
  status: number;
  /** Length of the body. */
  size: number;
}

/** A keep-alive connection that sends one request at a time. */
export class Connection {
  readonly #socket: Socket;
  #reply: PromiseWithResolvers<Reply> | null = null;
  #status = 0;
  #size = 0;
  /** Body bytes still to come; -1 before the head. */
  #missing = -1;

  constructor(port: number) {
    this.#socket = connect({
      port,
      host: "127.0.0.1",
      noDelay: true,
      onread: {
        buffer: Buffer.allocUnsafe(256 * 1024),
        callback: (length, buffer) => {
          this.#receive(length, buffer as Buffer);
          return true;
        },
      },
    });
    const fail = () =>
      this.#reply?.reject(new Error("The connection was closed."));
    this.#socket.on("error", fail).on("close", fail);
  }

  send(request: Buffer): Promise<Reply> {
    this.#reply = Promise.withResolvers();
    this.#socket.write(request);
    return this.#reply.promise;
  }

  close(): void {
    this.#reply = null;
    this.#socket.destroy();
  }

  #receive(length: number, buffer: Buffer): void {
    let body = length;
    if (this.#missing < 0) {
      // Both servers send the whole head in the first packet, with a length.
      const head = buffer.toString("latin1", 0, Math.min(length, 2048));
      const end = head.indexOf("\r\n\r\n");
      const size = /\r\ncontent-length: *(\d+)/i.exec(head)?.[1];
      if (end < 0 || !size) throw new Error(`Unexpected reply: ${head}`);
      this.#status = Number(head.slice(9, 12));
      this.#size = this.#missing = Number(size);
      body -= end + 4;
    }
    this.#missing -= body;
    if (this.#missing > 0) return;
    this.#missing = -1;
    this.#reply?.resolve({ status: this.#status, size: this.#size });
  }
}

export const get = (server: Server, path: string): Buffer =>
  Buffer.from(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nCookie: ${server.cookie}\r\n\r\n`,
  );

export interface Load {
  /** Latency of every request, in ms. */
  latencies: number[];
  /** Requests per second. */
  rate: number;
  /** Replies other than 200, or with another length than the first one. */
  errors: number;
  bytes: number;
  /** CPU time of this process relative to the run's length: near 1, the client
   *  is what limits the rate. */
  clientCpu: number;
}

/** Repeat one request on every connection for a while, at least `least` times. */
export async function load(
  port: number,
  request: Buffer,
  clients: number,
  seconds: number,
  least = 0,
): Promise<Load> {
  const connections = Array.from(
    { length: clients },
    () => new Connection(port),
  );
  const latencies: number[] = [];
  let bytes = -1;
  let errors = 0;
  const cpu = process.cpuUsage();
  const start = performance.now();
  const end = start + seconds * 1000;
  await Promise.all(
    connections.map(async (connection) => {
      let sent = performance.now();
      while (sent < end || latencies.length < least) {
        const reply = await connection.send(request);
        const now = performance.now();
        latencies.push(now - sent);
        sent = now;
        if (bytes < 0) bytes = reply.size;
        if (reply.status !== 200 || reply.size !== bytes) errors++;
      }
    }),
  );
  const elapsed = performance.now() - start;
  const { user, system } = process.cpuUsage(cpu);
  for (const connection of connections) connection.close();
  return {
    latencies,
    rate: (latencies.length / elapsed) * 1000,
    errors,
    bytes,
    clientCpu: (user + system) / 1000 / elapsed,
  };
}
