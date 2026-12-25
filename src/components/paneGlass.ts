// A moving backdrop always stays with the compositor. For a stationary
// workspace surface, run the exact SVG filter once on a full-DPI canvas.
// Reuse the result only until one of its source layers or lights changes.
const rails = ".assets-toolbar, .topbar-actions, .timeline-controls";

function timelineTint(ctx: CanvasRenderingContext2D, bounds: DOMRect, img: HTMLImageElement, dpr: number) {
  // Match object-fit: cover before applying the timeline's 20px blur and
  // transformed image bounds. Never read back or serialize thumbnail pixels.
  const cw = img.clientWidth, ch = img.clientHeight;
  const scale = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
  const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
  const crop = document.createElement("canvas");
  crop.width = Math.round(cw * dpr);
  crop.height = Math.round(ch * dpr);
  const c = crop.getContext("2d");
  if (!c) return false;
  c.scale(dpr, dpr);
  c.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
  const blur = document.createElement("canvas");
  blur.width = crop.width;
  blur.height = crop.height;
  const b = blur.getContext("2d");
  if (!b) return false;
  b.filter = "blur(" + 20 * dpr + "px) saturate(128%)";
  b.drawImage(crop, 0, 0);
  const rect = img.getBoundingClientRect();
  ctx.globalAlpha = Number(getComputedStyle(img.parentElement!).opacity);
  ctx.drawImage(blur, rect.x - bounds.x, rect.y - bounds.y, rect.width, rect.height);
  return true;
}

function rasterize(pane: HTMLElement, layer: HTMLCanvasElement, image: HTMLImageElement) {
  const rail = pane.matches(rails);
  const toolbar = pane.matches(".assets-toolbar");
  const timeline = pane.matches(".timeline-controls");
  if (!pane.isConnected || !pane.clientWidth || !pane.clientHeight || pane.getAnimations().length) return;
  if (!rail && getComputedStyle(pane).position !== "relative") return;
  if (toolbar && pane.parentElement?.querySelector(".asset-scroll")?.scrollTop) return;
  const thumbnail = timeline ? pane.parentElement?.querySelector<HTMLImageElement>(".timeline-tint img") : null;
  if (thumbnail && (!thumbnail.naturalWidth || !thumbnail.clientWidth || thumbnail.getAnimations().length)) return;

  const shell = pane.closest(".workspace-shell");
  if (!shell || !image.naturalWidth) return;
  const dpr = window.devicePixelRatio;
  const width = Math.round(pane.clientWidth * dpr), height = Math.round(pane.clientHeight * dpr);
  const source = document.createElement("canvas");
  source.width = layer.width = width;
  source.height = layer.height = height;
  const ctx = source.getContext("2d"), output = layer.getContext("2d");
  if (!ctx || !output || !("filter" in output)) return;
  ctx.fillStyle = getComputedStyle(toolbar ? pane.parentElement! : shell).backgroundColor;
  ctx.fillRect(0, 0, width, height);
  if (!toolbar) {
    const scene = getComputedStyle(shell, "::before");
    const region = shell.getBoundingClientRect(), bounds = pane.getBoundingClientRect();
    const scale = Math.max(parseFloat(scene.width) / image.naturalWidth,
      parseFloat(scene.height) / image.naturalHeight);
    if (!Number.isFinite(scale)) return;
    const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
    ctx.globalAlpha = Number(scene.opacity);
    ctx.scale(dpr, dpr);
    ctx.drawImage(image, region.x + (region.width - w) / 2 - bounds.x - pane.clientLeft,
      region.y + (region.height - h) / 2 - bounds.y - pane.clientTop, w, h);
    if (rail) {
      ctx.globalAlpha = 1;
      const base = pane.closest(timeline ? ".timeline-dock" : ".workspace-topbar")!;
      ctx.fillStyle = getComputedStyle(base).backgroundColor;
      ctx.fillRect(0, 0, pane.clientWidth, pane.clientHeight);
      if (thumbnail && !timelineTint(ctx, bounds, thumbnail, dpr)) return;
    }
  }
  const prefix = rail ? "saturate(128%) " : "saturate(125%) blur(" + 1.15 * dpr + "px) ";
  output.filter = prefix + pane.style.getPropertyValue("--optic");
  if (output.filter === "none") return;
  output.drawImage(source, 0, 0);
  if (rail) {
    output.filter = "none";
    output.fillStyle = getComputedStyle(pane).backgroundColor;
    output.fillRect(0, 0, width, height);
  }
  if (!layer.isConnected) pane.prepend(layer);
  if (rail) pane.dataset.barCache = "";
  else pane.dataset.rasterized = "";
}

function watch(pane: HTMLElement, filter: SVGFilterElement, image: HTMLImageElement) {
  const layer = document.createElement("canvas");
  layer.className = "pane-glass";
  layer.setAttribute("aria-hidden", "true");
  let timer = 0;
  const events = new AbortController();
  const options = { signal: events.signal, capture: true, passive: true };
  function live() {
    clearTimeout(timer);
    delete pane.dataset.rasterized;
    delete pane.dataset.barCache;
  }
  function invalidate() {
    live();
    timer = window.setTimeout(() => rasterize(pane, layer, image), 90);
  }

  const changes = new MutationObserver(invalidate);
  changes.observe(filter, { attributes: true, subtree: true });
  const size = new ResizeObserver(invalidate);
  const parent = pane.parentElement!;
  if (pane.matches(".timeline-controls")) {
    size.observe(pane.closest(".timeline-dock")!);
    const tint = new MutationObserver(records => {
      if (records.some(r => (r.target as Element).closest(".timeline-tint") ||
        [...r.addedNodes, ...r.removedNodes].some(n => n instanceof Element && n.matches(".timeline-tint")))) {
        invalidate();
      }
    });
    tint.observe(parent, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    events.signal.addEventListener("abort", () => tint.disconnect());
    for (const type of ["load", "animationend", "animationcancel"]) {
      parent.addEventListener(type, e => {
        if (e.target instanceof Element && e.target.closest(".timeline-tint")) invalidate();
      }, options);
    }
  } else if (pane.matches(".assets-toolbar")) {
    parent.addEventListener("scroll", e => {
      if (e.target instanceof Element && e.target.matches(".asset-scroll")) {
        if (e.target.scrollTop) live();
        else invalidate();
      }
    }, options);
  } else {
    for (const type of ["animationend", "animationcancel"]) {
      pane.addEventListener(type, e => { if (e.target === pane) invalidate(); }, options);
    }
  }
  return {
    invalidate, live,
    dispose() {
      live();
      size.disconnect();
      changes.disconnect();
      events.abort();
      layer.remove();
    },
  };
}

export function paneGlass() {
  const panes = new Map<HTMLElement, ReturnType<typeof watch>>();
  const image = new Image();
  const invalidate = () => panes.forEach(p => p.invalidate());
  const theme = new MutationObserver(invalidate);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  window.addEventListener("resize", invalidate);
  image.onload = invalidate;
  return {
    live(pane: HTMLElement) { panes.get(pane)?.live(); },
    update(pane: HTMLElement, filter: SVGFilterElement) {
      if (!panes.has(pane)) {
        panes.set(pane, watch(pane, filter, image));
        if (!image.src) image.src = "/fjord.webp";
      }
      panes.get(pane)!.invalidate();
    },
    remove(pane: HTMLElement) {
      panes.get(pane)?.dispose();
      panes.delete(pane);
    },
    dispose() {
      image.onload = null;
      theme.disconnect();
      window.removeEventListener("resize", invalidate);
      panes.forEach(p => p.dispose());
      panes.clear();
    },
  };
}
