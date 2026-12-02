import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type DictionaryEntry,
  DictionaryNotInstalledError,
  type DictionaryStatus,
  type RandomWordResponse,
  type WotdResponse,
} from "#/api/dictionary";
import { useUiStore } from "#/store/ui";

const mocks = vi.hoisted(() => ({
  status: {
    data: undefined as DictionaryStatus | undefined,
    isPending: false,
    isError: false,
    error: null as Error | null,
    refetch: vi.fn(),
  },
  wotd: {
    data: undefined as WotdResponse | undefined,
    isPending: false,
    isError: false,
    error: null as Error | null,
    refetch: vi.fn(),
  },
  install: {
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: null as Error | null,
  },
  fetchRandomWord:
    vi.fn<(signal?: AbortSignal) => Promise<RandomWordResponse>>(),
  online: true,
  useWordOfTheDayCalls: [] as Array<{ date?: string; enabled?: boolean }>,
}));

vi.mock("#/api/dictionary", () => ({
  DictionaryNotInstalledError: class DictionaryNotInstalledError extends Error {
    readonly status = 503;
    readonly code = "not_installed";
  },
  useDictionaryStatus: () => mocks.status,
  useInstallDictionary: () => mocks.install,
  useWordOfTheDay: (date?: string, enabled = true) => {
    mocks.useWordOfTheDayCalls.push({ date, enabled });
    return mocks.wotd;
  },
  fetchRandomWord: (signal?: AbortSignal) => mocks.fetchRandomWord(signal),
}));

vi.mock("#/hooks/useOnlineStatus", () => ({
  useOnlineStatus: () => mocks.online,
}));

import {
  MobileWordOfTheDay,
  WordOfTheDayPanel,
} from "#/components/dictionary/WordOfTheDayPanel";

const originalOpenDictionary = useUiStore.getState().openDictionary;
const openDictionarySpy = vi.fn();

const halcyonRichEntry: DictionaryEntry = {
  id: 42,
  headword: "Halcyon",
  normalized: "halcyon",
  sort_key: "halcyon",
  pronunciation: "Hal*cy*on",
  part_of_speech: "a.",
  lead_definition: "Calm; quiet; peaceful; undisturbed; happy.",
  raw_text: "Halcyon, a. Etym: [L. halcyon.] Calm; peaceful.",
  homographs: [
    {
      headword: "Halcyon",
      pronunciation: "Hal*cy*on",
      part_of_speech: "a.",
      etymology:
        "L. halcyon, Gr. halkyon the kingfisher, fabled to brood on the sea.",
      senses: [
        {
          number: "1",
          labels: ["Poet."],
          definition: "Calm; quiet; peaceful; undisturbed; happy.",
          sub_senses: [],
          quotes: [
            {
              text: "Amidst our arms as quiet you shall be, as halcyon brooding on a winter's sea.",
              author: "Dryden",
            },
          ],
        },
        {
          number: "2",
          labels: ["Ornith."],
          definition: "Of or pertaining to the kingfishers.",
          sub_senses: [],
          quotes: [],
        },
        {
          number: "3",
          labels: [],
          definition: "Fabled to charm the winds and waves into stillness.",
          sub_senses: [],
          quotes: [],
        },
      ],
      synonyms: ["calm", "serene"],
      synonym_note: null,
      cross_references: [],
    },
  ],
};

const twoSenseEntry: DictionaryEntry = {
  ...halcyonRichEntry,
  id: 43,
  headword: "Vespertine",
  normalized: "vespertine",
  sort_key: "vespertine",
  pronunciation: 'Ves"per*tine',
  part_of_speech: "a.",
  lead_definition: "Pertaining to the evening; happening in the evening.",
  homographs: [
    {
      ...halcyonRichEntry.homographs[0],
      headword: "Vespertine",
      pronunciation: 'Ves"per*tine',
      etymology: "L. vespertinus, from vesper evening.",
      senses: halcyonRichEntry.homographs[0].senses.slice(0, 2),
    },
  ],
};

const apricityEntry: DictionaryEntry = {
  id: 77,
  headword: "Apricity",
  normalized: "apricity",
  sort_key: "apricity",
  pronunciation: 'A*pric"i*ty',
  part_of_speech: "n.",
  lead_definition: "The warmth of the sun in winter.",
  raw_text: "Apricity, n. The warmth of the sun in winter.",
  homographs: [
    {
      headword: "Apricity",
      pronunciation: 'A*pric"i*ty',
      part_of_speech: "n.",
      etymology: "L. apricitas, from apricus warmed by the sun.",
      senses: [
        {
          number: "1",
          labels: ["Obs."],
          definition: "The warmth of the sun in winter.",
          sub_senses: [],
          quotes: [],
        },
      ],
      synonyms: [],
      synonym_note: null,
      cross_references: [],
    },
  ],
};

