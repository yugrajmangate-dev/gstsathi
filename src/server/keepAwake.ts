// Render's free plan puts a service to sleep after 15 minutes without a visit, and on Dec 27 a
// sleeping service answered the first visits with "502 Bad Gateway" instead of waking. While judges
// may open the demo, the server visits its own public address every 10 minutes, which counts as a
// visit, so it stays awake. It stops by itself at KEEP_AWAKE_UNTIL; without that setting it does nothing.

export interface KeepAwakeOptions {
  /** The service's public address, for example https://gstsathi.onrender.com. */
  url: string | undefined;
  /** ISO time to stop at, for example 2027-01-08T12:30:00Z. */
  until: string | undefined;
  everyMs?: number;
  now?: () => number;
  fetch?: (url: string, init?: RequestInit) => Promise<unknown>;
}

export interface KeepAwake {
  target: string;
  until: number;
  /** One visit, if still inside the window. Returns whether it visited. */
  tick: () => Promise<boolean>;
  stop: () => void;
}

export function startKeepAwake(options: KeepAwakeOptions): KeepAwake | undefined {
  const until = Date.parse(options.until ?? '');
  const now = options.now ?? Date.now;
  if (!options.url || Number.isNaN(until) || now() >= until) return undefined;
  const target = new URL('/api/health', options.url).toString();
  const visit = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  const tick = async () => {
    if (now() >= until) {
      stop();
      return false;
    }
    try {
      await visit(target, { signal: AbortSignal.timeout(30_000) });
    } catch {
      // A missed visit is fine: the next one is 10 minutes later.
    }
    return true;
  };
  timer = setInterval(() => void tick(), options.everyMs ?? 10 * 60_000);
  timer.unref();
  return { target, until, tick, stop };
}
