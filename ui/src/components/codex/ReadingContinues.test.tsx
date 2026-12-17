import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ReadingContinues } from "./ReadingContinues";

const ROW = {
  id: "b1",
  path: "books/ctesibius.md",
  title: "Ctesibius and the constant head",
  author: "Hero of Alexandria",
  progress: 40,
  pages: 100,
};

describe("ReadingContinues", () => {
  it("keeps opening a book separate from changing its progress", async () => {
    const onOpen = vi.fn();
    const onAdvance = vi.fn();
    const user = userEvent.setup();
    render(
      <ReadingContinues rows={[ROW]} onOpen={onOpen} onAdvance={onAdvance} />,
    );
    expect(screen.getByText("40/100")).toBeVisible();
    await user.click(screen.getByText(ROW.title));
    expect(onOpen).toHaveBeenCalledWith(ROW);
    expect(onAdvance).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: /advance ctesibius/i }),
    );
    expect(onAdvance).toHaveBeenCalledWith(ROW, 50);
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
