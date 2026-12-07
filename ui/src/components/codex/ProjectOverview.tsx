import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { $api } from "#/api/client";
import { formatApiError } from "#/api/error";
import { usePage } from "#/api/pages";
import type { PageSummary } from "#/api/types";
import { previewMarkdownSource } from "#/components/codex/folio-utils";
import { PreviewMarkdown } from "#/components/codex/PreviewMarkdown";
import { Section } from "#/components/codex/Section";
import { Tick } from "#/components/codex/Tick";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { type Kind, kindDisplayLabel } from "#/lib/kind";

const linkStyle = cn("rounded text-accent hover:underline", FOCUS_RING_NATIVE);

function DeclarationSummary({ page }: { page: PageSummary }) {
  const detail = usePage(page.encrypted ? "" : page.path);
  if (page.encrypted || detail.data?.encrypted)
    return <p>Open the declaration in Folio to unlock its summary.</p>;
  if (detail.error)
    return (
      <p role="alert">
        {formatApiError(detail.error, "Could not load the project summary.")}
      </p>
    );
  if (!detail.data) return <p role="status">Loading summary…</p>;
  const excerpt = previewMarkdownSource(detail.data.body, 600);
  return excerpt ? (
    <PreviewMarkdown content={excerpt} pagePath={page.path} />
  ) : (
    <p>The declaration has no summary yet.</p>
  );
}

function MemberGroup({ kind, pages }: { kind: Kind; pages: PageSummary[] }) {
  const label = kindDisplayLabel(kind);
  return (
    <div>
      <h3 className="flex items-baseline gap-2 text-base font-medium text-ink">
        {label}
        <span className="text-sm font-normal text-mute">{pages.length}</span>
      </h3>
      <ul aria-label={label} className="mt-2 list-none space-y-1 p-0">
        {pages.map((page) => (
          <li key={page.id} className="break-words">
            <Link to="/pages/$" params={{ _splat: page.path }} className={linkStyle}>
              {page.title || page.path}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ProjectOverview({ project }: { project: string }) {
  // With no limit the page index returns every match. Unlike content-index,
  // this listing doesn't read each member's Markdown file for an excerpt.
  const pages = $api.useQuery(
    "get",
    "/api/vault/pages",
    { params: { query: { project } } },
    { throwOnError: false },
  );
  const { declarations, memberGroups } = useMemo(() => {
    const declarations: PageSummary[] = [];
    const groups = new Map<Kind, PageSummary[]>();
    for (const page of pages.data?.items ?? []) {
      if (page.kind === "PROJECT") declarations.push(page);
      else {
        const group = groups.get(page.kind);
        if (group) group.push(page);
        else groups.set(page.kind, [page]);
      }
    }
    const memberGroups = [...groups].sort(([a], [b]) =>
      kindDisplayLabel(a).localeCompare(kindDisplayLabel(b)),
    );
    return { declarations, memberGroups };
  }, [pages.data]);
  const title =
    declarations.length === 1 ? declarations[0].title || project : project;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-8 px-5 py-6 md:px-10 md:py-10">
        <header className="flex flex-col items-start gap-3">
          <p className="flex items-center gap-2.5 font-serif text-xl italic text-mute">
            <Tick /> Project overview
          </p>
          <h1 className="break-words font-serif text-[clamp(40px,5vw,56px)] leading-none text-ink">
            {title}
          </h1>
          {title !== project && (
            <p className="break-all text-sm text-mute">{project}</p>
          )}
        </header>
        <div className="text-sm text-ink-2">
          <p>
            Pages are grouped here by kind. Gazetteer lists the same pages,
            including any project declarations, and lets you search or sort them.
          </p>
          <Link to="/gazetteer" search={{ project }} className={linkStyle}>
            View in Gazetteer
          </Link>
        </div>
        {pages.error ? (
          <p role="alert" className="text-hot">
            {formatApiError(pages.error, "Could not load project pages.")}
          </p>
        ) : !pages.data ? (
          <p role="status" className="text-mute">Loading project pages…</p>
        ) : pages.data.total === 0 ? (
          <p className="text-mute">No pages declare or belong to this project.</p>
        ) : (
          <>
            <Section label="Summary">
              {declarations.length ? (
                declarations.map((page) => (
                  <div
                    key={page.id}
                    className="mb-4 space-y-2 break-words text-sm text-ink-2 last:mb-0"
                  >
                    {declarations.length > 1 && (
                      <h3 className="font-medium">{page.title || page.path}</h3>
                    )}
                    <DeclarationSummary page={page} />
                    <Link
                      to="/pages/$"
                      params={{ _splat: page.path }}
                      className={linkStyle}
                    >
                      Open declaration in Folio
                    </Link>
                  </div>
                ))
              ) : (
                <p className="text-sm text-mute">
                  No Project page declares this slug. Its member pages are listed below.
                </p>
              )}
            </Section>
            <Section label="Member pages">
              {memberGroups.length ? (
                <div className="space-y-6">
                  {memberGroups.map(([kind, members]) => (
                    <MemberGroup key={kind} kind={kind} pages={members} />
                  ))}
                </div>
              ) : (
                <p className="text-sm text-mute">No member pages yet.</p>
              )}
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
