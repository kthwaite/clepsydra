import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "./ui";

describe("book import overlay state", () => {
  beforeEach(() => {
    useUiStore.setState({ isBookImportOpen: false });
  });

  it("opens and closes book import", () => {
    useUiStore.getState().openBookImport();
    expect(useUiStore.getState().isBookImportOpen).toBe(true);

    useUiStore.getState().closeBookImport();
    expect(useUiStore.getState().isBookImportOpen).toBe(false);
  });
});

describe("dictionary dialog state", () => {
  beforeEach(() => {
    useUiStore.setState({ dictionaryDialog: null });
  });

  it("opens with empty or targeted request and closes back to null", () => {
    useUiStore.getState().openDictionary();
    expect(useUiStore.getState().dictionaryDialog).toEqual({});

    useUiStore.getState().openDictionary({ word: "halcyon" });
    expect(useUiStore.getState().dictionaryDialog).toEqual({ word: "halcyon" });

    useUiStore.getState().closeDictionary();
    expect(useUiStore.getState().dictionaryDialog).toBeNull();
  });
});
