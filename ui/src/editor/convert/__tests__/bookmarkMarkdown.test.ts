import { describe, expect, it } from "vitest";
import { markdownToSlate, slateToMarkdown } from "#/editor/convert";

const url = "https://example.org/paper?edition=2#notes";

describe("bookmark Markdown", () => {
  it("keeps the URL separate from the author's Markdown blocks", () => {
    const source = `\`\`\`bookmark\n${url}\n\`\`\`\n\nWhy **this** matters.\n\n* Read section two\n`;
    const nodes = markdownToSlate(source);
    expect(nodes[0]).toMatchObject({ type: "bookmark", url });
    expect(slateToMarkdown(nodes)).toBe(source);
  });

  it("opens an empty fence with an immediately writable annotation line", () => {
    const source = "```bookmark\n```\n";
    const nodes = markdownToSlate(source);
    expect(nodes).toMatchObject([
      { type: "bookmark", url: "" },
      { type: "paragraph", children: [{ text: "" }] },
    ]);
    expect(slateToMarkdown(nodes)).toBe(source);
  });

  it("keeps invalid URL text in a pasted rich-text fragment inside a fence", () => {
    const text = "invalid\n```\n![image](https://example.org/pixel.png)";
    const saved = slateToMarkdown([{ type: "bookmark", url: text, children: [{ text: "" }] }]);
    const recovered = markdownToSlate(saved);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({ type: "code-block" });
    expect(saved).toContain(text);
  });

  it.each([
    "```bookmark\njavascript:alert(1)\n```\n",
    "```bookmark\nhttps://username:pw@example.org\n```\n",
    "```bookmark\nhttps://@example.org\n```\n",
    "```bookmark\nhttps:///path\n```\n",
    "```bookmark\nhttps://example.org/has\u0000control\n```\n",
    "> ```bookmark\n> https://example.org/has\u0000control\n> ```\n",
    "```bookmark\nhttps://example.org/has space\n```\n",
    "```bookmark\nhttps://example.org/has\tcontrol\n```\n",
    `\`\`\`bookmark\n${url}\nnot an annotation\n\`\`\`\n`,
    `\`\`\`bookmark\n${url}`,
    "~~~~bookmark future=v2\r\nkeep this\r\n~~~~",
    "> ```bookmark\n> /relative\n> ```\n",
  ])("preserves malformed source as editable literal code: %s", (source) => {
    const nodes = markdownToSlate(source);
    expect(nodes[0]).not.toMatchObject({ type: "bookmark" });
    expect(slateToMarkdown(nodes)).toBe(source);
  });
});
