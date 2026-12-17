import { describe, expect, it } from "vitest";
import {
  COL_ORDER,
  DEFAULT_PRIORITY,
  DEFAULT_STATUS,
  isDone,
  isInProgress,
} from "../board-constants";

describe("Task Field vocabulary", () => {
  it("defaults match the server's board vocabulary", () => {
    expect(DEFAULT_STATUS).toBe("INTAKE");
    expect(DEFAULT_PRIORITY).toBe("P2");
  });

  it("isDone is true only for SEALED", () => {
    expect(COL_ORDER.filter(isDone)).toEqual(["SEALED"]);
    expect(isDone("sealed")).toBe(false);
  });

  it("isInProgress is true only for FIELD", () => {
    expect(COL_ORDER.filter(isInProgress)).toEqual(["FIELD"]);
  });
});
