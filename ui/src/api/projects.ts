import { queryClient } from "#/lib/queryClient";
import { fetchClient } from "./client";
import { invalidatePageStructure } from "./keys";

/** Resolve against live declarations under the server's creation lock, not
 * just the picker's possibly stale page list. Returns the durable spelling. */
export async function ensureProject(slug: string): Promise<string> {
  const { data, error } = await fetchClient.POST("/api/vault/projects", {
    body: { slug },
  });
  if (error) throw error;
  invalidatePageStructure(queryClient);
  return data.slug;
}
