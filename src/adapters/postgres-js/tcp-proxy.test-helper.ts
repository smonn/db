import { once } from "node:events";
import { createServer, connect, type Server, type Socket } from "node:net";

export type TcpProxy = {
  /** `url` with its host and port pointed at the proxy. */
  readonly url: string;
  /** Resets every client socket, so the client reads ECONNRESET, and drops its server side. */
  readonly resetAll: () => void;
  /** Forwards nothing until `thaw`, on the connections that are open and the ones that follow. */
  readonly freeze: () => void;
  readonly thaw: () => void;
  readonly close: () => Promise<void>;
};

/** Forwards TCP from a free port on localhost to the server `url` names. */
export async function startTcpProxy(url: string): Promise<TcpProxy> {
  const target = new URL(url);
  const pairs = new Set<readonly [Socket, Socket]>();
  let frozen = false;
  const server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    const pair = [client, upstream] as const;
    pairs.add(pair);
    for (const socket of pair) {
      socket.on("error", () => {});
      socket.on("close", () => {
        pairs.delete(pair);
        client.destroy();
        upstream.destroy();
      });
    }
    if (!frozen) forward(pair);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    url: proxiedUrl(url, server),
    resetAll() {
      for (const [client, upstream] of pairs) {
        client.resetAndDestroy();
        upstream.destroy();
      }
    },
    freeze() {
      frozen = true;
      for (const [client, upstream] of pairs) {
        client.unpipe(upstream);
        upstream.unpipe(client);
      }
    },
    thaw() {
      frozen = false;
      for (const pair of pairs) forward(pair);
    },
    async close() {
      server.close();
      for (const [client, upstream] of pairs) {
        client.destroy();
        upstream.destroy();
      }
      await once(server, "close");
    },
  };
}

function proxiedUrl(url: string, server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the proxy did not bind a TCP port");
  }
  const proxied = new URL(url);
  proxied.hostname = "127.0.0.1";
  proxied.port = String(address.port);
  return proxied.href;
}

function forward([client, upstream]: readonly [Socket, Socket]): void {
  client.pipe(upstream);
  upstream.pipe(client);
}
