import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Plus } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";
import { useBcl } from "#/api/bcl";
import { useContentIndex } from "#/api/index";
import { useLocation } from "#/api/location";
import { WordOfTheDayPanel } from "#/components/dictionary/WordOfTheDayPanel";
import { useFeatureFlags } from "#/components/FeatureFlagsProvider";
import { KindIcon } from "#/components/KindIcon";
import { useClock } from "#/hooks/useClock";
import { useOpenTab } from "#/hooks/useOpenTab";
import { useOpenTodayAiJournal } from "#/hooks/useOpenTodayAiJournal";
import { useOpenTodayJournal } from "#/hooks/useOpenTodayJournal";
import { resolveKind } from "#/lib/kind";
import { formatRelativeTime, localDateKey } from "#/lib/time";
import { useUiStore } from "#/store/ui";
import { useWorkspaceStore } from "#/store/workspace";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { AgendaTile } from "./AgendaTile";
import {
  buildHeatmap,
  formatBclDate,
  formatBclDuration,
  greeting,
  sortRecents,
} from "./atrium-data";
import { useAtriumCalendar, weekProgress } from "./atrium-time";
import { Daylight } from "./DayArc";
import { FeedRiverPanel } from "./FeedRiverPanel";
import { MoonDialog } from "./moon/MoonDialog";
import { ReadingContinuesPanel } from "./ReadingContinues";
import { Section } from "./Section";
import { SkyCard } from "./SkyCard";
import { deriveSky, hasCoords } from "./sky";
import { WeekProgress } from "./WeekProgress";
import "./atrium.css";

const Activity = memo(ActivityHeatmap);
const dateLabel = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});

