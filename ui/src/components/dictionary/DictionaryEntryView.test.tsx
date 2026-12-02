import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DictionaryEntry } from "#/api/dictionary";
import { DictionaryEntryView } from "#/components/dictionary/DictionaryEntryView";

const richHalcyonEntry: DictionaryEntry = {
  id: 42,
  headword: "Halcyon",
  normalized: "halcyon",
  sort_key: "halcyon",
  pronunciation: "Hal*cy*on",
  part_of_speech: "a.",
  lead_definition: "Calm; peaceful; undisturbed; happy.",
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
          sub_senses: [
            {
              label: "a",
              definition:
                "Pertaining to the seven days preceding and following the winter solstice.",
            },
          ],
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
      ],
      synonyms: ["calm", "peaceful", "serene"],
      synonym_note:
        "Halcyon denotes a tranquil spell of weather or inward repose.",
      cross_references: ["kingfisher", "alcyone"],
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DictionaryEntryView", () => {
  it("renders headword, pronunciation, part of speech, etymology, numbered senses with labels, sub-senses, italic quote with author, and Syn. notes", () => {
    render(
      <DictionaryEntryView
        entry={richHalcyonEntry}
        matchedVia="lemma"
        onSelectWord={vi.fn()}
      />,
    );

    const heading = screen.getByRole("heading", { name: "Halcyon" });
    expect(heading).toHaveClass("font-serif");
    expect(heading.className).not.toMatch(/\bfont-(bold|semibold|medium)\b/);
    expect(screen.getByText("Matched via lemma")).toBeVisible();

    expect(screen.getByText(/Etym\./)).toBeVisible();
    expect(
      screen.getByText(/L\. halcyon, Gr\. halkyon the kingfisher/),
    ).toBeVisible();
    expect(screen.getByText("Hal*cy*on")).toBeVisible();
    // Both part of speech ("a.") and sub-sense label ("a.") render distinctly.
    expect(screen.getAllByText("a.")).toHaveLength(2);
    expect(screen.getByText("1.")).toBeVisible();
    expect(screen.getByText("(Poet.)")).toBeVisible();
    expect(
      screen.getByText("Calm; quiet; peaceful; undisturbed; happy."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Pertaining to the seven days preceding and following the winter solstice.",
      ),
    ).toBeVisible();

    const quoteText = screen.getByText(/Amidst our arms as quiet you shall be/);
    const quoteEl = quoteText.closest("blockquote");
    expect(quoteEl).not.toBeNull();
    expect(quoteEl).toHaveClass("font-serif", "italic");
    expect(screen.getByText(/Dryden/)).toBeVisible();

    expect(screen.getByText("2.")).toBeVisible();
    expect(screen.getByText("(Ornith.)")).toBeVisible();
    expect(
      screen.getByText("Of or pertaining to the kingfishers."),
    ).toBeVisible();

    expect(screen.getByText(/Syn\./)).toBeVisible();
    expect(
      screen.getByText(
        "Halcyon denotes a tranquil spell of weather or inward repose.",
      ),
    ).toBeVisible();
  });

  it("invokes onSelectWord when clicking synonym, cross-reference, or non-duplicate related chips", async () => {
    const user = userEvent.setup();
    const onSelectWord = vi.fn();

    render(
      <DictionaryEntryView
        entry={richHalcyonEntry}
        related={["serene", "kingfisher", "tranquil"]}
        onSelectWord={onSelectWord}
      />,
    );

    // Duplicates already present in synonyms/cross_references are not repeated.
    expect(screen.getAllByRole("button", { name: "serene" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "kingfisher" })).toHaveLength(
      1,
    );

    await user.click(screen.getByRole("button", { name: "kingfisher" }));
    expect(onSelectWord).toHaveBeenCalledWith("kingfisher");

    await user.click(screen.getByRole("button", { name: "calm" }));
    expect(onSelectWord).toHaveBeenCalledWith("calm");

    await user.click(screen.getByRole("button", { name: "tranquil" }));
    expect(onSelectWord).toHaveBeenCalledWith("tranquil");
  });

  it('writes [Halcyon](dict:halcyon) to clipboard when clicking "Copy dict: link" and briefly shows "Copied"', async () => {
    vi.useFakeTimers();
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();

    render(
      <DictionaryEntryView entry={richHalcyonEntry} onSelectWord={vi.fn()} />,
    );

    const copyBtn = screen.getByRole("button", { name: "Copy dict: link" });
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(writeText).toHaveBeenCalledWith("[Halcyon](dict:halcyon)");
    expect(screen.getByRole("button", { name: "Copied" })).toBeVisible();

    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(
      screen.getByRole("button", { name: "Copy dict: link" }),
    ).toBeVisible();
  });

  it("does not throw or mark Copied when navigator.clipboard is unavailable", async () => {
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });

    try {
      render(
        <DictionaryEntryView entry={richHalcyonEntry} onSelectWord={vi.fn()} />,
      );

      expect(navigator.clipboard).toBeUndefined();
      const copyBtn = screen.getByRole("button", { name: "Copy dict: link" });
      await act(async () => {
        fireEvent.click(copyBtn);
      });

      expect(
        screen.queryByRole("button", { name: "Copied" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Copy dict: link" }),
      ).toBeVisible();
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      });
    }
  });

  it("renders cleaned raw_text cleanly when homographs has empty senses", () => {
    const stubEntry: DictionaryEntry = {
      id: 99,
      headword: "Alcyone",
      normalized: "alcyone",
      sort_key: "alcyone",
      pronunciation: 'Al*cy"o*ne',
      part_of_speech: "n.",
      lead_definition: "See Halcyon.",
      raw_text: "A fabled bird of the winter sea.\n\nSee Halcyon.",
      homographs: [
        {
          headword: "Alcyone",
          pronunciation: 'Al*cy"o*ne',
          part_of_speech: "n.",
          etymology: null,
          senses: [],
          synonyms: [],
          synonym_note: null,
          cross_references: ["Halcyon"],
        },
      ],
    };

    render(<DictionaryEntryView entry={stubEntry} onSelectWord={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "Alcyone" })).toBeVisible();
    expect(screen.getByText('Al*cy"o*ne')).toBeVisible();
    expect(screen.getByText("n.")).toBeVisible();
    expect(screen.getByText("A fabled bird of the winter sea.")).toBeVisible();
    expect(screen.getByText("See Halcyon.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Halcyon" })).toBeVisible();
  });
});
