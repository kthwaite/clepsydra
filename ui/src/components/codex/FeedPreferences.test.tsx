import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Feed } from "#/api/feeds";
import { ExcludedTitle, FeedPreferences } from "./FeedPreferences";

const mutation = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  error: null as Error | null,
}));
vi.mock("#/api/feeds", () => ({ useFeedPreferences: () => mutation }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

const feed: Feed = {
  id: 4,
  title: "Example",
  title_override: "Notebook",
  url: "https://example.com/feed",
  fetch_url: "https://example.com/feed",
  site_url: "https://example.com",
  group: "News",
  tags: [],
  last_fetch_at: null,
  next_fetch_at: "2026-08-09T13:15:00Z",
  last_error: null,
  error_count: 0,
};

beforeEach(() => {
  mutation.mutate.mockReset();
  mutation.isPending = false;
  mutation.error = null;
});

describe("FeedPreferences", () => {
  it("offers full history and changes visibility without losing exclusions", async () => {
    const user = userEvent.setup();
    render(<FeedPreferences feed={{ ...feed, exclusions: ["Notes"] }} />);
    await user.tab();
    expect(
      screen.getByRole("button", { name: /source options for notebook/i }),
    ).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("menuitem", { name: /full history/i }),
    ).toHaveAttribute("href", "/feeds?source=4");
    expect(
      screen.getByRole("menuitemradio", { name: /following/i }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(
      screen.getByRole("menuitemradio", { name: /occasional/i }),
    );
    expect(mutation.mutate).toHaveBeenCalledWith({
      id: 4,
      visibility: "occasional",
      exclusions: ["Notes"],
    });
  });

  it("suggests a series, lets the reader narrow it, and only hides on save", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mutation.mutate.mockImplementation((_values, options) =>
      options.onSuccess(),
    );
    render(
      <FeedPreferences
        feed={{ ...feed, visibility: "quiet", exclusions: ["News"] }}
        suggest="Open Thread 123"
        onClose={onClose}
      />,
    );
    const phrase = await screen.findByRole("textbox", {
      name: "Title contains",
    });
    expect(phrase).toHaveValue("Open Thread");
    await user.type(phrase, " 12 ");
    expect(mutation.mutate).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(mutation.mutate.mock.calls[0][0]).toEqual({
      id: 4,
      visibility: "quiet",
      exclusions: ["News", "Open Thread 12"],
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not commit an inferred phrase on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <FeedPreferences feed={feed} suggest="Notes #17" onClose={onClose} />,
    );
    expect(await screen.findByDisplayValue("Notes")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(mutation.mutate).not.toHaveBeenCalled();
  });

  it("can remove the last exclusion from the source menu without entering a new one", async () => {
    const user = userEvent.setup();
    render(<FeedPreferences feed={{ ...feed, exclusions: ["Notes"] }} />);
    await user.click(screen.getByRole("button", { name: /source options/i }));
    await user.click(
      await screen.findByRole("menuitem", { name: /title exclusions/i }),
    );
    await user.click(
      await screen.findByRole("button", { name: /remove notes/i }),
    );
    expect(mutation.mutate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /save changes/i }));
    expect(mutation.mutate.mock.calls[0][0]).toEqual({
      id: 4,
      visibility: "following",
      exclusions: [],
    });
  });

  it("rejects duplicates and preserves the new phrase after a failed save", async () => {
    const user = userEvent.setup();
    const source = { ...feed, exclusions: ["Open Thread"] };
    const editor = () => (
      <FeedPreferences feed={source} suggest="OPEN THREAD 24" />
    );
    const view = render(editor());
    const phrase = await screen.findByRole("textbox", {
      name: "Title contains",
    });
    const save = screen.getByRole("button", { name: /save changes/i });
    expect(save).toBeDisabled();
    await user.clear(phrase);
    await user.type(phrase, "Weekly digest");
    await user.click(save);
    mutation.error = new Error("Could not save preferences");
    view.rerender(editor());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not save preferences",
    );
    expect(phrase).toHaveValue("Weekly digest");
    expect(save).toBeEnabled();
  });
});

describe("ExcludedTitle", () => {
  it("explains each literal match and undoes just that rule for this source", async () => {
    const user = userEvent.setup();
    const source: Feed = {
      ...feed,
      visibility: "occasional",
      exclusions: ["[RSS]", "Thread", "News"],
    };
    const view = render(<ExcludedTitle feed={source} title="RSS update" />);
    expect(view.container).toBeEmptyDOMElement();
    view.rerender(<ExcludedTitle feed={source} title="[rss] Open THREAD 3" />);
    expect(screen.getByText(/excluded by “\[RSS\]”/i)).toBeVisible();
    expect(screen.getByText(/excluded by “Thread”/i)).toBeVisible();
    await user.click(screen.getByRole("button", { name: /undo.*thread/i }));
    expect(mutation.mutate).toHaveBeenCalledWith({
      id: 4,
      visibility: "occasional",
      exclusions: ["[RSS]", "News"],
    });
  });
});
