import { describe, expect, it } from "vitest";
import { prop, rule } from "./css-contract";

describe("Feed reading surface", () => {
  it("sets long-form prose in the secondary ink", () => {
    const body = rule(".feed-entry-content");
    expect(prop(body, "font-size")).toBe("17px");
    expect(prop(body, "line-height")).toBe("1.7");
    expect(prop(body, "color")).toBe("var(--ink-2)");
  });

  it("distinguishes links and code from the surrounding prose", () => {
    expect(
      prop(rule(".feed-entry-content a"), "text-decoration-color"),
    ).toBeUndefined();
    expect(
      prop(
        rule(".feed-entry-content a:is(:hover, :focus-visible)"),
        "background",
      ),
    ).toBe("var(--accent-tint)");
    expect(prop(rule(".feed-entry-content code"), "background")).toBe(
      "var(--sink)",
    );
  });
});
