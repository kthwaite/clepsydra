import { expect, it } from "vitest";
import { customProps, prop, rule, topLevelRules } from "./css-contract";

it("uses local variable Satoshi in the workspace, prose and source editors", () => {
  const faces = topLevelRules().filter((r) => r.selector === "@font-face");
  expect(faces.map(({ body }) => prop(body, "font-style")).sort()).toEqual([
    "italic",
    "normal",
  ]);
  for (const { body } of faces) {
    expect(prop(body, "font-family")).toBe('"Satoshi"');
    expect(prop(body, "font-weight")).toBe("300 900");
    expect(prop(body, "src")).toMatch(/^url\("\/fonts\/.*\.woff2"\)/);
  }
  expect(customProps(rule("@theme"))["--font-sans"]).toMatch(/^"satoshi"/);
  for (const selector of [
    "body",
    ".cl-root",
    ".feed-entry-content",
    ":where(pre, code, kbd, samp, [data-code-editor])",
  ]) {
    expect(prop(rule(selector), "font-family")).toBe("var(--font-sans)");
  }
});
