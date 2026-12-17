import { createPortal } from "react-dom";
import { usePageBaseProperties } from "#/api/bases";
import { useBacklinks } from "#/api/index";
import { usePage } from "#/api/pages";
import { PreviewBody } from "#/components/codex/PreviewBody";
import { clampPreviewLeft } from "#/components/codex/tab-preview";
import { PREVIEW_WIDTH } from "#/store/preview";

type TabPreviewCardProps = {
  /** Vault path of the hovered tab. Caller guarantees this is non-empty. */
  path: string;
  /** Bounding rect of the hovered tab, in viewport coordinates. */
  rect: DOMRect;
};

/**
 * Passive (pointer-events: none) preview card for a Sheaf tab. Portaled to
 * <body> so it escapes the rail's scroll clip. Lazily fetches page +
 * backlinks; renders chrome immediately and fills in as data lands.
 */
export function TabPreviewCard({ path, rect }: TabPreviewCardProps) {
  const { data: page } = usePage(path);
  const { data: backlinks } = useBacklinks(path);
  const projection = usePageBaseProperties(page?.meta.id ?? "");

  if (typeof document === "undefined") return null;

  const left = clampPreviewLeft(
    rect.right + 8,
    window.innerWidth,
    PREVIEW_WIDTH,
  );
  const maxHeight = Math.min(400, window.innerHeight - 16);
  const top = Math.max(
    8,
    Math.min(rect.top, window.innerHeight - maxHeight - 8),
  );

  return createPortal(
    <div
      inert
      style={{ left, top, width: PREVIEW_WIDTH, maxHeight, zIndex: 900 }}
      className="pointer-events-none fixed max-w-[calc(100vw-16px)] overflow-hidden border border-keyline bg-raise text-ink [overflow-wrap:anywhere]"
    >
      <PreviewBody
        path={path}
        page={page}
        backlinks={backlinks}
        preview={projection.data?.preview}
        properties={projection.data?.properties}
        previewPending={projection.isPending}
        previewError={projection.isError}
        showTags={false}
      />
    </div>,
    document.body,
  );
}
