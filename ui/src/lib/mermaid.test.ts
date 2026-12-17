import { afterEach, describe, expect, it } from "vitest";
import { diagramThemeVariables } from "#/lib/mermaid";

const root = () => document.documentElement;

describe("diagramThemeVariables", () => {
  afterEach(() => {
    root().removeAttribute("style");
    root().classList.remove("paper");
  });

  it("reads the workspace role tokens and the sans face", () => {
    root().style.setProperty("--ground", "#ffffff");
    root().style.setProperty("--raise", "#ffffff");
    root().style.setProperty("--sink", "#f3f3f3");
    root().style.setProperty("--mute", "#606060");
    root().style.setProperty("--font-sans", "Satoshi");
    root().classList.add("paper");

    const vars = diagramThemeVariables();

    expect(vars).toMatchObject({
      darkMode: false,
      background: "#ffffff",
      mainBkg: "#f3f3f3",
      clusterBkg: "#ffffff",
      lineColor: "#606060",
      errorTextColor: "#ffffff",
      fontFamily: "Satoshi",
    });
  });

  it("falls back to the dark palette without a stylesheet", () => {
    const vars = diagramThemeVariables();
    expect(vars).toMatchObject({
      darkMode: true,
      background: "#101010",
      primaryBorderColor: "#f3f3f3",
    });
    expect(String(vars.fontFamily)).toMatch(/Satoshi/);
  });
});
