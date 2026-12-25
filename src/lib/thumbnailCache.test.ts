import { describe, expect, it, vi } from "vitest";
import { ThumbnailCache } from "./thumbnailCache";

describe("thumbnail scheduling", () => {
  it("shares one read across views and drops requests that leave the queue", async () => {
    const cache = new ThumbnailCache(1);
    let resolve!: (url: string) => void;
    const load = vi.fn(() => new Promise<string>(done => { resolve = done; }));
    const first = vi.fn(), second = vi.fn(), skipped = vi.fn(async () => "skipped");
    const leave = cache.watch("first", load, first);
    const release = cache.watch("first", load, second);
    cache.watch("skipped", skipped, vi.fn())();
    const next = vi.fn(async () => "next");
    cache.watch("second", next, vi.fn());
    expect(next).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
    leave();
    resolve("ready");
    await vi.waitFor(() => expect(cache.peek("second")).toBe("next"));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    expect(skipped).not.toHaveBeenCalled();
    release();
    expect(cache.peek("first")).toBe("ready");
  });

  it("keeps live blob URLs pinned and releases idle ones under byte pressure", async () => {
    const cache = new ThumbnailCache(2, 5);
    const revoked = vi.fn();
    const original = URL;
    class TestURL extends original {
      static createObjectURL = vi.fn().mockReturnValueOnce("blob:a").mockReturnValueOnce("blob:b");
      static revokeObjectURL = revoked;
    }
    vi.stubGlobal("URL", TestURL);
    try {
      const load = async () => new Blob(["1234"]);
      const a = cache.watch("a", load, vi.fn());
      const b = cache.watch("b", load, vi.fn());
      await vi.waitFor(() => expect(cache.peek("b")).toBe("blob:b"));
      b();
      expect(revoked).not.toHaveBeenCalled();
      a();
      expect(revoked).toHaveBeenCalledExactlyOnceWith("blob:b");
      expect(cache.peek("a")).toBe("blob:a");
      expect(cache.peek("b")).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("allows a failed load to be retried on remount", async () => {
    const cache = new ThumbnailCache(1);
    const leave = cache.watch("x", async () => { throw new Error("detached"); }, vi.fn());
    await vi.waitFor(() => expect(cache.peek("x")).toBeNull());
    leave();
    cache.watch("x", async () => "restored", vi.fn());
    await vi.waitFor(() => expect(cache.peek("x")).toBe("restored"));
  });
});
