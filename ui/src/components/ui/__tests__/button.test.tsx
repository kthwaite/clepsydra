import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button } from "#/components/ui/button";

describe("Button", () => {
  it("renders children", () => {
    render(<Button>Click me</Button>);
    expect(screen.getByRole("button", { name: "Click me" })).toBeDefined();
  });

  it.each(["primary", "secondary", "ghost", "danger"] as const)(
    "keeps %s keyboard activatable with its accessible name",
    async (variant) => {
      const user = userEvent.setup();
      const onPress = vi.fn();
      render(
        <Button variant={variant} onPress={onPress}>
          Delete draft
        </Button>,
      );
      await user.tab();
      expect(
        screen.getByRole("button", { name: "Delete draft" }),
      ).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(onPress).toHaveBeenCalledOnce();
    },
  );

  it("keeps focus while pending and prevents duplicate confirmation", async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const confirm = (pending: boolean) => (
      <Button variant="danger" isPending={pending} onPress={onPress}>
        {({ isPending }) => (isPending ? "Deleting draft" : "Delete draft")}
      </Button>
    );
    const { rerender } = render(confirm(false));
    await user.tab();
    rerender(confirm(true));
    expect(
      screen.getByRole("button", { name: "Deleting draft" }),
    ).toHaveFocus();
    await user.keyboard("{Enter} ");
    expect(onPress).not.toHaveBeenCalled();
    rerender(confirm(false));
    await user.keyboard("{Enter}");
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("fires onPress", async () => {
    const user = userEvent.setup();
    const handler = vi.fn();
    render(<Button onPress={handler}>Press</Button>);
    await user.click(screen.getByRole("button"));
    expect(handler).toHaveBeenCalledOnce();
  });

  it("does not fire onPress when disabled", async () => {
    const user = userEvent.setup();
    const handler = vi.fn();
    render(
      <Button onPress={handler} isDisabled>
        Nope
      </Button>,
    );
    await user.click(screen.getByRole("button"));
    expect(handler).not.toHaveBeenCalled();
  });

  it("merges custom className", () => {
    render(<Button className="my-extra">Custom</Button>);
    const btn = screen.getByRole("button");
    expect(btn.className).toContain("my-extra");
  });

  it("supports type=submit", () => {
    render(<Button type="submit">Submit</Button>);
    expect(screen.getByRole("button").getAttribute("type")).toBe("submit");
  });
});
