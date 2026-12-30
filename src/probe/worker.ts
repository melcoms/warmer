/*!
 * Parts of this code, the server list and the map data come from Roughly Here
 * (https://github.com/GBerghoff/roughly-here), used under this licence:
 *
 * MIT License
 *
 * Copyright (c) 2026 GBerghoff
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
// Off-main-thread HTTP HEAD latency timer so WebGL/UI frames never add jitter to wall-clock RTTs.
interface ProbeRequest {
  type: 'probe';
  id: number;
  url: string;
  timeoutMs: number;
}

interface AbortRequest {
  type: 'abort';
  id: number;
}

interface AbortAllRequest {
  type: 'abortAll';
}

type WorkerMessage = ProbeRequest | AbortRequest | AbortAllRequest;

const MAX_TIMING_CACHE = 512;
const controllers = new Map<number, AbortController>();
const timingCache = new Map<string, PerformanceResourceTiming>();

try {
  performance.setResourceTimingBufferSize?.(2048);
} catch {
  // ignore in restricted worker environments
}

function cacheEntry(entry: PerformanceResourceTiming): void {
  if (!entry.name) return;
  if (timingCache.size >= MAX_TIMING_CACHE) {
    const oldest = timingCache.keys().next().value;
    if (oldest !== undefined) timingCache.delete(oldest);
  }
  timingCache.set(entry.name, entry);
}

let hasObserver = false;
if (typeof PerformanceObserver !== 'undefined') {
  try {
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        cacheEntry(e as PerformanceResourceTiming);
      }
    });
    obs.observe({ type: 'resource', buffered: false });
    hasObserver = true;
  } catch {
    hasObserver = false;
  }
}

function lookupTiming(full: string): PerformanceResourceTiming | undefined {
  const cached = timingCache.get(full);
  if (cached) {
    timingCache.delete(full);
    return cached;
  }
  const list = performance.getEntriesByName?.(full);
  return list && list.length > 0 ? (list[list.length - 1] as PerformanceResourceTiming) : undefined;
}

function bust(url: string): string {
  return url + (url.includes('?') ? '&' : '?') + 'r=' + Math.random().toString(36).slice(2);
}

self.addEventListener('message', async (ev: MessageEvent<WorkerMessage>) => {
  const msg = ev.data;
  if (msg.type === 'abort') {
    controllers.get(msg.id)?.abort();
    controllers.delete(msg.id);
    return;
  }
  if (msg.type === 'abortAll') {
    for (const ctl of controllers.values()) ctl.abort();
    controllers.clear();
    return;
  }

  const { id, url, timeoutMs } = msg;
  const full = bust(url);
  const ctl = new AbortController();
  controllers.set(id, ctl);
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const t0 = performance.now();
    await fetch(full, {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctl.signal,
    });
    const wall = performance.now() - t0;
    let rttMs = wall > 0 ? wall : NaN;
    let tao = false;
    let entry = lookupTiming(full);
    if (!entry && hasObserver) {
      // Allow ResourceTiming DidFinishLoading IPC task to flush without stalling normal probes.
      await new Promise((r) => setTimeout(r, 0));
      entry = lookupTiming(full);
    }
    if (entry && entry.requestStart > 0 && entry.responseStart > entry.requestStart) {
      rttMs = entry.responseStart - entry.requestStart;
      tao = true;
    } else if (entry && entry.responseEnd > entry.fetchStart && entry.fetchStart > 0) {
      const dur = entry.responseEnd - entry.fetchStart;
      if (dur > 0 && (!Number.isFinite(rttMs) || dur < rttMs)) rttMs = dur;
    }
    self.postMessage({ id, rttMs, tao });
  } catch {
    self.postMessage({ id, error: true });
  } finally {
    clearTimeout(timer);
    controllers.delete(id);
  }
});
