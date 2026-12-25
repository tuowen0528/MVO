type ThumbnailSource = Blob | string | null;
type Entry = {
  load: () => Promise<ThumbnailSource>;
  url?: string | null;
  owned: boolean;
  bytes: number;
  subscribers: Set<() => void>;
};

// Bound concurrent native reads independently of the number of mounted
// cards. Scrolling past a row cancels queued work before it reaches SQLite.
export class ThumbnailCache {
  private readonly entries = new Map<string, Entry>();
  private readonly queue = new Map<string, Entry>();
  private readonly idle = new Map<string, Entry>();
  private idleBytes = 0;
  private running = 0;

  constructor(
    private readonly concurrency: number,
    private readonly maxBytes = 24 * 1024 * 1024,
    private readonly maxEntries = 220,
  ) {}

  peek(key: string) {
    return this.entries.get(key)?.url;
  }

  watch(key: string, load: Entry["load"], notify: () => void) {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { load, owned: false, bytes: 0, subscribers: new Set() };
      this.entries.set(key, entry);
      this.queue.set(key, entry);
    }
    if (this.idle.delete(key)) this.idleBytes -= entry.bytes;
    entry.subscribers.add(notify);
    this.pump();
    return () => {
      if (!entry.subscribers.delete(notify) || entry.subscribers.size) return;
      if (this.queue.delete(key)) this.entries.delete(key);
      else if (entry.url !== undefined) this.retire(key, entry);
    };
  }

  private pump() {
    while (this.running < this.concurrency && this.queue.size) {
      const [key, entry] = this.queue.entries().next().value!;
      this.queue.delete(key);
      this.running++;
      void this.fetch(key, entry);
    }
  }

  private async fetch(key: string, entry: Entry) {
    try {
      const source = await entry.load();
      if (source && typeof source !== "string") {
        entry.url = URL.createObjectURL(source);
        entry.owned = true;
        entry.bytes = source.size;
      } else {
        entry.url = source;
        entry.bytes = (source?.length ?? 0) * 2;
      }
    } catch {
      entry.url = null;
    } finally {
      this.running--;
      if (!entry.subscribers.size) this.retire(key, entry);
      this.pump();
    }
    for (const notify of [...entry.subscribers]) notify();
  }

  // Visible resources stay valid even under cache pressure. Only idle
  // object URLs count towards the retention budget and can be revoked.
  private retire(key: string, entry: Entry) {
    if (!entry.url) {
      this.entries.delete(key);
      return;
    }
    this.idle.set(key, entry);
    this.idleBytes += entry.bytes;
    while (this.idle.size > this.maxEntries || this.idleBytes > this.maxBytes) {
      const [oldKey, old] = this.idle.entries().next().value!;
      this.idle.delete(oldKey);
      this.entries.delete(oldKey);
      this.idleBytes -= old.bytes;
      if (old.owned && old.url) URL.revokeObjectURL(old.url);
    }
  }
}
