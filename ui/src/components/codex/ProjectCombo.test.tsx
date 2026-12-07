import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProjectCombo } from "#/components/codex/ProjectCombo";

const options = ["atlas", "clepsydra", "vessel"];

function pendingSlug() {
  let resolve!: (slug: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function renderCombo({
  value = null,
  onAssign = vi.fn(),
  onClear = vi.fn(),
  onCreate,
  choices = options,
}: {
  value?: string | null;
  onAssign?: (slug: string) => void;
  onClear?: () => void;
  onCreate?: (slug: string) => Promise<string>;
  choices?: string[];
} = {}) {
  const control = (nextValue: string | null) => (
    <div>
      <ProjectCombo
        value={nextValue}
        options={choices}
        onAssign={onAssign}
        onClear={onClear}
        onCreate={onCreate}
      />
      <button type="button">Outside</button>
    </div>
  );
  const view = render(control(value));
  return {
    outside: screen.getByRole("button", { name: "Outside" }),
    unmount: view.unmount,
    onAssign,
    onClear,
    rerenderValue: (nextValue: string | null) =>
      view.rerender(control(nextValue)),
  };
}

// Queried afresh each time: Enter on a bare draft remounts the field.
const combobox = () => screen.getByRole("combobox", { name: "Project" });
// Waits out the open popover, which aria-hides the rest of the document.
const hint = () => screen.findByRole("status");

describe("ProjectCombo", () => {
  it("picks the exact spelling when distinct declarations differ only by case", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    const { onAssign } = renderCombo({ choices: ["Atlas", "atlas"], onCreate });
    await user.type(combobox(), "atlas{Enter}");
    expect(onAssign).toHaveBeenCalledExactlyOnceWith("atlas");
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each(["pointer", "keyboard"])(
    "assigns the server's spelling only after an explicit %s creation succeeds",
    async (mode) => {
      const user = userEvent.setup();
      const result = pendingSlug();
      const onCreate = vi.fn(() => result.promise);
      const { onAssign } = renderCombo({ onCreate });
      await user.type(combobox(), "öko/field notes");
      const row = await screen.findByRole("option", {
        name: "Create Project “öko/field notes”",
      });
      if (mode === "pointer") await user.click(row);
      else await user.keyboard("{ArrowDown}{Enter}");
      expect(onCreate).toHaveBeenCalledExactlyOnceWith("öko/field notes");
      expect(onAssign).not.toHaveBeenCalled();
      result.resolve("Öko/field notes");
      await waitFor(() =>
        expect(onAssign).toHaveBeenCalledExactlyOnceWith("Öko/field notes"),
      );
    },
  );

  it.each(["blur", "Tab"])(
    "does not create even a highlighted Create Project option on %s",
    async (exit) => {
      const user = userEvent.setup();
      const onCreate = vi.fn();
      const { outside, onAssign } = renderCombo({ onCreate });
      await user.type(combobox(), "new project");
      await screen.findByRole("option", { name: /Create Project/ });
      await user.keyboard("{ArrowDown}");
      if (exit === "Tab") await user.tab();
      else await user.click(outside);
      expect(onCreate).not.toHaveBeenCalled();
      expect(onAssign).not.toHaveBeenCalled();
      expect(combobox()).toHaveValue("");
    },
  );

  it.each<[string, RegExp]>([
    [" field", /start or end with a space/],
    ["a/ field", /start or end with a space/],
    ["a//field", /empty path segment/],
    ["a/..", /dot segments/],
    ["field?", /only letters/],
  ])("explains why %s cannot declare a project", async (draft, reason) => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    renderCombo({ onCreate });
    await user.type(combobox(), draft);
    expect(await hint()).toHaveTextContent(reason);
    expect(screen.queryByRole("option", { name: /Create Project/ })).toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("keeps the assignment unchanged and exposes the failure for retry", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn()
      .mockRejectedValueOnce({ error: "Disk full" })
      .mockResolvedValue("new project");
    const { onAssign } = renderCombo({ value: "atlas", onCreate });
    await user.clear(combobox());
    await user.type(combobox(), "new project");
    await user.click(await screen.findByRole("option", { name: /Create Project/ }));
    expect(await hint()).toHaveTextContent("Disk full");
    expect(onAssign).not.toHaveBeenCalled();
    expect(combobox()).toHaveValue("new project");
    await user.keyboard("{ArrowDown}");
    await user.click(await screen.findByRole("option", { name: /Create Project/ }));
    expect(onAssign).toHaveBeenCalledExactlyOnceWith("new project");
  });

  it("does not apply a late creation after the receiving folio leaves", async () => {
    const user = userEvent.setup();
    const result = pendingSlug();
    const { onAssign, unmount } = renderCombo({ onCreate: () => result.promise });
    await user.type(combobox(), "other");
    await user.click(await screen.findByRole("option", { name: /Create Project/ }));
    unmount();
    result.resolve("other");
    await result.promise;
    expect(onAssign).not.toHaveBeenCalled();
  });

  it("reads None when no project is set, without a glyph", () => {
    renderCombo();

    expect(combobox()).toHaveAttribute("placeholder", "None");
  });

  it("filters the listed projects by contains, ignoring case", async () => {
    const user = userEvent.setup();
    renderCombo();

    await user.type(combobox(), "TL");

    expect(await screen.findByRole("option", { name: "atlas" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "clepsydra" })).toBeNull();
    expect(screen.queryByRole("option", { name: "vessel" })).toBeNull();
  });

  it("never offers the draft itself as an option", async () => {
    const user = userEvent.setup();
    renderCombo();

    await user.type(combobox(), "ghost");

    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("commits a pointer pick exactly once", async () => {
    const user = userEvent.setup();
    const { outside, onAssign } = renderCombo();

    await user.type(combobox(), "at");
    await user.click(await screen.findByRole("option", { name: "atlas" }));
    await user.click(outside);

    expect(onAssign).toHaveBeenCalledTimes(1);
    expect(onAssign).toHaveBeenCalledWith("atlas");
    expect(combobox()).toHaveValue("atlas");
    expect(await hint()).toHaveTextContent("");
  });

  it("commits an Arrow/Enter pick exactly once", async () => {
    const user = userEvent.setup();
    const { outside, onAssign } = renderCombo();

    await user.type(combobox(), "cl");
    await screen.findByRole("option", { name: "clepsydra" });
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(outside);

    expect(onAssign).toHaveBeenCalledTimes(1);
    expect(onAssign).toHaveBeenCalledWith("clepsydra");
    expect(combobox()).toHaveValue("clepsydra");
  });

  it("commits the listed slug on Enter when the draft equals it, ignoring case and padding", async () => {
    const user = userEvent.setup();
    const { onAssign } = renderCombo();

    await user.type(combobox(), "  ATLAS {Enter}");

    expect(onAssign).toHaveBeenCalledTimes(1);
    expect(onAssign).toHaveBeenCalledWith("atlas");
    expect(combobox()).toHaveValue("atlas");
    expect(combobox()).toHaveFocus();
    expect(await hint()).toHaveTextContent("");
  });

  it.each(["Enter", "Tab"])(
    "commits the sole filtered project on %s without trapping focus",
    async (key) => {
      const user = userEvent.setup();
      const { onAssign, outside } = renderCombo();
      await user.type(combobox(), "tl");
      await user.keyboard(`{${key}}`);
      expect(onAssign).toHaveBeenCalledExactlyOnceWith("atlas");
      expect(combobox()).toHaveValue("atlas");
      if (key === "Tab") expect(outside).toHaveFocus();
      else expect(combobox()).toHaveFocus();
      await user.click(outside);
      expect(onAssign).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps an unknown draft on Enter and explains the refusal", async () => {
    const user = userEvent.setup();
    const { onAssign } = renderCombo();
    await user.type(combobox(), "ghost{Enter}");
    expect(onAssign).not.toHaveBeenCalled();
    expect(combobox()).toHaveValue("ghost");
    expect(combobox()).toHaveFocus();
    expect(await hint()).toHaveTextContent(/^No such project/);
  });

  it.each(["Enter", "Tab"])(
    "does not guess among multiple matches on %s",
    async (key) => {
      const user = userEvent.setup();
      const { onAssign, outside } = renderCombo();
      await user.type(combobox(), "e");
      expect(await screen.findAllByRole("option")).toHaveLength(2);
      await user.keyboard(`{${key}}`);
      expect(onAssign).not.toHaveBeenCalled();
      if (key === "Tab") expect(outside).toHaveFocus();
    },
  );

  it("does not commit an IME confirmation", async () => {
    const user = userEvent.setup();
    const { onAssign } = renderCombo();
    await user.type(combobox(), "tl");
    fireEvent.keyDown(combobox(), { key: "Enter", isComposing: true });
    expect(onAssign).not.toHaveBeenCalled();
  });

  it("leaves an unknown project unassigned when tabbing onward", async () => {
    const user = userEvent.setup();
    const { onAssign, outside } = renderCombo();
    await user.type(combobox(), "ghost");
    await user.tab();
    expect(onAssign).not.toHaveBeenCalled();
    expect(combobox()).toHaveValue("");
    expect(outside).toHaveFocus();
  });

  it("completes a unique project while Shift+Tab moves backward", async () => {
    const user = userEvent.setup();
    const onAssign = vi.fn();
    render(
      <>
        <button type="button">Before</button>
        <ProjectCombo
          value={null}
          options={options}
          onAssign={onAssign}
          onClear={() => {}}
        />
      </>,
    );
    await user.type(combobox(), "tl");
    await user.tab({ shift: true });
    expect(onAssign).toHaveBeenCalledExactlyOnceWith("atlas");
    expect(screen.getByRole("button", { name: "Before" })).toHaveFocus();
  });

  it("reverts an unmatched draft to the current value on blur and clears the hint", async () => {
    const user = userEvent.setup();
    const { outside, onAssign } = renderCombo({ value: "vessel" });

    await user.clear(combobox());
    await user.type(combobox(), "ghost{Enter}");
    expect(await hint()).toHaveTextContent(/^No such project/);

    await user.click(outside);

    expect(combobox()).toHaveValue("vessel");
    expect(await hint()).toHaveTextContent("");
    expect(onAssign).not.toHaveBeenCalled();
  });

  it("reverts an unmatched draft to empty on blur when nothing is assigned", async () => {
    const user = userEvent.setup();
    const { outside, onAssign } = renderCombo();

    await user.type(combobox(), "ghost");
    await user.click(outside);

    expect(combobox()).toHaveValue("");
    expect(onAssign).not.toHaveBeenCalled();
  });

  it("commits a draft that equals a listed slug on blur, once", async () => {
    const user = userEvent.setup();
    const { outside, onAssign, rerenderValue } = renderCombo();

    await user.type(combobox(), "vessel");
    await user.click(outside);
    rerenderValue("vessel");
    await user.click(combobox());
    await user.click(outside);

    expect(onAssign).toHaveBeenCalledTimes(1);
    expect(onAssign).toHaveBeenCalledWith("vessel");
    expect(combobox()).toHaveValue("vessel");
  });

  it("does not re-assign the value already held", async () => {
    const user = userEvent.setup();
    const { outside, onAssign } = renderCombo({ value: "atlas" });

    await user.click(combobox());
    await user.keyboard("{Enter}");
    await user.clear(combobox());
    await user.type(combobox(), "Atlas{Enter}");
    await user.click(outside);

    expect(onAssign).not.toHaveBeenCalled();
    expect(combobox()).toHaveValue("atlas");
    expect(await hint()).toHaveTextContent("");
  });

  it("does not re-fire a pointer pick on the blur that follows it", async () => {
    // The caller may leave `value` unchanged (bulk apply); the pick must still
    // reach onAssign exactly once, not again when focus leaves.
    const user = userEvent.setup();
    const { outside, onAssign } = renderCombo();

    await user.type(combobox(), "ves");
    await user.click(await screen.findByRole("option", { name: "vessel" }));
    await user.click(outside);
    await user.click(combobox());
    await user.click(outside);

    expect(onAssign).toHaveBeenCalledTimes(1);
  });

  it("follows an externally changed value", async () => {
    const user = userEvent.setup();
    const { outside, onAssign, rerenderValue } = renderCombo({
      value: "atlas",
    });

    rerenderValue("clepsydra");
    expect(combobox()).toHaveValue("clepsydra");

    await user.click(combobox());
    await user.click(outside);
    expect(combobox()).toHaveValue("clepsydra");
    expect(onAssign).not.toHaveBeenCalled();
  });

  it("clears through the × button", async () => {
    const user = userEvent.setup();
    const { onClear } = renderCombo({ value: "atlas" });

    await user.click(screen.getByRole("button", { name: "Clear project" }));

    expect(onClear).toHaveBeenCalledTimes(1);
    expect(combobox()).toHaveValue("");
    expect(combobox()).toHaveFocus();
  });

  it("lets keyboard users clear the assigned project through native focus traversal", async () => {
    const user = userEvent.setup();
    const { onClear, onAssign, rerenderValue } = renderCombo({
      value: "atlas",
    });
    await user.click(combobox());
    await user.tab();
    expect(screen.getByRole("button", { name: "Clear project" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onAssign).not.toHaveBeenCalled();
    rerenderValue(null);
    expect(combobox()).toHaveValue("");
    expect(combobox()).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Outside" })).toHaveFocus();
  });

  it("offers no × button while nothing is assigned", () => {
    renderCombo();
    expect(screen.queryByRole("button", { name: "Clear project" })).toBeNull();
  });

  it("labels the × button after a custom aria label", () => {
    render(
      <ProjectCombo
        value="atlas"
        options={options}
        ariaLabel="Draft project"
        onAssign={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Clear Draft project" }),
    ).toBeInTheDocument();
  });
});
