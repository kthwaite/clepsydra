import { describe, expect, it } from "vitest";
import { THEME_COLOR } from "#/lib/theme";
import { contrast, customProps, prop, rule } from "./css-contract";

const theme = customProps(rule("@theme"));
const roles = [
  "ground",
  "raise",
  "sink",
  "ink",
  "ink-2",
  "mute",
  "faint",
  "accent",
  "hot",
  "warn",
  "keyline",
  "rule",
  "grid",
  "hover",
  "accent-tint",
];

describe.each([
  ["light", ".paper"],
  ["dark", ":root"],
] as const)("%s workspace", (mode, selector) => {
  const palette = customProps(rule(selector));
  it("matches the browser chrome and exposes neutral colours to utilities", () => {
    expect(palette["--ground"]).toBe(THEME_COLOR[mode]);
    for (const role of roles) {
      expect(palette[`--${role}`], role).toMatch(/^#([0-9a-f]{2})\1\1$/);
      expect(theme[`--color-${role}`]).toBe(`var(--${role})`);
    }
  });

  it("keeps instructional, code and status text legible across all surfaces", () => {
    for (const surface of ["--ground", "--raise", "--sink"]) {
      for (const role of [
        "--ink",
        "--ink-2",
        "--mute",
        "--faint",
        "--accent",
        "--warn",
        "--hot",
        "--code-string",
        "--code-literal",
      ]) {
        expect(
          contrast(palette[role], palette[surface]),
          role,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("separates structural rules, rows and the timeline grid", () => {
    const ratio = (role: string) =>
      contrast(palette[role], palette["--ground"]);
    expect(ratio("--keyline")).toBeGreaterThan(ratio("--rule"));
    expect(ratio("--rule")).toBeGreaterThan(ratio("--grid"));
    expect(ratio("--ink")).toBeGreaterThanOrEqual(7);
  });
});

it("inverts both foreground and background on selection", () => {
  const selection = rule("::selection");
  expect(prop(selection, "background")).toBe("var(--ink)");
  expect(prop(selection, "color")).toBe("var(--ground)");
});
