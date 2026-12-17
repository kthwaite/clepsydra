import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { formatApiError } from "#/api/error";
import { useFeeds } from "#/api/feeds";
import { FeedRiver } from "#/components/codex/FeedRiver";
import { Eyebrow } from "#/components/mobile/MobileParts";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

const heading = "Latest from feeds";

export function FeedRiverPanel({ mobile = false }: { mobile?: boolean }) {
  const navigate = useNavigate();
  const { data, error, isError, isPending } = useFeeds();
  const hasSources = data?.groups.some((group) => group.feeds.length > 0);
  const hasFollowing = data?.groups.some((group) =>
    group.feeds.some(
      (feed) => (feed.visibility ?? "following") === "following",
    ),
  );
  const allSources = (
    <Link
      to="/feeds"
      className={cn(
        "inline-flex shrink-0 items-center gap-[7px] text-sm font-bold text-ink underline-offset-3 hover:underline",
        mobile && "min-h-11 active:bg-hover",
        FOCUS_RING_NATIVE,
      )}
    >
      All sources <ArrowRight aria-hidden size={17} strokeWidth={1.5} />
    </Link>
  );

  return (
    <section aria-label={heading} className="col-span-full min-w-0">
      {mobile ? (
        <Eyebrow label={heading} action={allSources} />
      ) : (
        <div className="atrium-heading">
          <h2>{heading}</h2>
          {allSources}
        </div>
      )}

      {isPending && (
        <p
          role="status"
          aria-label="Loading feed subscriptions"
          className="py-3 text-mute"
        >
          Loading feed subscriptions…
        </p>
      )}
      {isError && (
        <p role="alert" className="py-3 font-medium wrap-anywhere">
          {formatApiError(
            error,
            typeof error === "object" &&
              error !== null &&
              "message" in error &&
              typeof error.message === "string"
              ? error.message
              : "Feed subscriptions could not be loaded.",
          )}
        </p>
      )}
      {data && data.diagnostics.length > 0 && (
        <div role="alert" className="py-3 text-sm wrap-anywhere">
          <p className="font-bold">Manifest diagnostics</p>
          <ul>
            {data.diagnostics.map(({ line, message }) => (
              <li key={`${line}:${message}`}>
                Line {line} · {message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {data && !hasSources && (
        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <p className="font-bold">No feed subscriptions</p>
            <p className="text-mute">Add a source or import an OPML file.</p>
          </div>
          <Button
            onPress={() => navigate({ to: "/feeds", search: { manage: true } })}
          >
            Set up feeds
          </Button>
        </div>
      )}
      {hasSources && !hasFollowing && (
        <p className="py-3 text-mute">
          Set a source to Following to see its latest post here.
        </p>
      )}
      {hasFollowing && (
        <FeedRiver
          compact
          filters={{ view: "all", layout: "atrium", limit: mobile ? 4 : 8 }}
        />
      )}
    </section>
  );
}
