import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchClient } from "#/api/client";
import { DictLink } from "#/components/dictionary/DictLink";
import { useUiStore } from "#/store/ui";

const originalOpenDictionary = useUiStore.getState().openDictionary;
const openDictionarySpy = vi.fn();

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const halcyonLookup = {
  entry: {
    id: 1,
    headword: "Halcyon",
    normalized: "halcyon",
    sort_key: "halcyon",
    pronunciation: "Hal*cy*on",
    part_of_speech: "a.",
    lead_definition: "Calm; peaceful; undisturbed.",
    homographs: [],
    raw_text: "Calm; peaceful; undisturbed.",
  },
  matched_via: "exact" as const,
  related: [],
};

beforeEach(() => {
  openDictionarySpy.mockReset();
  useUiStore.setState({
    dictionaryDialog: null,
    openDictionary: (request) => {
      openDictionarySpy(request);
      originalOpenDictionary(request);
    },
  });
});

afterEach(() => {
  cleanup();
  useUiStore.setState({
    dictionaryDialog: null,
    openDictionary: originalOpenDictionary,
  });
  vi.restoreAllMocks();
});

describe("DictLink", () => {
  it("lazily fetches and reveals the floating peek card on hover with headword, POS, definition, and Open in Dictionary action", async () => {
    const user = userEvent.setup();
    const get = vi.spyOn(fetchClient, "GET").mockResolvedValue({
      data: halcyonLookup,
      response: new Response(null, { status: 200 }),
    });

    render(
      <DictLink word="halcyon" url="dict:halcyon">
        halcyon
      </DictLink>,
      { wrapper: createWrapper() },
    );

    const link = screen.getByRole("link", { name: "halcyon" });
    expect(link).toHaveAttribute("href", "dict:halcyon");
    expect(link).toHaveAttribute("data-link-resource", "dictionary");
    expect(get).not.toHaveBeenCalled();

    await user.hover(link);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeVisible();
    expect(get).toHaveBeenCalledWith(
      "/api/dictionary/entries/{word}",
      expect.objectContaining({ params: { path: { word: "halcyon" } } }),
    );

    const headword = await screen.findByText("Halcyon");
    expect(headword).toHaveClass("font-serif");
    expect(screen.getByText("a.")).toBeVisible();
    expect(screen.getByText("Calm; peaceful; undisturbed.")).toBeVisible();

    const openBtn = screen.getByRole("button", { name: "Open in Dictionary" });
    await user.click(openBtn);

    expect(openDictionarySpy).toHaveBeenCalledWith({ word: "halcyon" });
    expect(useUiStore.getState().dictionaryDialog).toEqual({
      word: "halcyon",
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("opens DictionaryModal on plain click in read-only mode without fetching peek", async () => {
    const user = userEvent.setup();
    const get = vi.spyOn(fetchClient, "GET");

    render(
      <DictLink word="halcyon" url="dict:halcyon">
        halcyon
      </DictLink>,
      { wrapper: createWrapper() },
    );

    await user.click(screen.getByRole("link", { name: "halcyon" }));

    expect(openDictionarySpy).toHaveBeenCalledWith({ word: "halcyon" });
    expect(useUiStore.getState().dictionaryDialog).toEqual({
      word: "halcyon",
    });
    expect(get).not.toHaveBeenCalled();
  });

  it("preserves caret placement on plain click in editable mode while opening on modifier click and providing Open, Edit, and Copy in the hover card", async () => {
    const user = userEvent.setup();
    const onEditSource = vi.fn();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    vi.spyOn(fetchClient, "GET").mockResolvedValue({
      data: halcyonLookup,
      response: new Response(null, { status: 200 }),
    });

    render(
      <DictLink
        word="halcyon"
        url="dict:halcyon"
        editable
        onEditSource={onEditSource}
      >
        halcyon
      </DictLink>,
      { wrapper: createWrapper() },
    );

    const link = screen.getByRole("link", { name: "halcyon" });
    await user.click(link);
    expect(openDictionarySpy).not.toHaveBeenCalled();
    expect(onEditSource).not.toHaveBeenCalled();
    expect(useUiStore.getState().dictionaryDialog).toBeNull();

    fireEvent.click(link, { metaKey: true });
    expect(openDictionarySpy).toHaveBeenCalledWith({ word: "halcyon" });

    openDictionarySpy.mockClear();
    useUiStore.setState({ dictionaryDialog: null });

    await user.unhover(link);
    await user.hover(link);
    await screen.findByRole("dialog");

    expect(
      screen.getByRole("button", { name: "Open in Dictionary" }),
    ).toBeVisible();
    const editBtn = screen.getByRole("button", { name: "Edit" });
    const copyBtn = screen.getByRole("button", { name: "Copy" });
    expect(editBtn).toBeVisible();
    expect(copyBtn).toBeVisible();

    await user.click(copyBtn);
    expect(copy).toHaveBeenCalledWith("dict:halcyon");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeVisible();

    await user.click(editBtn);
    expect(onEditSource).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("shows uninstalled fallback with Install dictionary action when backend returns 503", async () => {
    const user = userEvent.setup();
    vi.spyOn(fetchClient, "GET").mockResolvedValue({
      error: {
        status: 503,
        error: "dictionary is not installed",
        detail: { code: "not_installed" },
      },
      response: new Response(null, { status: 503 }),
    });

    render(
      <DictLink word="halcyon" url="dict:halcyon">
        halcyon
      </DictLink>,
      { wrapper: createWrapper() },
    );

    await user.hover(screen.getByRole("link", { name: "halcyon" }));

    expect(
      await screen.findByText("Webster's 1913 is not installed"),
    ).toBeVisible();
    const installBtn = screen.getByRole("button", {
      name: "Install dictionary",
    });
    await user.click(installBtn);

    expect(openDictionarySpy).toHaveBeenCalledWith({ word: "halcyon" });
  });

  it("shows not-found message and first suggestion on 404, and supports Tab focus + Escape dismiss", async () => {
    const user = userEvent.setup();
    vi.spyOn(fetchClient, "GET").mockResolvedValue({
      error: {
        status: 404,
        error: "dictionary entry not found: halcyno",
        detail: {
          code: "entry_not_found",
          word: "halcyno",
          suggestions: ["halcyon", "halcyons"],
        },
      },
      response: new Response(null, { status: 404 }),
    });

    render(
      <DictLink word="halcyno" url="dict:halcyno">
        halcyno
      </DictLink>,
      { wrapper: createWrapper() },
    );

    const link = screen.getByRole("link", { name: "halcyno" });
    await user.tab();
    expect(link).toHaveFocus();

    expect(await screen.findByText("No entry for “halcyno”")).toBeVisible();
    const suggestionBtn = await screen.findByRole("button", {
      name: "halcyon",
    });
    expect(suggestionBtn).toBeVisible();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(link).toHaveFocus();

    await user.hover(link);
    await user.click(await screen.findByRole("button", { name: "halcyon" }));
    expect(openDictionarySpy).toHaveBeenCalledWith({ word: "halcyon" });
  });

  it("does not return focus to the link when tabbing into the peek card to open DictionaryModal or across subsequent hover cycles", async () => {
    const user = userEvent.setup();
    vi.spyOn(fetchClient, "GET").mockResolvedValue({
      data: halcyonLookup,
      response: new Response(null, { status: 200 }),
    });

    render(
      <DictLink word="halcyon" url="dict:halcyon">
        halcyon
      </DictLink>,
      { wrapper: createWrapper() },
    );

    const link = screen.getByRole("link", { name: "halcyon" });
    await user.tab();
    expect(link).toHaveFocus();
    await screen.findByRole("dialog");

    const openBtn = await screen.findByRole("button", {
      name: "Open in Dictionary",
    });
    await user.tab();
    expect(openBtn).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(openDictionarySpy).toHaveBeenCalledWith({ word: "halcyon" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await Promise.resolve();
    expect(link).not.toHaveFocus();

    await user.hover(link);
    await screen.findByRole("dialog");
    await user.unhover(link);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await Promise.resolve();
    expect(link).not.toHaveFocus();
  });
});
