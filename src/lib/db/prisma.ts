import dns from "node:dns";
import net from "node:net";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const FALLBACK_DNS_SERVERS = ["1.1.1.1", "8.8.8.8"];
const DNS_RETRY_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EREFUSED", "ESERVFAIL"]);

let fallbackResolver: dns.Resolver | undefined;
function getFallbackResolver(): dns.Resolver {
  if (!fallbackResolver) {
    fallbackResolver = new dns.Resolver();
    fallbackResolver.setServers(FALLBACK_DNS_SERVERS);
  }
  return fallbackResolver;
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

/**
 * Falls back to public DNS resolvers when the local DNS server refuses or fails
 * to resolve the database host, while keeping the original hostname for TLS SNI.
 */
function lookupWithFallback(
  hostname: string,
  options: dns.LookupOptions | number | LookupCallback,
  callback?: LookupCallback,
): void {
  const cb: LookupCallback =
    typeof options === "function" ? options : (callback as LookupCallback);
  const opts: dns.LookupOptions =
    typeof options === "object" && options !== null
      ? options
      : typeof options === "number"
        ? { family: options }
        : {};

  dns.lookup(hostname, opts, (err, address, family) => {
    if (!err || net.isIP(hostname) !== 0 || !DNS_RETRY_CODES.has(err.code ?? "")) {
      cb(err, address, family);
      return;
    }

    const resolver = getFallbackResolver();
    const resolveV4 = () =>
      resolver.resolve4(hostname, (v4Err, addresses) => {
        if (!v4Err && addresses.length > 0) {
          if (opts.all) {
            cb(
              null,
              addresses.map((addr) => ({ address: addr, family: 4 })),
            );
          } else {
            cb(null, addresses[0], 4);
          }
          return;
        }
        cb(err, address, family);
      });

    if (opts.family === 6) {
      resolver.resolve6(hostname, (v6Err, addresses) => {
        if (!v6Err && addresses.length > 0) {
          if (opts.all) {
            cb(
              null,
              addresses.map((addr) => ({ address: addr, family: 6 })),
            );
          } else {
            cb(null, addresses[0], 6);
          }
          return;
        }
        cb(err, address, family);
      });
      return;
    }

    resolveV4();
  });
}

function createSocketWithDnsFallback(): net.Socket {
  const socket = new net.Socket();
  const originalConnect = socket.connect.bind(socket);

  socket.connect = ((
    portOrOptions: number | string | net.SocketConnectOpts,
    hostOrListener?: string | (() => void),
    connectionListener?: () => void,
  ) => {
    if (typeof portOrOptions === "number" && typeof hostOrListener === "string") {
      return originalConnect(
        {
          port: portOrOptions,
          host: hostOrListener,
          lookup: lookupWithFallback as unknown as net.TcpSocketConnectOpts["lookup"],
        },
        connectionListener,
      );
    }
    return originalConnect(
      portOrOptions as net.SocketConnectOpts,
      hostOrListener as (() => void) | undefined,
    );
  }) as typeof socket.connect;

  return socket;
}

function createPrismaClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not defined in the environment");
  }

  const maxConnections = Number(process.env.PG_POOL_MAX);
  const adapter = new PrismaPg({
    connectionString,
    max: Number.isFinite(maxConnections) && maxConnections > 0 ? maxConnections : 10,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    stream: createSocketWithDnsFallback,
  });

  return new PrismaClient({
    adapter,
    log:
      process.env.NODE_ENV === "development"
        ? ["warn", "error"]
        : ["error"],
  });
}

export function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.prisma) {
    globalForPrisma.prisma = createPrismaClient();
  }
  return globalForPrisma.prisma;
}

// Lazy proxy defers DATABASE_URL validation until first DB access so builds
// (e.g. Docker multi-stage builds without runtime secrets) do not fail at import time.
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop, receiver) {
    const client = getPrismaClient();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
