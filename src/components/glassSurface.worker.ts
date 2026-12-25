import { drawSurface } from "./glassSurface";

// Reuse the backing store for consecutive shapes. Only the optical geometry
// gets encoded here. The actual backdrop and light always stay live.
const canvas = new OffscreenCanvas(1, 1);
self.onmessage = async ({ data }: MessageEvent<number[]>) => {
  try {
    if (!drawSurface(canvas, data)) throw new Error("2D canvas unavailable");
    const reader = new FileReader();
    reader.onload = () => self.postMessage(reader.result);
    reader.onerror = () => self.postMessage(null);
    reader.readAsDataURL(await canvas.convertToBlob());
  } catch {
    self.postMessage(null);
  }
};
