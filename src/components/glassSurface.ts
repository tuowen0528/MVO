// RG encodes the ray's intersection with the backdrop, alpha the convex
// surface height for the lighting pass. A flat center keeps text legible.
export function drawSurface(canvas: HTMLCanvasElement | OffscreenCanvas, [width, height, radius, bevel]: number[]) {
  const density = height < 48 ? 2 : 1;
  const w = canvas.width = width * density;
  const h = canvas.height = height * density;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const data = ctx.createImageData(w, h);
  // The flat center and mirrored quadrants have identical normals, apart
  // from the signs of their axes. Keep full resolution and clamped rounding.
  const pixels = data.data;
  const flat = new Uint32Array(Uint8Array.of(128, 128, 0, 255).buffer)[0];
  new Uint32Array(pixels.buffer).fill(flat);
  for (let y = 0; y < h / 2; y++) {
    const dy = (y + .5) / density - height / 2;
    const limit = (y + .5) / density < bevel ? w / 2 : Math.min(w / 2, (radius + bevel) * density);
    for (let x = 0; x < limit; x++) {
      const dx = (x + .5) / density - width / 2;
      const qx = Math.abs(dx) - width / 2 + radius;
      const qy = Math.abs(dy) - height / 2 + radius;
      const corner = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      const depth = radius - corner - Math.min(Math.max(qx, qy), 0);
      const nx = corner ? Math.max(qx, 0) / corner : Number(qx > qy);
      const ny = corner ? Math.max(qy, 0) / corner : Number(qy >= qx);
      const slope = Math.min(1, Math.max(0, 1 - depth / bevel));
      const z = Math.sqrt(1 - slope * slope);
      const bend = Math.asin(slope) - Math.asin(slope / 1.48);
      const shift = Math.tan(bend) * (.56 + .44 * z) * 180;
      const i = (y * w + x) * 4;
      const j = i + (w - 1 - 2 * x) * 4;
      const bottom = (h - 1 - 2 * y) * w * 4;
      const sx = Math.sign(dx) * nx * shift, sy = Math.sign(dy) * ny * shift;
      pixels[i] = pixels[i + bottom] = 128 - sx;
      pixels[j] = pixels[j + bottom] = 128 + sx;
      pixels[i + 1] = pixels[j + 1] = 128 - sy;
      pixels[i + bottom + 1] = pixels[j + bottom + 1] = 128 + sy;
      pixels[i + 3] = pixels[j + 3] = pixels[i + bottom + 3] = pixels[j + bottom + 3] = 64 + 191 * z;
    }
  }
  ctx.putImageData(data, 0, 0);
  return true;
}

export function surface(shape: number[]) {
  const canvas = document.createElement("canvas");
  if (drawSurface(canvas, shape)) return canvas.toDataURL();
}