export function Atrium() {
  const features = useFeatureFlags();
  const { data: content, isPending } = useContentIndex({
    sort: "updated",
    limit: 500,
  });
  const { data: bcl } = useBcl();
  const configuredBcl =
    bcl?.birth_date && bcl.bcl_date && bcl.remaining_seconds !== null
      ? {
          birthDate: bcl.birth_date,
          date: bcl.bcl_date,
          remainingSeconds: bcl.remaining_seconds,
        }
      : null;

  const { data: location } = useLocation();
  const openInscribe = useUiStore((s) => s.openInscribe);
  const openLocation = useUiStore((s) => s.openLocation);

  const items = content?.items ?? [];
  const now = useClock();

  const openTab = useOpenTab();
  const openActivityPage = useCallback(
    (path: string, title: string) => openTab("page", path, title),
    [openTab],
  );
  const navigate = useNavigate();
  const openTodayJournal = useOpenTodayJournal();
  const openTodayAiJournal = useOpenTodayAiJournal();
  const openHistory = useWorkspaceStore((s) => s.openHistory);
  const [recentTab, setRecentTab] = useState<"edited" | "created" | "opened">(
    "edited",
  );

  const byPath = useMemo(() => {
    const m = new Map<string, (typeof items)[number]>();
    for (const it of items) m.set(it.path, it);
    return m;
  }, [items]);

  const openHistoryMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const h of openHistory) m.set(h.path, h.openedAt);
    return m;
  }, [openHistory]);

  const recentRows = useMemo(() => {
    if (recentTab === "opened") {
      return openHistory
        .map((h) => byPath.get(h.path))
        .filter((x): x is (typeof items)[number] => Boolean(x))
        .slice(0, 8);
    }
    return sortRecents(items, recentTab);
  }, [recentTab, openHistory, byPath, items]);

  const calendar = useAtriumCalendar(now);
  const currentWeekProgress = weekProgress(now);
  const longDate = dateLabel.format(calendar.date).replace(",", "");

  const heat = useMemo(
    () => buildHeatmap(items, calendar.utcDate),
    [items, calendar],
  );

  const skyMinute = Math.floor(now.getTime() / 60_000);
  const skyNow = useMemo(() => new Date(skyMinute * 60_000), [skyMinute]);
  const sky = useMemo(() => deriveSky(skyNow, location), [location, skyNow]);
  const located = hasCoords(location);
  const [moonOpen, setMoonOpen] = useState(false);
  const latitude = location?.latitude ?? null;
  const longitude = location?.longitude ?? null;
  const moonLocation = useMemo(
    () =>
      latitude !== null && longitude !== null ? { latitude, longitude } : null,
    [latitude, longitude],
  );

  const total = content?.total ?? items.length;
  const activityLabel = `${heat.total.toLocaleString()} ${heat.total === 1 ? "capture" : "captures"} in ${heat.weeks.length} weeks`;
  const sample = total > items.length ? ` · Latest ${items.length} pages` : "";

  return (
    <div className="atrium">
      <section>
        <h1>{greeting(now)}</h1>
        <div className="atrium-date">
          <time dateTime={localDateKey(now)}>{longDate}</time>
          <WeekProgress week={calendar.week} progress={currentWeekProgress} />
          <span>
            Day {calendar.doy} of {calendar.yearDays}
          </span>
        </div>
        <div className="atrium-actions">
          <button type="button" onClick={openTodayJournal}>
            Open today’s journal
            <ArrowRight aria-hidden size={17} strokeWidth={1.5} />
          </button>
          <button type="button" onClick={openInscribe} title="Capture (⌘N)">
            <Plus aria-hidden size={17} strokeWidth={1.5} />
            Capture
          </button>
          <button type="button" onClick={openTodayAiJournal}>
            AI journal
            <ArrowUpRight aria-hidden size={17} strokeWidth={1.5} />
          </button>
        </div>
      </section>

      <Daylight sky={sky} hasLocation={located} onEdit={openLocation} />

      <section>
        <div className="atrium-heading">
          <h2>Recent</h2>
          <div className="atrium-sort">
            {(["edited", "created", "opened"] as const).map((t) => (
              <button
                type="button"
                key={t}
                onClick={() => setRecentTab(t)}
                aria-pressed={recentTab === t}
              >
                {t === "edited"
                  ? "Edited"
                  : t === "created"
                    ? "Created"
                    : "Opened"}
              </button>
            ))}
          </div>
          {!isPending && (
            <span>
              {recentRows.length} of {total.toLocaleString()}
            </span>
          )}
        </div>

        {isPending ? (
          <p className="py-3 text-mute" role="status">
            Loading pages…
          </p>
        ) : recentRows.length === 0 ? (
          <p className="py-3 text-mute">
            {recentTab === "opened"
              ? "Nothing opened yet this session."
              : "No pages yet."}
          </p>
        ) : (
          recentRows.map((n) => {
            const opened = openHistoryMap.get(n.path);
            const ts =
              recentTab === "created"
                ? n.created_at
                : recentTab === "opened" && opened !== undefined
                  ? new Date(opened).toISOString()
                  : n.updated_at;
            const folder = n.path.substring(0, n.path.lastIndexOf("/"));
            return (
              <button
                type="button"
                key={n.path}
                title={n.path}
                onClick={() => openTab("page", n.path, n.title || n.path)}
                className="atrium-recent"
              >
                <KindIcon kind={resolveKind(n)} tone="mono" size={15} />
                <b className="truncate">{n.title || n.path}</b>
                <span className="truncate">{folder}</span>
                <time dateTime={ts ?? undefined}>{formatRelativeTime(ts)}</time>
              </button>
            );
          })
        )}
      </section>

      <AgendaTile />

      <section>
        <div className="atrium-heading">
          <h2>Activity</h2>
          <button
            type="button"
            onClick={() => navigate({ to: "/stats" })}
            aria-label={
              isPending ? "Stats" : `Stats · ${activityLabel} · UTC${sample}`
            }
            title={`Open Stats · UTC${sample}`}
            className="text-mute hover:text-ink hover:underline"
          >
            {isPending ? "Stats" : activityLabel + sample}
          </button>
        </div>
        {isPending ? (
          <p className="py-3 text-mute" role="status">
            Loading activity…
          </p>
        ) : (
          <Activity
            weeks={heat.weeks}
            monthLabels={heat.monthLabels}
            total={heat.total}
            longest={heat.longestStreak}
            current={heat.currentStreak}
            onOpenPage={openActivityPage}
          />
        )}
      </section>

      <SkyCard
        moonOnly
        sky={sky}
        hasLocation={located}
        onEdit={openLocation}
        onOpenMoon={() => setMoonOpen(true)}
      />
      <MoonDialog
        isOpen={moonOpen}
        onOpenChange={setMoonOpen}
        now={skyNow}
        location={moonLocation}
      />

      {features.feeds ? <FeedRiverPanel /> : null}
      <WordOfTheDayPanel date={localDateKey(now)} className="col-span-full" />
      {configuredBcl ? (
        <Section className="col-span-full" label="Brimley-Cocoon Line">
          <div
            data-testid="bcl-figure"
            className="text-[clamp(32px,5vw,52px)] leading-tight font-black tracking-[-0.04em]"
          >
            {formatBclDuration(configuredBcl.remainingSeconds)}
          </div>
          <div className="text-[15px] text-ink-2">
            {configuredBcl.remainingSeconds >= 0 ? "crosses" : "crossed"}{" "}
            {formatBclDate(configuredBcl.date)} · natal{" "}
            {configuredBcl.birthDate}
          </div>
        </Section>
      ) : null}
      <ReadingContinuesPanel />
    </div>
  );
}
