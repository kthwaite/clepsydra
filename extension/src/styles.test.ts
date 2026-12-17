import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
	readFileSync(new URL(path, import.meta.url), "utf8");

const PAGES = ["./popup/popup.html", "./options/options.html"];
const SHARED_COLORS = [
	"ground",
	"raise",
	"sink",
	"ink",
	"ink-2",
	"mute",
	"faint",
	"rule",
	"keyline",
	"hover",
	"accent",
	"accent-tint",
	"warn",
	"hot",
];

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const extension = stripComments(read("./public/styles/clepsydra.css"));
const app = stripComments(read("../../ui/src/main.css"));

function tokens(css: string, selector: RegExp) {
	const match = selector.exec(css);
	if (!match) throw new Error(`no block for ${selector}`);
	const start = match.index + match[0].length;
	const body = css.slice(start, css.indexOf("}", start));
	const out = new Map<string, string>();
	for (const m of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
		out.set(m[1], m[2].replace(/\s+/g, " ").trim());
	}
	return out;
}

const root = /(?:^|\n):root\s*\{/;
const light = /@media\s*\(prefers-color-scheme:\s*light\)\s*\{\s*:root\s*\{/;

describe("extension stylesheet contract", () => {
	it.each(PAGES)("loads the shared local stylesheet in %s", (page) => {
		expect(read(page)).toContain(
			'<link rel="stylesheet" href="/styles/clepsydra.css">',
		);
	});

	it.each([
		["dark", root, root],
		["light", light, /(?:^|\n)\.paper\s*\{/],
	] as const)("matches the app in %s mode", (_, extSelector, appSelector) => {
		const actual = tokens(extension, extSelector);
		const expected = tokens(app, appSelector);
		for (const name of SHARED_COLORS) {
			expect(expected.get(name), `app --${name}`).toBeTruthy();
			expect(actual.get(name), `extension --${name}`).toBe(expected.get(name));
		}
	});

	it("uses the app's type stack and square corners", () => {
		const theme = tokens(app, /@theme\s*\{/);
		const actual = tokens(extension, root);
		for (const name of ["font-sans", "radius"]) {
			expect(theme.get(name), `app --${name}`).toBeTruthy();
			expect(actual.get(name), `extension --${name}`).toBe(theme.get(name));
		}
	});

	// The build supplies the actual files; verify-bundle checks the packaged fonts.
	it("loads upright and italic variable Satoshi from the extension itself", () => {
		const faces = [...extension.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(
			(m) => m[1],
		);
		expect(faces).toHaveLength(2);
		for (const [style, suffix] of [
			["normal", ""],
			["italic", "Italic"],
		]) {
			const face = faces.find((f) => f.includes(`font-style: ${style};`));
			expect(face).toContain('font-family: "Satoshi";');
			expect(face).toContain("font-weight: 300 900;");
			expect(face).toContain(`url("/fonts/Satoshi-Variable${suffix}.woff2")`);
			expect(face).not.toMatch(/https?:/);
		}
	});
});
