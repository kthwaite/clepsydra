// Require an actual HTTP authority; URL alone repairs missing slashes and
// strips some controls, which would change the destination the author typed.
const authority = /^https?:\/\/([^/?#]+)/i;
const forbidden = /[\s\\\p{Cc}]/u;

export function isBookmarkUrl(value: string): boolean {
  if (forbidden.test(value)) return false;
  const host = authority.exec(value)?.[1];
  if (!host || host.includes("@")) return false;
  return URL.canParse(value);
}
