import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AiConversationControls } from "#/components/codex/AiConversationControls";

describe("AiConversationControls", () => {
  it("indicates which conversation mode is active", () => {
    render(
      <AiConversationControls
        mode="read"
        onModeChange={() => {}}
        onAddTurn={() => {}}
      />,
    );
    const group = screen.getByRole("group", { name: "Conversation mode" });
    const read = within(group).getByRole("button", { name: "Read" });
    expect(read).toHaveAttribute("aria-pressed", "true");
    expect(group.closest("div")).not.toHaveClass("ai-conversation-controls");
  });

  it("offers Add turn as a ui button in Edit", async () => {
    const onAddTurn = vi.fn();
    render(
      <AiConversationControls
        mode="edit"
        onModeChange={() => {}}
        onAddTurn={onAddTurn}
      />,
    );
    const add = screen.getByRole("button", { name: "Add turn" });
    expect(add).toHaveClass("max-md:h-11");
    await userEvent.setup().click(add);
    expect(onAddTurn).toHaveBeenCalledOnce();
  });
});
