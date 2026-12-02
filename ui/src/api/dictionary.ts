import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { fetchClient } from "./client";
import { formatApiError, isApiError } from "./error";
import { queryKeys } from "./keys";
import type { components } from "./schema";

export type DictionaryInstallState =
  components["schemas"]["DictionaryInstallStateDto"];
export type DictionaryStatus =
  components["schemas"]["DictionaryStatusResponse"];
export type DictionaryEntry = components["schemas"]["DictionaryEntryDto"];
export type DictionaryEntrySummary =
  components["schemas"]["DictionaryEntrySummaryDto"];
export type ParsedHomograph = components["schemas"]["ParsedHomographDto"];
export type ParsedSense = components["schemas"]["ParsedSenseDto"];
export type ParsedSubSense = components["schemas"]["ParsedSubSenseDto"];
export type ParsedQuote = components["schemas"]["ParsedQuoteDto"];
export type MatchKind = components["schemas"]["MatchKindDto"];
export type LookupResponse = components["schemas"]["LookupResponse"];
export type WotdBand = components["schemas"]["WotdBandDto"];
export type WotdResponse = components["schemas"]["WotdResponse"];
export type RandomWordResponse = components["schemas"]["RandomWordResponse"];
export type SearchMode = components["schemas"]["SearchModeDto"];
export type SearchResponse = components["schemas"]["SearchResponse"];
export type LetterCount = components["schemas"]["LetterCountDto"];
export type BrowseResponse = components["schemas"]["BrowseResponse"];

/** Error raised when the dictionary database is not yet installed (HTTP 503). */
export class DictionaryNotInstalledError extends Error {
  readonly status = 503;
  readonly code = "not_installed";

  constructor(message = "Webster's 1913 dictionary is not installed.") {
    super(message);
    this.name = "DictionaryNotInstalledError";
  }
}

/** Error raised when a headword/lemma lookup misses (HTTP 404), carrying spelling suggestions. */
export class LookupNotFoundError extends Error {
  readonly status = 404;
  readonly word: string;
  readonly suggestions: string[];

  constructor(word: string, suggestions: string[], message?: string) {
    super(message ?? `No dictionary entry found for "${word}".`);
    this.name = "LookupNotFoundError";
    this.word = word;
    this.suggestions = suggestions;
  }
}

function extractSuggestions(detail: unknown): string[] {
  if (
    typeof detail !== "object" ||
    detail === null ||
    !("suggestions" in detail)
  ) {
    return [];
  }
  const raw = detail.suggestions;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function throwDictionaryError(
  error: unknown,
  status: number,
  fallback: string,
): never {
  if (status === 503) {
    throw new DictionaryNotInstalledError(formatApiError(error, fallback));
  }
  throw new Error(formatApiError(error, fallback));
}

function shouldRetryDictionaryQuery(
  failureCount: number,
  error: unknown,
): boolean {
  if (
    error instanceof DictionaryNotInstalledError ||
    error instanceof LookupNotFoundError
  ) {
    return false;
  }
  return failureCount < 3;
}

/** Query dictionary installation status, polling every 600ms while installing. */
export function useDictionaryStatus() {
  const queryClient = useQueryClient();
  const prevStateRef = useRef<DictionaryInstallState | undefined>(undefined);

  const query = useQuery({
    queryKey: queryKeys.dictionary.status,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await fetchClient.GET(
        "/api/dictionary/status",
        { signal, cache: "no-store" },
      );
      if (!data) {
        throw new Error(
          formatApiError(
            error,
            `Could not load dictionary status (${response.status}).`,
          ),
        );
      }
      return data;
    },
    refetchInterval: (q) =>
      q.state.data?.state === "installing" ? 600 : false,
    throwOnError: false,
  });

  useEffect(() => {
    const currentState = query.data?.state;
    if (prevStateRef.current === "installing" && currentState === "ready") {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.dictionary.all,
      });
    }
    if (currentState !== undefined) {
      prevStateRef.current = currentState;
    }
  }, [query.data?.state, queryClient]);

  return query;
}

export type InstallDictionaryVariables = { force?: boolean };

