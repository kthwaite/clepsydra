import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = path.resolve(import.meta.dirname, "..");

const FORBIDDEN: Array<[string, RegExp]> = [
  ["uppercase", /\buppercase\b/],
  // Display type and compact labels use tight, not spaced-out, tracking.
  ["tracking", /\btracking-(?!\[-)/],
  ["cl-mono", /\bcl-mono\b/],
  ["cl-serif", /\bcl-serif\b/],
  ["font-mono", /\bfont-mono\b/],
  ["border-border", /\bborder-border\b/],
  ["9–11px type", /\btext-\[(9|10|11)px\]/],
  ["paper-2", /\bpaper-2\b/],
  ["ink-mute", /\bink-mute\b/],
  ["muted-foreground", /\bmuted-foreground\b/],
  ["cl-btn", /\bcl-btn\b/],
  ["cl-marg", /\bcl-marg\b/],
  [
    "retired colour variable",
    /var\(--(ink-3|ink-4|ink-mute|ink-faint|bg|paper|cool|bar-|highlight|accent-deep|rule-soft)/,
  ],
  ["cool", /\b(bg|text|border|fill|stroke)-cool\b/],
  [
    "legacy colour",
    /\b(bg|text|border|decoration|fill|stroke|ring|outline|shadow|from|to|via|divide|placeholder|caret)-(paper(-2|-edge)?|ink-mute|ink-faint|highlight|accent-deep|rule-soft|background|foreground|card|popover|primary|secondary|muted|destructive|input)\b/,
  ],
  ["font alias", /\bfont-(heading|body|slab|serif-sc)\b/],
];

const SKIP = /(\.test\.|__tests__|routeTree\.gen\.ts$|schema\.d\.ts$)/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx?|mdx)$/.test(entry.name) && !SKIP.test(full)) {
      out.push(path.relative(src, full));
    }
  }
  return out;
}

const files = walk(src).sort();

function offences(file: string): string[] {
  const text = readFileSync(path.join(src, file), "utf8");
  const found = FORBIDDEN.filter(([, re]) => re.test(text)).map(
    ([name]) => name,
  );
  if (
    !file.endsWith(".mdx") &&
    !file.includes(".stories.") &&
    /\bfont-serif\b/.test(text)
  ) {
    found.push("font-serif");
  }
  return found;
}

describe("the UI source uses current typography and colour roles", () => {
  it("scans the whole tree", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain("components/ui/button.tsx");
    expect(files).toContain("docs/content/lsp.mdx");
  });

  for (const file of files) {
    it(`${file} is clean`, () => {
      expect(offences(file)).toEqual([]);
    });
  }
});
