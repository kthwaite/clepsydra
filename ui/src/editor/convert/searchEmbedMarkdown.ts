import type { Code, RootContent } from "mdast";
import { rawFence, readFence } from "./rawFence";
import { parse, stringify } from "smol-toml";
import type { SearchEmbedElement } from "#/editor/schema/types";

export interface SearchEmbedConfig {
  query: string;
  limit?: number;
}

export function searchConfigError(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "Search configuration must be a TOML table.";
  }
  const config = value as Record<string, unknown>;
  const unknown = Object.keys(config).find(
    (key) => key !== "query" && key !== "limit",
  );
  if (unknown) return `Unknown search option: ${unknown}.`;
  if (typeof config.query !== "string" || !config.query.trim()) {
    return "Query must be a nonblank string.";
  }
  if (
    config.limit !== undefined &&
    (typeof config.limit !== "number" ||
      !Number.isInteger(config.limit) ||
      config.limit < 1 ||
      config.limit > 200)
  ) {
    return "Limit must be an integer from 1 to 200.";
  }
  return undefined;
}

export function parseSearchConfig(
  source: string,
):
  | { config: SearchEmbedConfig; error?: never }
  | { error: string; config?: never } {
  try {
    const value = parse(source);
    const error = searchConfigError(value);
    if (error) return { error };
    return { config: value as unknown as SearchEmbedConfig };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export function searchEmbedFromCode(
  node: Code,
  source: string,
): SearchEmbedElement | undefined {
  if (node.lang !== "search") return undefined;
  const { rawBlock } = readFence(node, source);
  const parsed = parseSearchConfig(node.value);
  const error =
    node.meta != null ? "Unknown search fence metadata." : parsed.error;
  if (error || !parsed.config) {
    return {
      type: "search-embed",
      status: "invalid",
      rawBlock,
      source: node.value,
      parseError: error ?? "Invalid search configuration.",
      children: [{ text: "" }],
    };
  }
  return {
    type: "search-embed",
    status: "configured",
    ...parsed.config,
    rawBlock,
    children: [{ text: "" }],
  };
}

export function searchEmbedToMdast(node: SearchEmbedElement): RootContent {
  let rawBlock = "```search\n```\n";
  if (
    node.status === "invalid" ||
    (node.status === "configured" && node.rawBlock !== undefined)
  ) {
    rawBlock = node.rawBlock ?? rawBlock;
  } else if (node.status === "configured") {
    const body = stringify({
      query: node.query,
      ...(node.limit === undefined ? {} : { limit: node.limit }),
    });
    const longest = Math.max(
      2,
      ...Array.from(body.matchAll(/`+/g), (match) => match[0].length),
    );
    const fence = "`".repeat(longest + 1);
    rawBlock = `${fence}search\n${body.trimEnd()}\n${fence}\n`;
  }
  return rawFence(rawBlock);
}
