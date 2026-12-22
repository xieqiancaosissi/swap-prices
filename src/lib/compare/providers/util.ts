export const QUOTE_TIMEOUT_MS = 25_000;

/**
 * Per-provider serialization with a minimum gap between calls, so a
 * full-matrix refresh doesn't trip upstream rate limits (Kyber 3rps,
 * Rango demo key, Socket public endpoint...).
 */
const chains: Record<string, Promise<void>> = {};

export function throttled<T>(key: string, minGapMs: number, fn: () => Promise<T>): Promise<T> {
  const prev = chains[key] ?? Promise.resolve();
  let release!: () => void;
  chains[key] = new Promise<void>((res) => (release = res));
  return prev.then(async () => {
    try {
      return await fn();
    } finally {
      setTimeout(release, minGapMs);
    }
  });
}

const REDACTED = "REDACTED";
/** header names that carry a credential (x-api-key, x-lifi-api-key, Authorization, …) */
const SECRET_HEADER = /authorization|api[-_]?key|token|secret/i;
/** whole query-param names only, so fromToken / tokenIn / inputToken stay intact */
const SECRET_QUERY = /([?&](?:api[-_]?key|key|access[-_]?token|token|secret)=)[^&#]*/gi;

function redactHeader(name: string, value: string): string {
  if (!SECRET_HEADER.test(name)) return value;
  // keep "Bearer" so the curl still shows what kind of credential goes there
  const scheme = /authorization/i.test(name) ? /^(\w+)\s+\S/.exec(value)?.[1] : undefined;
  return scheme ? `${scheme} ${REDACTED}` : REDACTED;
}

/**
 * Reproduce a fetch call as a copy-paste curl. This string is sent to the
 * browser (the /api/compare response, the copy button), so credentials are
 * replaced with REDACTED here, the one place every provider's curl is built.
 */
export function buildCurl(url: string, init: RequestInit): string {
  const parts = [`curl '${url.replace(SECRET_QUERY, `$1${REDACTED}`)}'`];
  if (init.method && init.method !== "GET") parts.push(`-X ${init.method}`);
  const headers = (init.headers as Record<string, string>) ?? {};
  for (const [k, v] of Object.entries(headers)) {
    parts.push(`-H '${k}: ${redactHeader(k, v)}'`);
  }
  if (init.body) parts.push(`-d '${String(init.body)}'`);
  return parts.join(" ");
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

const BACKOFFS_MS = [3_000, 8_000];

/**
 * Hosts that kept returning 429 after retries get a short cooldown during which
 * we fail fast (single attempt), so one exhausted provider can't stall a whole
 * matrix refresh behind backoff sleeps. Kept short so a transient 429 (common on
 * the shared Rango demo key) self-heals within a refresh or two rather than
 * blacking out the column for minutes.
 */
const BREAKER_MS = 60_000;
const brokenUntil = new Map<string, number>();

export async function fetchJson(
  url: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; body: unknown; curl: string; latencyMs: number }> {
  const curl = buildCurl(url, init);
  const host = new URL(url).host;
  const tripped = (brokenUntil.get(host) ?? 0) > Date.now();

  // time only the request round-trip, not our own throttle/backoff waits;
  // on retries keep the last (successful) attempt's latency
  const timed = async () => {
    const t0 = performance.now();
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS) });
    return { r, ms: performance.now() - t0 };
  };

  let { r: res, ms: latencyMs } = await timed();
  if (!tripped) {
    for (const backoff of BACKOFFS_MS) {
      if (res.status !== 429) break;
      await sleep(backoff);
      ({ r: res, ms: latencyMs } = await timed());
    }
  }
  if (res.status === 429) brokenUntil.set(host, Date.now() + BREAKER_MS);
  else brokenUntil.delete(host);
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = await res.text().catch(() => null);
  }
  return { ok: res.ok, status: res.status, body, curl, latencyMs };
}

export function errMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    for (const key of ["message", "msg", "error"]) {
      if (typeof b[key] === "string" && b[key]) return b[key] as string;
    }
  }
  if (typeof body === "string" && body) return body.slice(0, 200);
  return fallback;
}
