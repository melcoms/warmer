export interface Server {
  id: string;
  city: string;
  lat: number;
  lon: number;
  url: string;
}

export interface PingResult {
  server: Server;
  /** Round trips in ms on a warm connection. Empty if the server never answered. */
  samples: number[];
}

const SAMPLES = 10;
const CONCURRENT_SERVERS = 6; // more than this and the pings start delaying each other
const TIMEOUT_MS = 5000;

/** Light in fibre covers ~200 km per ms, and a round trip goes there and back. */
export const MAX_KM_PER_RTT_MS = 100;

async function timeRequest(url: string): Promise<number> {
  const start = performance.now();
  // no-cors: the reply is unreadable, but all we need is when it arrived.
  const response = await fetch(url, {
    mode: "no-cors",
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const elapsed = performance.now() - start;
  // Finish the body so the browser can reuse this connection for the next sample.
  await response.arrayBuffer();
  return elapsed;
}

async function pingServer(server: Server): Promise<PingResult> {
  const samples: number[] = [];
  try {
    await timeRequest(server.url); // discarded: includes DNS, TCP and TLS setup
    for (let i = 0; i < SAMPLES; i++) samples.push(await timeRequest(server.url));
  } catch {
    // Timed out or blocked: keep whatever samples we already have.
  }
  return { server, samples };
}

export async function pingAll(
  servers: Server[],
  onResult: (result: PingResult) => void,
): Promise<void> {
  const queue = [...servers];
  const worker = async () => {
    for (let server = queue.shift(); server; server = queue.shift()) {
      onResult(await pingServer(server));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENT_SERVERS }, worker));
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
