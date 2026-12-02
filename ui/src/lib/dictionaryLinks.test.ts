import { describe, expect, it } from "vitest";
import {
  expandDictPrefixedLink,
  formatDictUrl,
  isDictUrl,
  parseDictUrl,
} from "./dictionaryLinks";

describe("dictionaryLinks", () => {
  it("recognizes dict: URLs case-insensitively and rejects dict://", () => {
    expect(isDictUrl("dict:petrichor")).toBe(true);
    expect(isDictUrl("DICT:lapis%20lazuli")).toBe(true);
    expect(isDictUrl("dict://petrichor")).toBe(false);
    expect(isDictUrl("https://example.com")).toBe(false);
    expect(isDictUrl("dict:")).toBe(false);
  });

  it("parses percent-encoded and underscore-separated words", () => {
    expect(parseDictUrl("dict:petrichor")).toBe("petrichor");
    expect(parseDictUrl("dict:lapis%20lazuli")).toBe("lapis lazuli");
    expect(parseDictUrl("dict:will_o'_the_wisp")).toBe("will o' the wisp");
    expect(parseDictUrl("dict:  halcyon  ")).toBe("halcyon");
    expect(parseDictUrl("dict:%E0%A4%A")).toBeNull();
    expect(parseDictUrl("dict:   ")).toBeNull();
  });

  it("formats portable dict: URLs with spaces and parens encoded", () => {
    expect(formatDictUrl("petrichor")).toBe("dict:petrichor");
    expect(formatDictUrl("lapis lazuli")).toBe("dict:lapis%20lazuli");
    expect(formatDictUrl("a (b)")).toBe("dict:a%20%28b%29");
  });

  it("expands typed dict: prefixed links", () => {
    expect(expandDictPrefixedLink("dict", "petrichor")).toEqual({
      url: "dict:petrichor",
      label: "petrichor",
    });
    expect(expandDictPrefixedLink("Dict", "lapis_lazuli")).toEqual({
      url: "dict:lapis%20lazuli",
      label: "lapis lazuli",
    });
    expect(expandDictPrefixedLink("wiki", "Hypertext")).toBeNull();
  });
});
