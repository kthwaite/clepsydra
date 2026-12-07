import { isBookmarkUrl } from "#/editor/bookmarkUrl";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

/** Deliberately a native anchor, not a preview link. Viewing the note must
 * never contact the bookmarked site, even on hover or keyboard focus. */
export function BookmarkLink({ url }: { url: string }) {
  if (!isBookmarkUrl(url)) return <span className="text-mute">{url || "No bookmark URL"}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={cn("break-all text-accent underline underline-offset-2", FOCUS_RING_NATIVE)}>
      {url}
    </a>
  );
}
