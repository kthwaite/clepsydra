// Light mode uses the persisted .paper selector. Density is independent.

export type ThemeMode = "light" | "dark" | "system";

export type Density = "compact" | "default" | "spacious";

export const DENSITIES: Density[] = ["compact", "default", "spacious"];

export const THEME_STORAGE_KEY = "clepsydra.theme";
export const ACCENT_STORAGE_KEY = "clepsydra.accent";
export const DENSITY_STORAGE_KEY = "clepsydra.density";

const DEFAULT_THEME: ThemeMode = "light";
const DEFAULT_DENSITY: Density = "default";

export function getSystemTheme(): Exclude<ThemeMode, "system"> {
  if (typeof window === "undefined") return "light";
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function resolveTheme(mode: ThemeMode): Exclude<ThemeMode, "system"> {
  return mode === "system" ? getSystemTheme() : mode;
}

function read<T extends string>(
  key: string,
  valid: readonly T[],
  fallback: T,
): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw && (valid as readonly string[]).includes(raw)) return raw as T;
  } catch {
    // ignore
  }
  return fallback;
}

export function readStoredTheme(): ThemeMode {
  return read(THEME_STORAGE_KEY, ["light", "dark", "system"], DEFAULT_THEME);
}

export function readStoredDensity(): Density {
  return read(DENSITY_STORAGE_KEY, DENSITIES, DEFAULT_DENSITY);
}

function store(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

export const storeTheme = (mode: ThemeMode) => store(THEME_STORAGE_KEY, mode);
export const storeDensity = (d: Density) => store(DENSITY_STORAGE_KEY, d);

/** Browser-chrome colour per resolved theme — the `ground` token. Keep in
 *  sync with public/theme-bootstrap.js (a test enforces it). */
export const THEME_COLOR = { light: "#ffffff", dark: "#101010" } as const;

export function applyThemeClass(resolved: Exclude<ThemeMode, "system">) {
  const root = document.documentElement;
  root.classList.toggle("paper", resolved === "light");
  root.style.colorScheme = resolved;
  let meta = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
  }
  meta.content = THEME_COLOR[resolved];
}

/** Remove accent overrides from older installs. */
export function clearLegacyAccent() {
  if (typeof document !== "undefined") {
    document.documentElement.removeAttribute("data-accent");
  }
  try {
    window.localStorage.removeItem(ACCENT_STORAGE_KEY);
  } catch {
    // storage unavailable (private mode, tests) — nothing to clear
  }
}

/** Vessel's diegetic-chrome switch is gone (spec §4); drop any stored
 *  "off" so no stale attribute outlives the upgrade. */
export function clearLegacyDiegetic() {
  if (typeof document !== "undefined") {
    document.documentElement.removeAttribute("data-diegetic");
  }
  try {
    window.localStorage.removeItem("clepsydra.diegetic");
  } catch {
    // storage unavailable (private mode, tests) — nothing to clear
  }
}

export function applyDensity(density: Density) {
  const root = document.documentElement;
  if (density === DEFAULT_DENSITY) root.removeAttribute("data-density");
  else root.setAttribute("data-density", density);
}
