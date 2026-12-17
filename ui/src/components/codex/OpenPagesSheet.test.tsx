import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(async () => {
  const { installMemoryStorage } = await import("#/test/memoryStorage");
  installMemoryStorage();
});

const { activateMock, openInscribeMock, openSavedQuiresMock } = vi.hoisted(
  () => ({
    activateMock: vi.fn(),
    openInscribeMock: vi.fn(),
    openSavedQuiresMock: vi.fn(),
  }),
);

vi.mock("#/hooks/useFolioHistoryNavigation", () => ({
  useActivateTabWithFolioHistory: () => activateMock,
}));
vi.mock("#/store/ui", () => ({
  useUiStore: (
    sel: (s: {
      openInscribe: () => void;
      openSavedQuires: typeof openSavedQuiresMock;
    }) => unknown,
  ) =>
    sel({
      openInscribe: openInscribeMock,
      openSavedQuires: openSavedQuiresMock,
    }),
}));

import { OpenPagesSheet } from "#/components/codex/OpenPagesSheet";
import { useWorkspaceStore } from "#/store/workspace";

const tab = (id: string, label: string, quireId?: string) => ({
  id,
  type: "page" as const,
  path: `notes/${id}.md`,
  label,
  ...(quireId ? { quireId } : {}),
});

function seed() {
  useWorkspaceStore.setState({
    tabs: [
      tab("a", "Ctesibius", "q1"),
      tab("b", "Hero of Alexandria", "q1"),
      tab("c", "Friday 25 September"),
      tab("d", "Orphan", "gone"),
    ],
    activeTabId: "a",
    quires: {
      q1: { id: "q1", name: "Research", color: "ochre", collapsed: true },
    },
  });
}

