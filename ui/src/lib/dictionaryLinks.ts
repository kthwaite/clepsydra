const DICT_URL_PATTERN = /^dict:(?!\/\/)(.+)$/is;
// biome-ignore lint/suspicious/noControlCharactersInRegex: The C0/C1 ranges intentionally reject control code points before URL parsing.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

export type ExpandedDictLink = {
  url: string;
  label: string;
};

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function normalizeDictWord(raw: string): string | null {
  if (!isWellFormedUtf16(raw) || CONTROL_CHARACTER.test(raw)) return null;
  const normalized = raw.replaceAll("_", " ").trim().replace(/\s+/g, " ");
  return normalized.length > 0 ? normalized : null;
}

/** Return true when `url` is a valid portable `dict:` link target (not `dict://`). */
export function isDictUrl(url: string): boolean {
  return parseDictUrl(url) !== null;
}

/** Extract and normalize the headword from a `dict:` URL, or return null if invalid. */
export function parseDictUrl(url: string): string | null {
  const match = DICT_URL_PATTERN.exec(url);
  if (!match) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return normalizeDictWord(decoded);
}

/** Format a headword as a Markdown-safe portable `dict:` URL. */
export function formatDictUrl(word: string): string {
  const normalized = word.trim().replace(/\s+/g, " ");
  const encoded = encodeURIComponent(normalized).replace(/[()]/g, (ch) =>
    ch === "(" ? "%28" : "%29",
  );
  return `dict:${encoded}`;
}

/** Expand a typed `dict:` prefixed link candidate into its URL and display label. */
export function expandDictPrefixedLink(
  prefix: string,
  rawValue: string,
): ExpandedDictLink | null {
  if (prefix.toLowerCase() !== "dict") return null;
  const label = normalizeDictWord(rawValue);
  if (!label || label.includes('"')) return null;
  return { url: formatDictUrl(label), label };
}
