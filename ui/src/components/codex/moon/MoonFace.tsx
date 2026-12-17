import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CssMoon } from "./CssMoon";
import { type MoonOrientation, orientMoon } from "./moonOrientation";
import { loadMoonTexture } from "./moonTexture";
import { type MoonTexture, renderMoonDisc } from "./projectMoon";

const MINUTE_MS = 60_000;
const CACHE_LIMIT = 8;

// An 8×8 Bayer screen preserves both the maria and faint earthshine at 1×.
const BAYER = [
  0, 48, 12, 60, 3, 51, 15, 63, 32, 16, 44, 28, 35, 19, 47, 31, 8, 56, 4, 52,
  11, 59, 7, 55, 40, 24, 36, 20, 43, 27, 39, 23, 2, 50, 14, 62, 1, 49, 13, 61,
  34, 18, 46, 30, 33, 17, 45, 29, 10, 58, 6, 54, 9, 57, 5, 53, 42, 26, 38, 22,
  41, 25, 37, 21,
];

function screenDisc(colour: ImageData, mono: ImageData) {
  const { data, width } = colour;
  const out = mono.data;
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!data[i + 3]) continue;
      const luma =
        0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      const threshold = (BAYER[(y % 8) * 8 + (x % 8)] + 0.5) * 4;
      // Expand the map's muted midtones without changing the silhouette.
      const value = (luma - 12) * 1.35 > threshold ? 255 : 0;
      out[i] = value;
      out[i + 1] = value;
      out[i + 2] = value;
      out[i + 3] = data[i + 3];
    }
  }
}

interface Disc {
  colour: ImageData;
  mono?: ImageData;
}

/** The full-colour source stays immutable, even across repeated inspections. */
const rendered = new Map<string, Disc>();

function renderCached(
  ctx: CanvasRenderingContext2D,
  minute: number,
  px: number,
  texture: MoonTexture,
  orientation: MoonOrientation,
  dithered: boolean,
): ImageData {
  const key = `${minute}:${px}`;
  let disc = rendered.get(key);
  if (!disc) {
    const colour = ctx.createImageData(px, px);
    renderMoonDisc({
      size: px,
      texture,
      orientation,
      earthshine: 0.14,
      target: colour.data,
    });
    disc = { colour };
    rendered.set(key, disc);
    if (rendered.size > CACHE_LIMIT) {
      const oldest = rendered.keys().next().value;
      if (oldest !== undefined) rendered.delete(oldest);
    }
  }
  if (!dithered) return disc.colour;
  if (!disc.mono) {
    disc.mono = ctx.createImageData(px, px);
    screenDisc(disc.colour, disc.mono);
  }
  return disc.mono;
}

function useMoonTexture(): MoonTexture | null {
  const [texture, setTexture] = useState<MoonTexture | null>(null);
  useEffect(() => {
    let live = true;
    loadMoonTexture().then((t) => {
      if (live) setTexture(t);
    });
    return () => {
      live = false;
    };
  }, []);
  return texture;
}

/** North-up projection of the NASA colour map, or a phase-only fallback. */
export function MoonFace({
  date,
  size,
  className,
  dithered = false,
}: {
  date: Date;
  /** Edge length in CSS pixels. */
  size: number;
  className?: string;
  dithered?: boolean;
}) {
  const minute = Math.floor(date.getTime() / MINUTE_MS);
  const orientation = useMemo(
    () => orientMoon(new Date(minute * MINUTE_MS)),
    [minute],
  );
  const { sunDir } = orientation;
  const illumPct = Math.round(((1 + sunDir[2]) / 2) * 100);
  const waxing = sunDir[0] > 0;
  const label = `Moon, ${illumPct}% lit`;
  const texture = useMoonTexture();
  const [canvasFailed, setCanvasFailed] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const px = Math.max(1, Math.round(size * Math.min(2, dpr)));

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !texture) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setCanvasFailed(true);
      return;
    }
    ctx.putImageData(
      renderCached(ctx, minute, px, texture, orientation, dithered),
      0,
      0,
    );
  }, [texture, minute, px, orientation, dithered]);

  if (!texture || canvasFailed) {
    return (
      <span role="img" aria-label={label} className={className}>
        <CssMoon illumPct={illumPct} waxing={waxing} size={size} />
      </span>
    );
  }
  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={label}
      width={px}
      height={px}
      className={className}
      style={{ width: `${size}px`, height: `${size}px` }}
    />
  );
}
