import SurfaceWorker from "./glassSurface.worker?worker&inline";
import { surface } from "./glassSurface";

interface Request {
  key: string;
  shape: number[];
  apply: (url: string) => void;
}

type Slot = { worker: Worker; job?: Request };

// Keep one pending resize per element. Obsolete intermediate sizes never
// queue up behind a rapid drag. Small controls and first paint are synchronous.
export function createSurfacePool() {
  const limit = Math.min(2, Math.max(0, (navigator.hardwareConcurrency || 2) - 1));
  const cache = new Map<string, { url: string; pixels: number }>();
  const latest = new Map<Element, Request>();
  const workers: Slot[] = [];
  let budget = 0;
  let enabled = limit > 0 && typeof OffscreenCanvas !== "undefined" && typeof Worker !== "undefined";
  let timer = 0;

  function retain(job: Request, url: string) {
    if (cache.has(job.key)) return;
    const [width, height] = job.shape;
    const pixels = width * height * (height < 48 ? 4 : 1);
    cache.set(job.key, { url, pixels });
    budget += pixels;
    // Account for decoded RGBA images, not just the length of PNG strings.
    while (budget > 8 * 1024 * 1024 || cache.size > 96) {
      const [oldKey, old] = cache.entries().next().value!;
      budget -= old.pixels;
      cache.delete(oldKey);
    }
  }

  function local(job: Request) {
    const url = cache.get(job.key)?.url ?? surface(job.shape);
    if (url) {
      retain(job, url);
      job.apply(url);
    }
  }

  function stop() {
    clearTimeout(timer);
    for (const slot of workers) slot.worker.terminate();
    workers.length = 0;
  }

  function fallback() {
    enabled = false;
    stop();
    for (const job of latest.values()) local(job);
    latest.clear();
  }

  function create() {
    const slot: Slot = { worker: new SurfaceWorker() };
    workers.push(slot);
    slot.worker.onerror = fallback;
    slot.worker.onmessageerror = fallback;
    slot.worker.onmessage = ({ data }: MessageEvent<string | null>) => {
      const job = slot.job;
      if (!job || !data) return fallback();
      slot.job = undefined;
      for (const [el, request] of latest) {
        if (request.key !== job.key) continue;
        latest.delete(el);
        retain(job, data);
        request.apply(data);
      }
      pump();
    };
    return slot;
  }

  function pump() {
    clearTimeout(timer);
    for (const job of latest.values()) {
      if (workers.some(slot => slot.job?.key === job.key)) continue;
      try {
        const idle = workers.find(slot => !slot.job) ?? (workers.length < limit ? create() : null);
        if (!idle) return;
        idle.job = job;
        idle.worker.postMessage(job.shape);
      } catch {
        return fallback();
      }
    }
    if (!latest.size) timer = window.setTimeout(stop, 10000);
  }

  return {
    request(el: Element, job: Request, initial: boolean) {
      latest.delete(el);
      const cached = cache.get(job.key);
      if (cached) {
        cache.delete(job.key);
        cache.set(job.key, cached);
        job.apply(cached.url);
      } else if (initial || !enabled || job.shape[0] * job.shape[1] < 18000) {
        local(job);
      } else {
        latest.set(el, job);
        pump();
      }
    },
    cancel(el: Element) { latest.delete(el); },
    dispose() {
      latest.clear();
      cache.clear();
      stop();
    },
  };
}