/** Trigger dictionary download/indexing and refresh dictionary status. */
export function useInstallDictionary() {
  const queryClient = useQueryClient();
  return useMutation<
    DictionaryStatus,
    Error,
    // biome-ignore lint/suspicious/noConfusingVoidType: TanStack Query v5 requires void in TVariables so mutate() can be called with zero arguments.
    InstallDictionaryVariables | void
  >({
    mutationFn: async (variables) => {
      const force =
        typeof variables === "object" &&
        variables !== null &&
        "force" in variables &&
        typeof variables.force === "boolean"
          ? variables.force
          : false;
      const { data, error, response } = await fetchClient.POST(
        "/api/dictionary/install",
        { body: { force } },
      );
      if (error || !data) {
        throw new Error(
          formatApiError(
            error,
            `Could not start dictionary installation (${response.status}).`,
          ),
        );
      }
      return data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.dictionary.status, data);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.dictionary.status,
      });
    },
  });
}

/** Fetch the deterministic Word of the Day for `date` (or UTC today when omitted). */
export function useWordOfTheDay(date?: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.dictionary.wotd(date ?? "today"),
    queryFn: async ({ signal }) => {
      const { data, error, response } = await fetchClient.GET(
        "/api/dictionary/wotd",
        {
          ...(date ? { params: { query: { date } } } : {}),
          signal,
        },
      );
      if (error || !data) {
        throwDictionaryError(
          error,
          response.status,
          "Could not load Word of the Day.",
        );
      }
      return data;
    },
    staleTime: 60 * 60 * 1000,
    enabled,
    retry: shouldRetryDictionaryQuery,
    throwOnError: false,
  });
}

/** Look up a dictionary entry by headword, alias, or inflected form. */
export function useDictionaryEntry(word: string, enabled = true) {
  const normalizedWord = word.trim();
  return useQuery({
    queryKey: queryKeys.dictionary.entry(normalizedWord),
    queryFn: async ({ signal }) => {
      const { data, error, response } = await fetchClient.GET(
        "/api/dictionary/entries/{word}",
        {
          params: { path: { word: normalizedWord } },
          signal,
        },
      );
      if (response.status === 404) {
        const suggestions = isApiError(error)
          ? extractSuggestions(error.detail)
          : [];
        throw new LookupNotFoundError(
          normalizedWord,
          suggestions,
          formatApiError(
            error,
            `Dictionary entry not found: ${normalizedWord}`,
          ),
        );
      }
      if (error || !data) {
        throwDictionaryError(
          error,
          response.status,
          `Could not load dictionary entry for "${normalizedWord}".`,
        );
      }
      return data;
    },
    staleTime: Number.POSITIVE_INFINITY,
    enabled: enabled && normalizedWord.length > 0,
    retry: shouldRetryDictionaryQuery,
    throwOnError: false,
  });
}

/** Search dictionary entries by headword prefix or FTS5 full-text query. */
export function useDictionarySearch(
  q: string,
  mode: SearchMode = "headword",
  limit = 30,
  enabled = true,
  offset = 0,
) {
  const trimmed = q.trim();
  return useQuery({
    queryKey: queryKeys.dictionary.search(trimmed, mode, limit, offset),
    queryFn: async ({ signal }) => {
      const { data, error, response } = await fetchClient.GET(
        "/api/dictionary/search",
        {
          params: {
            query: {
              q: trimmed,
              mode,
              limit,
              offset,
            },
          },
          signal,
        },
      );
      if (error || !data) {
        throwDictionaryError(
          error,
          response.status,
          "Could not search the dictionary.",
        );
      }
      return data;
    },
    enabled: enabled && trimmed.length > 0,
    retry: shouldRetryDictionaryQuery,
    throwOnError: false,
  });
}

/** Browse dictionary entries alphabetically by bucket letter and optional cursor. */
export function useDictionaryBrowse(
  letter = "A",
  after: string | null = null,
  limit = 50,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.dictionary.browse(letter, after, limit),
    queryFn: async ({ signal }) => {
      const { data, error, response } = await fetchClient.GET(
        "/api/dictionary/browse",
        {
          params: {
            query: {
              letter,
              ...(after ? { after } : {}),
              limit,
            },
          },
          signal,
        },
      );
      if (error || !data) {
        throwDictionaryError(
          error,
          response.status,
          "Could not browse the dictionary.",
        );
      }
      return data;
    },
    enabled: enabled && letter.length > 0,
    retry: shouldRetryDictionaryQuery,
    throwOnError: false,
  });
}

/** Imperatively fetch a random curated entry from the WOTD pool. */
export async function fetchRandomWord(
  signal?: AbortSignal,
): Promise<RandomWordResponse> {
  const { data, error, response } = await fetchClient.GET(
    "/api/dictionary/random",
    { signal, cache: "no-store" },
  );
  if (error || !data) {
    throwDictionaryError(
      error,
      response.status,
      "Could not fetch a random word.",
    );
  }
  return data;
}
