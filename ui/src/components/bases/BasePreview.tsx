import { useEffect, useRef, useState } from "react";
import type {
  BaseDetailResponse,
  BasePreviewResponse,
  QueryOutput,
} from "#/api/bases";
import { usePreviewBase } from "#/api/bases";
import { formatApiError } from "#/api/error";
import { Button } from "#/components/ui/button";
import { BaseTableView } from "./BaseTableView";
import { readOnlyModel } from "./base-table-model";
import { DefinitionSectionHeading } from "./DefinitionHeader";
import { type BaseDraft, knownViewLayout, toWire } from "./definition-model";
import { diagnosticRows } from "./diagnostic-rows";

const MEMBERSHIP_SCOPE = "__membership__";

interface BasePreviewProps {
  draft: BaseDraft;
  selectedViewId?: string;
  onDiagnosticFocus?(path: string): void;
}

function returnedRows(output: QueryOutput) {
  if (output.shape === "flat") return output.rows.length;
  return output.groups.reduce((total, group) => total + group.rows.length, 0);
}

export function BasePreview({
  draft,
  selectedViewId,
  onDiagnosticFocus,
}: BasePreviewProps) {
  const { mutateAsync: preview } = usePreviewBase();
  const [scope, setScope] = useState(selectedViewId ?? MEMBERSHIP_SCOPE);
  const [response, setResponse] = useState<BasePreviewResponse>();
  const [networkError, setNetworkError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const requestId = useRef(0);
  const selectedView = draft.views.find((view) => view.id === selectedViewId);
  const previewView =
    scope === MEMBERSHIP_SCOPE
      ? undefined
      : (draft.views.find((view) => view.id === scope) ?? selectedView);

  useEffect(() => {
    if (scope !== MEMBERSHIP_SCOPE && selectedViewId) setScope(selectedViewId);
  }, [selectedViewId, scope]);

  useEffect(() => {
    const id = ++requestId.current;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setNetworkError(undefined);
      try {
        const next = await preview({
          body: {
            definition: toWire(draft),
            view: previewView?.name,
            limit: 100,
            offset: 0,
          },
        });
        if (id === requestId.current) setResponse(next);
      } catch (error) {
        if (id === requestId.current) {
          setResponse(undefined);
          setNetworkError(
            formatApiError(error, "Base preview could not be loaded."),
          );
        }
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, preview, previewView?.name]);

  const output = response?.output ?? undefined;
  const flatEmpty = output?.shape === "flat" && output.total === 0;
  const groupedEmpty =
    output?.shape === "grouped" && output.groups.length === 0;
  const empty = flatEmpty || groupedEmpty;
  const diagnostics = response?.diagnostics ?? [];
  const errorMessages = [
    ...diagnostics.map((diagnostic) => diagnostic.message),
    ...(response?.evaluation_error ? [response.evaluation_error] : []),
    ...(networkError ? [networkError] : []),
  ];

  let resultStatus: string | undefined;
  if (output?.shape === "flat" && output.total > 0) {
    resultStatus = `Showing ${output.rows.length} of ${output.total} results${output.total > 100 ? "; preview capped at 100" : ""}.`;
  } else if (output?.shape === "grouped" && output.groups.length > 0) {
    const rows = returnedRows(output);
    resultStatus = `${output.groups.length} group${output.groups.length === 1 ? "" : "s"}; ${rows} preview row${rows === 1 ? "" : "s"}. Group headings show real totals even when rows are capped.`;
  }

  const wire = toWire(draft);
  const displayView = previewView ?? {
    name: "Base membership",
    layout: "table" as const,
    columns: ["title"],
    sort: [],
    aggregates: [],
  };
  const displayDefinition: BaseDetailResponse = {
    slug: "preview",
    revision: "preview",
    diagnostics: [],
    member_creation: [],
    ...wire,
    properties: wire.properties,
    views: [displayView],
  };

  return (
    <section aria-labelledby="base-preview-heading" className="mt-10">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <DefinitionSectionHeading
            id="base-preview-heading"
            title="Live preview"
            description="Evaluates the unsaved definition after a short pause. Preview failures never prevent saving the draft."
          />
        </div>
        <fieldset className="flex flex-wrap gap-4">
          <legend className="sr-only">Preview scope</legend>
          <label className="flex items-center gap-2 text-[13.5px] text-ink">
            <input
              type="radio"
              name="preview-scope"
              className="accent-accent"
              checked={scope === MEMBERSHIP_SCOPE}
              onChange={() => setScope(MEMBERSHIP_SCOPE)}
            />
            Base membership
          </label>
          {selectedView ? (
            <label className="flex items-center gap-2 text-[13.5px] text-ink">
              <input
                type="radio"
                name="preview-scope"
                className="accent-accent"
                checked={scope !== MEMBERSHIP_SCOPE}
                onChange={() => setScope(selectedView.id)}
              />
              Selected view
            </label>
          ) : null}
        </fieldset>
      </div>

      <div className="mt-4 ml-[17px]">
        <div aria-live="polite" aria-atomic="true" className="min-h-5">
          {loading ? (
            <p role="status" className="text-[13px] text-mute">
              Loading preview…
            </p>
          ) : resultStatus ? (
            <p className="text-[13px] text-mute tabular-nums">{resultStatus}</p>
          ) : empty ? (
            <p className="text-[14px] text-mute">
              No pages match this preview. Adjust membership or the selected
              view’s additional filter.
            </p>
          ) : (
            <p className="text-[13px] text-mute">
              Preview updates after 250 ms.
            </p>
          )}
        </div>

        {errorMessages.length > 0 ? (
          <div
            role="alert"
            className="mt-3 rounded-xl bg-sink px-4 py-3 text-[13.5px] text-hot"
          >
            <p className="font-medium">
              Preview could not be evaluated cleanly.
            </p>
            <ul className="mt-2 grid gap-1">
              {diagnosticRows(diagnostics).map(({ diagnostic, key }) => (
                <li key={key}>
                  {diagnostic.path && onDiagnosticFocus ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-auto min-h-8 text-left text-hot"
                      onPress={() =>
                        onDiagnosticFocus(diagnostic.path as string)
                      }
                    >
                      {diagnostic.message}
                    </Button>
                  ) : (
                    diagnostic.message
                  )}
                </li>
              ))}
              {response?.evaluation_error ? (
                <li>{response.evaluation_error}</li>
              ) : null}
              {networkError ? <li>{networkError}</li> : null}
            </ul>
          </div>
        ) : null}

        {previewView && !knownViewLayout(previewView.layout) ? (
          <p className="mt-4 text-mute">This view requires a newer client.</p>
        ) : !loading &&
          output &&
          (!empty || previewView?.layout === "board") &&
          errorMessages.length === 0 ? (
          <div className="mt-4 overflow-x-auto">
            <BaseTableView
              model={readOnlyModel({
                definition: displayDefinition,
                activeView: displayView.name,
                output,
              })}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