describe("OpenPagesSheet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });

  it("groups pages by quire with loose and orphaned tabs under Ungrouped", () => {
    render(<OpenPagesSheet isOpen onOpenChange={() => {}} />);
    const research = screen.getByRole("group", { name: "Research" });
    expect(
      within(research).getByRole("button", { name: "Ctesibius" }),
    ).toBeVisible();
    expect(
      within(research).getByRole("button", { name: "Hero of Alexandria" }),
    ).toBeVisible();
    const loose = screen.getByRole("group", { name: "Ungrouped" });
    expect(
      within(loose).getByRole("button", { name: "Friday 25 September" }),
    ).toBeVisible();
    expect(within(loose).getByRole("button", { name: "Orphan" })).toBeVisible();
  });

  it("moves pages with explicit touch-sized actions, retains focus and restores saved order", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const { unmount } = render(
      <OpenPagesSheet isOpen onOpenChange={onOpenChange} />,
    );
    await user.click(
      screen.getByRole("button", { name: "Move Hero of Alexandria up" }),
    );

    expect(screen.getByRole("group", { name: "Research" })).toHaveTextContent(
      /Hero of Alexandria.*Ctesibius/,
    );
    expect(
      screen.getByRole("button", { name: "Hero of Alexandria" }),
    ).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Moved Hero of Alexandria to position 1 of 4 in Research.",
    );
    expect(
      screen.getByRole("button", { name: "Move Hero of Alexandria up" }),
    ).toBeDisabled();
    expect(useWorkspaceStore.getState().activeTabId).toBe("a");
    expect(onOpenChange).not.toHaveBeenCalled();

    const saved = localStorage.getItem("clepsydra.workspace");
    if (!saved) throw new Error("The reordered workspace was not persisted");
    unmount();
    useWorkspaceStore.setState({ tabs: [], quires: {}, activeTabId: null });
    localStorage.setItem("clepsydra.workspace", saved);
    await act(async () => {
      await useWorkspaceStore.persist.rehydrate();
    });
    render(<OpenPagesSheet isOpen onOpenChange={onOpenChange} />);
    expect(screen.getByRole("group", { name: "Research" })).toHaveTextContent(
      /Hero of Alexandria.*Ctesibius/,
    );
  });

  it("moves across quire boundaries with the same membership rules as a tab drop", async () => {
    useWorkspaceStore.setState({ activeTabId: "d" });
    const user = userEvent.setup();
    render(<OpenPagesSheet isOpen onOpenChange={() => {}} />);
    await user.click(
      screen.getByRole("button", { name: "Move Friday 25 September up" }),
    );

    expect(
      within(screen.getByRole("group", { name: "Research" })).getByRole(
        "button",
        { name: "Friday 25 September" },
      ),
    ).toHaveFocus();
    expect(useWorkspaceStore.getState().quires.q1.collapsed).toBe(true);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Moved Friday 25 September to position 2 of 4 in Research.",
    );

    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await user.click(
      screen.getByRole("button", { name: "Move Friday 25 September down" }),
    );
    expect(
      within(screen.getByRole("group", { name: "Ungrouped" })).getByRole(
        "button",
        { name: "Friday 25 September" },
      ),
    ).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "Move Friday 25 September down" }),
    ).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Moved Friday 25 September to position 4 of 4, ungrouped.",
    );
    expect(useWorkspaceStore.getState().activeTabId).toBe("d");
  });

  it("marks the active page", () => {
    render(<OpenPagesSheet isOpen onOpenChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Ctesibius" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("button", { name: "Orphan" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("activates a page and closes the sheet", async () => {
    const onOpenChange = vi.fn();
    render(<OpenPagesSheet isOpen onOpenChange={onOpenChange} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Hero of Alexandria" }),
    );
    expect(activateMock).toHaveBeenCalledWith("b");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes one page", async () => {
    render(<OpenPagesSheet isOpen onOpenChange={() => {}} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Close Hero of Alexandria" }),
    );
    expect(useWorkspaceStore.getState().tabs.map((t) => t.id)).toEqual([
      "a",
      "c",
      "d",
    ]);
  });

  it("closes all pages only after confirming", async () => {
    render(<OpenPagesSheet isOpen onOpenChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Close all" }));
    expect(useWorkspaceStore.getState().tabs).toHaveLength(4);
    expect(
      screen.getByText("Close every tab and dissolve all quires?"),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Close all tabs" }),
    );
    expect(useWorkspaceStore.getState().tabs).toEqual([]);
  });

  it("discards a pending close-all confirmation when the sheet is dismissed", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <OpenPagesSheet isOpen onOpenChange={onOpenChange} />,
    );
    await user.click(screen.getByRole("button", { name: "Close all" }));
    expect(screen.getByRole("button", { name: "Keep them" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    rerender(<OpenPagesSheet isOpen={false} onOpenChange={onOpenChange} />);
    rerender(<OpenPagesSheet isOpen onOpenChange={onOpenChange} />);
    expect(screen.getByRole("button", { name: "Close all" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Close all tabs" })).toBeNull();
  });

  it("keeps every page when Close all is cancelled", async () => {
    render(<OpenPagesSheet isOpen onOpenChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Close all" }));
    await userEvent.click(screen.getByRole("button", { name: "Keep them" }));
    expect(useWorkspaceStore.getState().tabs).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Close all" })).toBeVisible();
  });

  it("offers New page when nothing is open", async () => {
    useWorkspaceStore.setState({ tabs: [], activeTabId: null, quires: {} });
    const onOpenChange = vi.fn();
    render(<OpenPagesSheet isOpen onOpenChange={onOpenChange} />);
    expect(screen.getByText("No open pages.")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Close all" }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New page" }));
    expect(openInscribeMock).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
  it("keeps Saved quires reachable with no open pages", async () => {
    useWorkspaceStore.setState({ tabs: [], activeTabId: null, quires: {} });
    const onOpenChange = vi.fn();
    render(<OpenPagesSheet isOpen onOpenChange={onOpenChange} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Saved quires…" }),
    );
    expect(openSavedQuiresMock).toHaveBeenCalledWith({ kind: "picker" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("offers mobile save and explicit update actions for a linked quire", async () => {
    useWorkspaceStore.getState().linkSavedQuire("q1", "saved-1", "revision-1");
    const onOpenChange = vi.fn();
    render(<OpenPagesSheet isOpen onOpenChange={onOpenChange} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Save quire Research" }),
    );
    expect(openSavedQuiresMock).toHaveBeenCalledWith({
      kind: "save",
      quireId: "q1",
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Update saved quire Research" }),
    );
    expect(openSavedQuiresMock).toHaveBeenCalledWith({
      kind: "update",
      quireId: "q1",
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
