import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedEntry } from "#/api/feeds";
import { FeedEntryActions, FeedEntryActionsProvider } from "./FeedEntryActions";

const request = vi.hoisted(() => {
  const NativeRequest = globalThis.Request;
  class BrowserRequest extends NativeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(
        typeof input === "string" ? new URL(input, "https://ui.test") : input,
        init,
      );
    }
  }
  const fetch = vi.fn<(request: Request) => Promise<Response>>();
  vi.stubGlobal("Request", BrowserRequest);
  vi.stubGlobal("fetch", fetch);
  return fetch;
});

const entry: FeedEntry = {
  id: 71,
  feed_id: 9,
  guid: "dispatch-71",
  title: "Letters [June]",
  url: "https://source.example/post/71",
  fetched_at: "2026-06-18T12:01:00Z",
  read: false,
  bookmarked: false,
  tags: ["mail"],
};

function renderActions(item = entry, onExclude?: () => void) {
  const user = userEvent.setup();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onPreview = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <FeedEntryActionsProvider>
        <FeedEntryActions
          compact
          entry={item}
          onPreview={onPreview}
          onExclude={onExclude}
        />
      </FeedEntryActionsProvider>
    </QueryClientProvider>,
  );
  const more = screen.getByRole("button", {
    name: `More actions for ${item.title}`,
  });
  const choose = async (name: string) => {
    await user.click(more);
    await user.click(await screen.findByRole("menuitem", { name }));
  };
  return { user, more, choose, onPreview };
}

beforeEach(() => {
  request.mockReset().mockImplementation(async (req) => {
    if (req.method === "GET") return Response.json({ enabled: false });
    if (req.method === "POST") {
      return Response.json({ path: "journals/2026-06-19.md" });
    }
    return Response.json(entry);
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("Feed entry actions", () => {
  it("saves without opening the entry and previews from the keyboard", async () => {
    const { user, more, onPreview } = renderActions();
    const save = screen.getByRole("button", { name: `Save ${entry.title}` });
    expect(save).toHaveAttribute("aria-pressed", "false");
    await user.click(save);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const [patch] = request.mock.calls[0];
    expect(patch.method).toBe("PATCH");
    expect(new URL(patch.url).pathname).toBe("/api/vault/feeds/entries/71");
    expect(await patch.json()).toEqual({ bookmarked: true });
    expect(onPreview).not.toHaveBeenCalled();

    more.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Preview" })).toHaveFocus(),
    );
    await user.keyboard("{Enter}");
    expect(onPreview).toHaveBeenCalledOnce();
  });

  it("lets the reader edit a Markdown draft before capturing in today's journal", async () => {
    const { user, choose } = renderActions();
    await choose("Capture in journal");
    const draft = await screen.findByRole("textbox", { name: "Journal entry" });
    expect(draft).toHaveValue(
      String.raw`- [Letters \[June\]](https://source.example/post/71)`,
    );
    expect(request.mock.calls.some(([req]) => req.method === "POST")).toBe(
      false,
    );
    await user.clear(draft);
    await user.type(draft, "  - Worth following up  ");
    await user.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    const [[capture]] = request.mock.calls.filter(
      ([req]) => req.method === "POST",
    );
    expect(new URL(capture.url).pathname).toBe(
      "/api/vault/journal/today/capture",
    );
    expect(await capture.json()).toEqual({ content: "- Worth following up" });
  });

  it("copies the Markdown link and only offers title exclusions where supported", async () => {
    const exclude = vi.fn();
    const { choose } = renderActions(entry, exclude);
    await choose("Copy Markdown link");
    expect(await navigator.clipboard.readText()).toBe(
      String.raw`[Letters \[June\]](https://source.example/post/71)`,
    );
    await choose("Hide similar titles…");
    expect(exclude).toHaveBeenCalledOnce();
    expect(request.mock.calls.every(([req]) => req.method === "GET")).toBe(
      true,
    );
  });

  it("offers only local actions for unsafe URLs, including marking read entries unread", async () => {
    const { user, more } = renderActions({
      ...entry,
      read: true,
      url: "javascript:alert(1)",
    });
    await user.click(more);
    await screen.findByRole("menuitem", { name: "Preview" });
    expect(
      screen.queryByRole("menuitem", {
        name: /capture|copy|archive|hide similar/i,
      }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Mark unread" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(await request.mock.calls[0][0].json()).toEqual({ read: false });
  });

  it("retains the tag draft when the write fails and normalizes tags on retry", async () => {
    request.mockImplementationOnce(async () =>
      Response.json({ enabled: false }),
    );
    request.mockImplementationOnce(async () =>
      Response.json({ error: "Offline" }, { status: 503 }),
    );
    const { user, choose } = renderActions();
    await choose("Tags");
    const field = await screen.findByRole("textbox", {
      name: `Tags for ${entry.title}`,
    });
    await user.type(field, ", #later, mail");
    const save = screen.getByRole("button", { name: "Save tags" });
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    expect(field).toHaveValue("mail, #later, mail");
    await user.click(save);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    const [, [retry]] = request.mock.calls.filter(
      ([req]) => req.method === "PATCH",
    );
    expect(await retry.json()).toEqual({ tags: ["mail", "later"] });
  });

  it("archives the source URL through the server when archiving is enabled", async () => {
    request.mockImplementationOnce(async () =>
      Response.json({ enabled: true }),
    );
    request.mockImplementationOnce(async () =>
      Response.json({ status: "created" }, { status: 201 }),
    );
    const { choose } = renderActions();
    await choose("Archive");
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const [[status], [archive]] = request.mock.calls;
    expect(new URL(status.url).pathname).toBe("/api/vault/archive/status");
    expect(archive.method).toBe("POST");
    expect(new URL(archive.url).pathname).toBe("/api/vault/archive/url");
    expect(await archive.json()).toEqual({ url: entry.url });
  });

  it("keeps other actions available when archiving is disabled", async () => {
    const { user, more } = renderActions();
    await user.click(more);
    expect(
      await screen.findByRole("menuitem", { name: "Copy Markdown link" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("menuitem", { name: "Archive" }),
    ).not.toBeInTheDocument();
  });
});
