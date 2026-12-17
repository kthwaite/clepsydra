import SunCalc from "suncalc";
import { formatDurationHM, formatTimeHM } from "#/lib/time";
import { MOON_GLYPHS, MOON_NAMES, moonAt } from "./moon/moon";

export { MOON_GLYPHS, MOON_NAMES };

export interface MoonInfo {
  phaseName: string;
  glyph: string;
  /** Illuminated fraction, 0..100, rounded. */
  illumPct: number;
  waxing: boolean;
  /** Terminator ellipse scaleX for the CSS disc (0 = half-lit edge, 1 = full). */
  terminatorScaleX: number;
}

/** Pure mapping from raw illumination to display info. */
export function describeMoon(illum: {
  fraction: number;
  phase: number;
}): MoonInfo {
  const idx = Math.round(illum.phase * 8) % 8;
  return {
    phaseName: MOON_NAMES[idx],
    glyph: MOON_GLYPHS[idx],
    illumPct: Math.round(illum.fraction * 100),
    waxing: illum.phase < 0.5,
    // |1 - 2f|: 1 at new/full, 0 at the quarters (straight terminator).
    terminatorScaleX: Math.abs(1 - 2 * illum.fraction),
  };
}

/** The card's moon: phase display plus the Moon rows, preformatted. */
export interface SkyMoon extends MoonInfo {
  /** Moonrise "HH:MM", or "—" without a location or event today. */
  rise: string;
  /** Moonset "HH:MM", or "—" without a location or event today. */
  set: string;
  /** Local calendar dates of the next phase events. */
  nextFull: string;
  nextNew?: string;
  /** Earth–Moon distance, e.g. "384,400 km". */
  distance: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** When the next full moon falls, relative to `now`. */
export function formatNextFull(now: Date, nextFull: Date): string {
  const days = (nextFull.getTime() - now.getTime()) / DAY_MS;
  if (days < 1) return "tonight";
  if (days < 2) return "tomorrow";
  return `in ${Math.round(days)} days`;
}

export function formatDistanceKm(km: number): string {
  return `${Math.round(km).toLocaleString("en-GB")} km`;
}

export function formatMoonTime(date: Date | null): string {
  return date ? formatTimeHM(date) : "—";
}

const phaseDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});

function skyMoon(now: Date, lat: number | null, lon: number | null): SkyMoon {
  const m = moonAt(
    now,
    lat !== null && lon !== null ? { latitude: lat, longitude: lon } : null,
  );
  return {
    ...describeMoon({ fraction: m.illumFraction, phase: m.phase }),
    rise: formatMoonTime(m.rise),
    set: formatMoonTime(m.set),
    nextFull: phaseDate.format(m.nextFull),
    nextNew: phaseDate.format(m.nextNew),
    distance: formatDistanceKm(m.distanceKm),
  };
}

export function nextLocalDate(date: Date): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + 1);
  return next;
}

export function selectDisplayedSunrise(
  now: Date,
  todaySunrise: Date,
  todaySunset: Date,
  tomorrowSunrise: () => Date,
): { time: Date; isTomorrow: boolean } {
  if (now.getTime() >= todaySunset.getTime()) {
    return { time: tomorrowSunrise(), isTomorrow: true };
  }
  return { time: todaySunrise, isTomorrow: false };
}

// Day-arc quadratic Bézier control points (matches SPLASH viewBox 0 0 600 56):
// P0 (24,48) → P1 (300,-32) → P2 (576,48).
const P0 = { x: 24, y: 48 };
const P1 = { x: 300, y: -32 };
const P2 = { x: 576, y: 48 };

export function bezierPoint(t: number): { x: number; y: number } {
  const mt = 1 - t;
  return {
    x: Math.round(mt * mt * P0.x + 2 * mt * t * P1.x + t * t * P2.x),
    y: Math.round(mt * mt * P0.y + 2 * mt * t * P1.y + t * t * P2.y),
  };
}

export interface SunArc {
  t: number;
  x: number;
  y: number;
}

/** Sun position along the arc by time-of-day, clamped to [0,1]. */
export function sunArcPosition(now: Date, sunrise: Date, sunset: Date): SunArc {
  const span = sunset.getTime() - sunrise.getTime();
  const raw = span > 0 ? (now.getTime() - sunrise.getTime()) / span : 0;
  const t = Math.min(1, Math.max(0, raw));
  return { t, ...bezierPoint(t) };
}

/** The derived sky telemetry rendered by the Atrium Sky card. */
export interface SkyData {
  /** The instant the telemetry describes. */
  instant: Date;
  moon: SkyMoon;
  sunrise: string;
  sunriseIsTomorrow: boolean;
  sunset: string;
  lightLeft: string;
  arc: SunArc;
  place: string | null;
}

interface SkyLocation {
  latitude?: number | null;
  longitude?: number | null;
  label?: string | null;
}

export function hasCoords(location: SkyLocation | undefined): boolean {
  return (
    (location?.latitude ?? null) !== null &&
    (location?.longitude ?? null) !== null
  );
}

/** Fixed 06:00–20:00 local sun times used when no vault location is set. */
export function fallbackSunTimes(date: Date): { sunrise: Date; sunset: Date } {
  const at = (h: number) => {
    const d = new Date(date);
    d.setHours(h, 0, 0, 0);
    return d;
  };
  return { sunrise: at(6), sunset: at(20) };
}

/** Full sky telemetry for the Atrium Sky card. */
export function deriveSky(
  now: Date,
  location: SkyLocation | undefined,
): SkyData {
  const lat = location?.latitude ?? null;
  const lon = location?.longitude ?? null;
  const hasLoc = lat !== null && lon !== null;
  const getSunTimes = (date: Date) =>
    hasLoc ? SunCalc.getTimes(date, lat, lon) : fallbackSunTimes(date);
  const times = getSunTimes(now);
  const displayedSunrise = selectDisplayedSunrise(
    now,
    times.sunrise,
    times.sunset,
    () => getSunTimes(nextLocalDate(now)).sunrise,
  );
  // At high latitudes a sunrise or sunset may not occur on this day.
  const hasSunrise = Number.isFinite(displayedSunrise.time.getTime());
  const hasSunset = Number.isFinite(times.sunset.getTime());
  const daylightStart = Math.max(now.getTime(), times.sunrise.getTime());
  const remSec = Math.max(
    0,
    Math.floor((times.sunset.getTime() - daylightStart) / 1000),
  );
  return {
    instant: now,
    moon: skyMoon(now, lat, lon),
    sunrise: hasSunrise ? formatTimeHM(displayedSunrise.time) : "—",
    sunriseIsTomorrow: hasSunrise && displayedSunrise.isTomorrow,
    sunset: hasSunset ? formatTimeHM(times.sunset) : "—",
    lightLeft: Number.isFinite(remSec) ? formatDurationHM(remSec) : "—",
    arc: sunArcPosition(now, times.sunrise, times.sunset),
    place: location?.label ?? null,
  };
}
