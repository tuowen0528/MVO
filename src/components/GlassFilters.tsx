import { surface } from "./glassSurface";
import { attachOptics } from "./liveOptics";
import { useEffect, useRef, useState } from "react";

// Dimensions in logical pixels. The displacement map stretches to the live
// backdrop of the host, so masks and subpixel scrolling remain compositor work.
const profiles = {
  control: [102, 36, 18, 8, 14],
  frame: [46, 32, 8, 4, 5],
  readout: [96, 31, 15.5, 7, 11],
  round: [26, 26, 13, 7, 7],
  pill: [52, 23, 11.5, 6, 6],
  knob: [42, 27, 13.5, 12, 9],
  tools: [480, 42, 21, 7, 13],
  toolbar: [810, 50, 25, 8, 16],
  panel: [480, 368, 26, 14, 36],
  selection: [440, 140, 12, 6, 10],
  wide: [840, 58, 10, 6, 9],
};
type Profile = keyof typeof profiles;

// A single moving light per profile. Only the illuminated profile needs a
// frame, and no animation runs when the pointer comes to rest.
function useGlassLight() {
  const root = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const reduce = matchMedia("(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce)");
    const lights = new Map(Array.from(root.current!.querySelectorAll("feDistantLight"),
      light => [light.id, light]));
    let active: Element | undefined;
    let current = 235, target = current, frame = 0, last = 0;
    const draw = (time: number) => {
      frame = 0;
      if (!active) return;
      const dt = Math.min(time - last, 32);
      last = time;
      current += (target - current) * (1 - Math.exp(-dt / 55));
      active.setAttribute("azimuth", current.toFixed(1));
      if (Math.abs(target - current) > .15) frame = requestAnimationFrame(draw);
    };
    const clear = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      current = target = 235;
      active?.setAttribute("azimuth", "235");
      active = undefined;
    };
    const move = (event: PointerEvent) => {
      if (reduce.matches) return;
      const node = event.target instanceof Element ? event.target.closest<HTMLElement>(
        "[data-light], .button, .icon-button, .menu-content, .popover-content, .toast, .tag-filter-button, .filter-row"
      ) : null;
      const name = node?.dataset.light ?? (node?.matches(".icon-button") ? "round"
        : node?.matches(".menu-content, .popover-content, .toast") ? "panel" : "control");
      const panel = node?.closest<HTMLElement>('[data-optic="panel"], [data-optic="bar"]');
      const own = panel?.style.getPropertyValue("--optic").match(/optic-\d+/)?.[0];
      const light = node && (own && node === panel
        ? root.current?.querySelector("#" + own + " feDistantLight")
        : lights.get("light-" + name));
      if (!node || !light) {
        if (active) clear();
        return;
      }
      if (active !== light) clear();
      active = light;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      target = 190 + 150 * (event.clientX - rect.left) / rect.width
        + 28 * ((event.clientY - rect.top) / rect.height - .5);
      if (!frame) frame = requestAnimationFrame(draw);
    };
    document.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", clear);
    reduce.addEventListener("change", clear);
    return () => {
      clear();
      document.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", clear);
      reduce.removeEventListener("change", clear);
    };
  }, []);
  return root;
}

export function GlassFilters() {
  const root = useGlassLight();
  useEffect(() => {
    if (!root.current || !CSS.supports("backdrop-filter", 'url("#glass-control")') ||
        CSS.supports("-webkit-touch-callout", "none")) return;
    return attachOptics(root.current);
  }, [root]);
  const [maps] = useState(() => (Object.keys(profiles) as Profile[]).map(name => ({
    name, url: surface(profiles[name]), bevel: profiles[name][3], thickness: profiles[name][4],
  })));
  return (
    <svg ref={root} width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}>
      <defs>
        {maps.map(({ name, url, bevel, thickness }) => (
          <filter key={name} id={"glass-" + name} x="0" y="0" width="100%" height="100%"
            colorInterpolationFilters="sRGB">
            <feImage href={url} preserveAspectRatio="none" result="surface" />
            <feDisplacementMap in="SourceGraphic" in2="surface" scale={thickness * 1.4}
              xChannelSelector="R" yChannelSelector="G" result="refracted" />
            {/* Only larger surfaces split the spectrum. One displacement
                pass suffices for the many small marks in a media grid. */}
            {(name === "panel" || name === "toolbar" || name === "tools") && (
              <>
                <feDisplacementMap in="SourceGraphic" in2="surface" scale={thickness * 1.32}
                  xChannelSelector="R" yChannelSelector="G" result="longWave" />
                <feDisplacementMap in="SourceGraphic" in2="surface" scale={thickness * 1.48}
                  xChannelSelector="R" yChannelSelector="G" result="shortWave" />
                <feColorMatrix in="longWave" result="red" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" />
                <feColorMatrix in="refracted" result="green" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" />
                <feColorMatrix in="shortWave" result="blue" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" />
                <feBlend in="red" in2="green" mode="screen" result="rg" />
                <feBlend in="rg" in2="blue" mode="screen" result="refracted" />
              </>
            )}
            {/* Blur the interior, keeping the steep rim in focus so it can
                bend actual details from behind the panel. */}
            {name === "panel" && (
              <>
                <feGaussianBlur in="SourceGraphic" stdDeviation="11" edgeMode="duplicate" result="frost" />
                <feComponentTransfer in="surface" result="depthMask">
                  <feFuncA type="gamma" amplitude="1" exponent="6" offset="0" />
                </feComponentTransfer>
                <feComposite in="frost" in2="depthMask" operator="in" result="interior" />
                <feComposite in="interior" in2="refracted" operator="over" result="refracted" />
              </>
            )}
            <feSpecularLighting in="surface" surfaceScale={bevel * 1.3} specularConstant=".55"
              specularExponent="23" lightingColor="#ffffff" result="glint">
              <feDistantLight id={"light-" + name} azimuth="235" elevation="37" />
            </feSpecularLighting>
            <feBlend in="refracted" in2="glint" mode="screen" />
          </filter>
        ))}
      </defs>
    </svg>
  );
}
