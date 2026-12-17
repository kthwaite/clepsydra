import { describe, expect, it } from "vitest";
import { FOCUS_RING, FOCUS_RING_NATIVE } from "#/lib/focusRing";

describe("keyboard focus", () => {
  it("gives React Aria and native controls the same visible outline", () => {
    expect(
      FOCUS_RING.replaceAll("data-[focus-visible]:", "focus-visible:"),
    ).toBe(FOCUS_RING_NATIVE);
    expect(FOCUS_RING_NATIVE).toContain("focus-visible:outline-2");
    expect(FOCUS_RING_NATIVE).toContain("focus-visible:outline-offset-2");
  });
});