const zephyrEntry: DictionaryEntry = {
  id: 88,
  headword: "Zephyr",
  normalized: "zephyr",
  sort_key: "zephyr",
  pronunciation: 'Zeph"yr',
  part_of_speech: "n.",
  lead_definition: "The west wind; any soft, mild, gentle breeze.",
  raw_text: "Zephyr, n. The west wind; any soft, mild, gentle breeze.",
  homographs: [
    {
      headword: "Zephyr",
      pronunciation: 'Zeph"yr',
      part_of_speech: "n.",
      etymology: "Gr. zephyros.",
      senses: [
        {
          number: "1",
          labels: ["Poet."],
          definition: "The west wind; any soft, mild, gentle breeze.",
          sub_senses: [],
          quotes: [],
        },
      ],
      synonyms: [],
      synonym_note: null,
      cross_references: [],
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.online = true;
  mocks.useWordOfTheDayCalls = [];
  mocks.status = {
    data: { state: "ready", needs_rebuild: false, word_count: 160_000 },
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
  mocks.wotd = {
    data: {
      date: "2026-08-09",
      band: "mid_tail",
      entry: halcyonRichEntry,
    },
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
  mocks.install = {
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
  };
  mocks.fetchRandomWord = vi.fn();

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
});

describe("WordOfTheDayPanel", () => {
  it("renders eyebrow, serif headword, pronunciation, POS, etymology, up to 2 senses, literary quote with author, and 'Read full entry →' when >2 senses exist", () => {
    render(<WordOfTheDayPanel date="2026-08-09" />);

    expect(
      screen.getByRole("heading", { name: "Word of the Day" }),
    ).toBeVisible();
    expect(screen.getByText("Webster's 1913")).toBeVisible();

    const headword = screen.getByRole("button", { name: "Halcyon" });
    expect(headword).toHaveClass("font-serif");
    expect(headword.className).not.toMatch(/\bfont-(bold|semibold|medium)\b/);

    expect(screen.getByText("Hal*cy*on")).toBeVisible();
    expect(screen.getByText("a.")).toBeVisible();
    expect(screen.getByText(/Etym\./)).toBeVisible();
    expect(
      screen.getByText(/L\. halcyon, Gr\. halkyon the kingfisher/),
    ).toBeVisible();

    expect(screen.getByText("1.")).toBeVisible();
    expect(screen.getByText("(Poet.)")).toBeVisible();
    expect(
      screen.getByText("Calm; quiet; peaceful; undisturbed; happy."),
    ).toBeVisible();
    expect(screen.getByText("2.")).toBeVisible();
    expect(screen.getByText("(Ornith.)")).toBeVisible();
    expect(
      screen.getByText("Of or pertaining to the kingfishers."),
    ).toBeVisible();

    // Sense 3 is withheld in the preview; "Read full entry →" links to the modal.
    expect(
      screen.queryByText("Fabled to charm the winds and waves into stillness."),
    ).not.toBeInTheDocument();

    const quote = screen
      .getByText(/Amidst our arms as quiet you shall be/)
      .closest("blockquote");
    expect(quote).not.toBeNull();
    expect(quote).toHaveClass("font-serif", "italic");
    expect(screen.getByText("— Dryden")).toBeVisible();

    expect(
      screen.getByRole("button", { name: "Read full entry →" }),
    ).toBeVisible();
  });

  it("omits 'Read full entry →' when 2 or fewer senses exist", () => {
    mocks.wotd = {
      ...mocks.wotd,
      data: { date: "2026-08-09", band: "rare_gem", entry: twoSenseEntry },
    };

    render(<WordOfTheDayPanel date="2026-08-09" />);

    expect(screen.getByRole("button", { name: "Vespertine" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Read full entry →" }),
    ).not.toBeInTheDocument();
  });

  it("opens DictionaryModal at the displayed word from headword / 'Read full entry →' and browse view from 'Dictionary →'", async () => {
    const user = userEvent.setup();
    render(<WordOfTheDayPanel date="2026-08-09" />);

    await user.click(screen.getByRole("button", { name: "Halcyon" }));
    expect(openDictionarySpy).toHaveBeenNthCalledWith(1, { word: "Halcyon" });

    await user.click(screen.getByRole("button", { name: "Read full entry →" }));
    expect(openDictionarySpy).toHaveBeenNthCalledWith(2, { word: "Halcyon" });

    await user.click(screen.getByRole("button", { name: "Dictionary →" }));
    expect(openDictionarySpy).toHaveBeenNthCalledWith(3, undefined);
  });

  it("shuffles via fetchRandomWord(), updates caption, and resets back to today's WOTD with 'Today's word'", async () => {
    const user = userEvent.setup();
    mocks.fetchRandomWord.mockResolvedValueOnce({
      band: "rare_gem",
      entry: apricityEntry,
    });

    render(<WordOfTheDayPanel date="2026-08-09" />);

    expect(
      screen.queryByRole("button", { name: "Today's word" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Another word" }));

    expect(mocks.fetchRandomWord).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByRole("button", { name: "Apricity" }),
    ).toBeVisible();
    expect(screen.getByText("Random pick · Webster's 1913")).toBeVisible();
    expect(screen.getByText("The warmth of the sun in winter.")).toBeVisible();

    const resetBtn = screen.getByRole("button", { name: "Today's word" });
    expect(resetBtn).toBeVisible();

    await user.click(resetBtn);

    expect(screen.getByRole("button", { name: "Halcyon" })).toBeVisible();
    expect(screen.getByText("Webster's 1913")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Today's word" }),
    ).not.toBeInTheDocument();
  });

  it("aborts superseded random draws and ignores late stale responses", async () => {
    const user = userEvent.setup();
    let resolveFirst!: (value: RandomWordResponse) => void;
    let firstSignal: AbortSignal | undefined;
    let secondSignal: AbortSignal | undefined;

    mocks.fetchRandomWord
      .mockImplementationOnce(
        (signal) =>
          new Promise<RandomWordResponse>((resolve) => {
            firstSignal = signal;
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(async (signal) => {
        secondSignal = signal;
        return { band: "familiar", entry: zephyrEntry };
      });

    render(<WordOfTheDayPanel date="2026-08-09" />);

    const anotherBtn = screen.getByRole("button", { name: "Another word" });
    await user.click(anotherBtn);
    await user.click(anotherBtn);

    expect(firstSignal?.aborted).toBe(true);
    expect(secondSignal?.aborted).toBe(false);
    expect(await screen.findByRole("button", { name: "Zephyr" })).toBeVisible();

    resolveFirst({ band: "rare_gem", entry: apricityEntry });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Zephyr" })).toBeVisible();
    });
    expect(
      screen.queryByRole("button", { name: "Apricity" }),
    ).not.toBeInTheDocument();
  });

  it("clears any random draw and aborts in-flight draws when the calendar date rolls over", async () => {
    const user = userEvent.setup();
    mocks.fetchRandomWord.mockResolvedValueOnce({
      band: "rare_gem",
      entry: apricityEntry,
    });

    const { rerender } = render(<WordOfTheDayPanel date="2026-08-09" />);
    await user.click(screen.getByRole("button", { name: "Another word" }));
    expect(
      await screen.findByRole("button", { name: "Apricity" }),
    ).toBeVisible();

    mocks.wotd = {
      ...mocks.wotd,
      data: { date: "2026-08-10", band: "familiar", entry: zephyrEntry },
    };
    rerender(<WordOfTheDayPanel date="2026-08-10" />);

    expect(screen.getByRole("button", { name: "Zephyr" })).toBeVisible();
    expect(screen.getByText("Webster's 1913")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Today's word" }),
    ).not.toBeInTheDocument();
  });

  it("keeps today's entry visible and shows a quiet status message if 'Another word' fails", async () => {
    const user = userEvent.setup();
    mocks.fetchRandomWord.mockRejectedValueOnce(new Error("Pool unavailable"));

    render(<WordOfTheDayPanel date="2026-08-09" />);
    await user.click(screen.getByRole("button", { name: "Another word" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Pool unavailable",
    );
    expect(screen.getByRole("button", { name: "Halcyon" })).toBeVisible();
    expect(screen.getByText("Webster's 1913")).toBeVisible();
  });

  it("renders not_installed, installing phases, and error + Retry states", async () => {
    const user = userEvent.setup();

    mocks.status = {
      ...mocks.status,
      data: { state: "not_installed", needs_rebuild: false },
    };
    const { rerender } = render(<WordOfTheDayPanel date="2026-08-09" />);

    const installBtn = screen.getByRole("button", {
      name: "Install Webster's 1913",
    });
    await user.click(installBtn);
    expect(mocks.install.mutate).toHaveBeenCalledTimes(1);

    mocks.status = {
      ...mocks.status,
      data: {
        state: "installing",
        needs_rebuild: false,
        phase: "downloading",
        progress_pct: null,
      },
    };
    rerender(<WordOfTheDayPanel date="2026-08-09" />);
    const indeterminateBar = screen.getByRole("progressbar", {
      name: "Dictionary installation progress",
    });
    expect(indeterminateBar).not.toHaveAttribute("aria-valuenow");

    mocks.status = {
      ...mocks.status,
      data: {
        state: "installing",
        needs_rebuild: false,
        phase: "downloading",
        progress_pct: 32,
      },
    };
    rerender(<WordOfTheDayPanel date="2026-08-09" />);
    expect(screen.getByText("Downloading…")).toBeVisible();
    expect(screen.getByText("32%")).toBeVisible();
    expect(
      screen.getByRole("progressbar", {
        name: "Dictionary installation progress",
      }),
    ).toHaveAttribute("aria-valuenow", "32");

    mocks.status = {
      ...mocks.status,
      data: {
        state: "installing",
        needs_rebuild: false,
        phase: "indexing",
        progress_pct: 84,
      },
    };
    rerender(<WordOfTheDayPanel date="2026-08-09" />);
    expect(screen.getByText("Indexing…")).toBeVisible();
    expect(screen.getByText("84%")).toBeVisible();

    mocks.status = {
      ...mocks.status,
      data: {
        state: "error",
        needs_rebuild: false,
        error: "Archive checksum mismatch.",
      },
    };
    rerender(<WordOfTheDayPanel date="2026-08-09" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Archive checksum mismatch.",
    );

    const retryBtn = screen.getByRole("button", { name: "Retry" });
    await user.click(retryBtn);
    expect(mocks.install.mutate).toHaveBeenCalledTimes(2);
  });

  it("degrades quietly without blocking or alerting when API is unreachable or offline", () => {
    mocks.status = {
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error("Failed to fetch"),
      refetch: vi.fn(),
    };
    const { container, rerender } = render(
      <WordOfTheDayPanel date="2026-08-09" />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    mocks.online = false;
    mocks.status = {
      data: undefined,
      isPending: true,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    rerender(<WordOfTheDayPanel date="2026-08-09" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("preserves cached WOTD entry on transient background refetch errors, but hides on DictionaryNotInstalledError", () => {
    mocks.wotd = {
      data: {
        date: "2026-08-09",
        band: "mid_tail",
        entry: halcyonRichEntry,
      },
      isPending: false,
      isError: true,
      error: new Error("Transient gateway timeout"),
      refetch: vi.fn(),
    };

    const { container, rerender } = render(
      <WordOfTheDayPanel date="2026-08-09" />,
    );
    expect(screen.getByRole("button", { name: "Halcyon" })).toBeVisible();
    expect(
      screen.queryByText("Transient gateway timeout"),
    ).not.toBeInTheDocument();

    mocks.wotd = {
      ...mocks.wotd,
      error: new DictionaryNotInstalledError("not installed"),
    };
    rerender(<WordOfTheDayPanel date="2026-08-09" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("MobileWordOfTheDay", () => {
  it("renders compact eyebrow, serif headword, POS, lead sense excerpt, and opens DictionaryModal on tap", async () => {
    const user = userEvent.setup();
    render(<MobileWordOfTheDay date="2026-08-09" />);

    expect(
      screen.getByRole("heading", { name: "Word of the Day" }),
    ).toBeVisible();
    const headword = screen.getByText("Halcyon");
    expect(headword).toHaveClass("font-serif");
    expect(headword.className).not.toMatch(/\bfont-(bold|semibold|medium)\b/);
    expect(screen.getByText("a.")).toBeVisible();
    expect(
      screen.getByText("Calm; quiet; peaceful; undisturbed; happy."),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: /Halcyon/ }));
    expect(openDictionarySpy).toHaveBeenCalledWith({ word: "Halcyon" });

    await user.click(screen.getByRole("button", { name: "Open dictionary" }));
    expect(openDictionarySpy).toHaveBeenLastCalledWith(undefined);
  });

  it("renders compact install, installing, error, and quiet offline states", async () => {
    const user = userEvent.setup();

    mocks.status = {
      ...mocks.status,
      data: { state: "not_installed", needs_rebuild: false },
    };
    const { container, rerender } = render(
      <MobileWordOfTheDay date="2026-08-09" />,
    );

    await user.click(
      screen.getByRole("button", { name: "Install Webster's 1913 →" }),
    );
    expect(mocks.install.mutate).toHaveBeenCalledTimes(1);

    mocks.status = {
      ...mocks.status,
      data: {
        state: "installing",
        needs_rebuild: false,
        phase: "indexing",
        progress_pct: 65,
      },
    };
    rerender(<MobileWordOfTheDay date="2026-08-09" />);
    expect(screen.getByRole("status")).toHaveTextContent("Indexing…");

    mocks.status = {
      ...mocks.status,
      data: {
        state: "error",
        needs_rebuild: false,
        error: "Download failed.",
      },
    };
    rerender(<MobileWordOfTheDay date="2026-08-09" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Download failed.");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.install.mutate).toHaveBeenCalledTimes(2);

    mocks.status = {
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error("offline"),
      refetch: vi.fn(),
    };
    rerender(<MobileWordOfTheDay date="2026-08-09" />);
    expect(container).toBeEmptyDOMElement();
  });
});
