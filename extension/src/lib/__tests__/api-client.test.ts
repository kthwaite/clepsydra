import {
	type MockInstance,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	ArchiveConflictError,
	ArchiveError,
	ClepsydraClient,
} from "../api-client";
import type {
	ArchiveLookupResponse,
	ArchiveManifest,
	ArchiveResponse,
	ArchiveStatusResponse,
} from "../types";

const BASE_URL = "http://localhost:3000";

function makeManifest(
	overrides: Partial<ArchiveManifest> = {},
): ArchiveManifest {
	return {
		url: "https://example.com/article",
		domain: "example.com",
		title: "Test Article",
		captured_at: "2026-02-14T00:00:00Z",
		content_hash: "abc123",
		snapshot_html: "<html><body>Test</body></html>",
		markdown_body: "# Test\n\nHello world.",
		tags: ["test"],
		...overrides,
	};
}

describe("ClepsydraClient", () => {
	let client: ClepsydraClient;
	let fetchSpy: MockInstance;

	beforeEach(() => {
		client = new ClepsydraClient(BASE_URL);
		fetchSpy = vi.spyOn(globalThis, "fetch");
	});

	afterEach(() => {
		fetchSpy.mockRestore();
	});

	it("posts bookmark metadata and survives popup closure", async () => {
		const input = {
			url: "https://example.org/article",
			annotation: "Read later",
		};
		fetchSpy.mockResolvedValueOnce(
			Response.json({ path: "bookmarks/new.md" }, { status: 201 }),
		);
		expect(await client.createBookmark(input)).toBe("bookmarks/new.md");
		expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(
			`${BASE_URL}/api/vault/bookmarks`,
			{
				method: "POST",
				keepalive: true,
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(input),
			},
		);
	});

	describe("ingestArchive", () => {
		it("returns response on 201", async () => {
			const archiveResponse: ArchiveResponse = {
				page_id: "page-1",
				vault_path: "archive/example-com/test-article",
				blobs_stored: 2,
				blobs_deduped: 0,
				status: "created",
			};

			fetchSpy.mockResolvedValueOnce(
				new Response(JSON.stringify(archiveResponse), {
					status: 201,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const result = await client.ingestArchive(makeManifest());
			expect(result).toEqual(archiveResponse);
			expect(fetchSpy).toHaveBeenCalledWith(`${BASE_URL}/api/vault/archive`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(makeManifest()),
			});
		});

		it("returns response on 200 (duplicate)", async () => {
			const archiveResponse: ArchiveResponse = {
				page_id: "page-1",
				vault_path: "archive/example-com/test-article",
				blobs_stored: 0,
				blobs_deduped: 2,
				status: "already_exists",
			};

			fetchSpy.mockResolvedValueOnce(
				new Response(JSON.stringify(archiveResponse), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const result = await client.ingestArchive(makeManifest());
			expect(result).toEqual(archiveResponse);
		});

		it("throws ArchiveConflictError on 409", async () => {
			const conflictDetail = {
				message: "Content hash mismatch",
				existing_hash: "xyz789",
			};

			fetchSpy.mockResolvedValueOnce(
				new Response(JSON.stringify(conflictDetail), {
					status: 409,
					headers: { "Content-Type": "application/json" },
				}),
			);

			try {
				await client.ingestArchive(makeManifest());
				expect.unreachable("should have thrown");
			} catch (e) {
				expect(e).toBeInstanceOf(ArchiveConflictError);
				expect((e as ArchiveConflictError).detail).toEqual(conflictDetail);
				expect((e as ArchiveConflictError).message).toBe(
					"URL already archived with different content",
				);
			}
		});

		it("throws ArchiveError on other error status codes", async () => {
			fetchSpy.mockResolvedValueOnce(
				new Response("Internal Server Error", { status: 500 }),
			);

			try {
				await client.ingestArchive(makeManifest());
				expect.unreachable("should have thrown");
			} catch (e) {
				expect(e).toBeInstanceOf(ArchiveError);
				expect((e as ArchiveError).message).toBe(
					"Server returned 500: Internal Server Error",
				);
			}
		});
	});

	describe("lookupArchive", () => {
		it("fetches the lookup endpoint and returns the parsed body", async () => {
			const lookupResponse: ArchiveLookupResponse = {
				status: "active",
				page_id: "page-1",
				vault_path: "archive/example.com/x.md",
				captured_at: "2026-08-13T12:00:00Z",
			};

			fetchSpy.mockResolvedValueOnce(
				new Response(JSON.stringify(lookupResponse), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const result = await client.lookupArchive(
				"https://example.com/article?x=1",
			);
			expect(result).toEqual(lookupResponse);
			expect(fetchSpy).toHaveBeenCalledWith(
				`${BASE_URL}/api/vault/archive/lookup?url=${encodeURIComponent(
					"https://example.com/article?x=1",
				)}`,
			);
		});

		it("throws ArchiveError on non-OK status", async () => {
			fetchSpy.mockResolvedValueOnce(
				new Response("Bad Request", { status: 400 }),
			);

			try {
				await client.lookupArchive("not-a-url");
				expect.unreachable("should have thrown");
			} catch (e) {
				expect(e).toBeInstanceOf(ArchiveError);
				expect((e as ArchiveError).message).toBe("Lookup failed: 400");
			}
		});
	});

	describe("suggestTags", () => {
		it("fetches the tag suggestion endpoint and maps to tag names", async () => {
			fetchSpy.mockResolvedValueOnce(
				new Response(
					JSON.stringify([
						{ tag: "research", count: 5, computed_count: 1 },
						{ tag: "reading", count: 2, computed_count: 0 },
					]),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const result = await client.suggestTags("Res");

			expect(result).toEqual(["research", "reading"]);
			expect(fetchSpy).toHaveBeenCalledWith(
				`${BASE_URL}/api/vault/index/tags?q=res&limit=8`,
			);
		});

		it("resolves an empty array without fetching for an empty or whitespace query", async () => {
			const result = await client.suggestTags("   ");

			expect(result).toEqual([]);
			expect(fetchSpy).not.toHaveBeenCalled();
		});

		it("respects a custom limit", async () => {
			fetchSpy.mockResolvedValueOnce(
				new Response(JSON.stringify([]), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			await client.suggestTags("re", 3);

			expect(fetchSpy).toHaveBeenCalledWith(
				`${BASE_URL}/api/vault/index/tags?q=re&limit=3`,
			);
		});

		it("throws ArchiveError on non-OK status", async () => {
			fetchSpy.mockResolvedValueOnce(
				new Response("Bad Request", { status: 400 }),
			);

			try {
				await client.suggestTags("re");
				expect.unreachable("should have thrown");
			} catch (e) {
				expect(e).toBeInstanceOf(ArchiveError);
				expect((e as ArchiveError).message).toBe("Tag suggestions failed: 400");
			}
		});
	});

	describe("listTags", () => {
		it("fetches the full tag list and maps to {tag, count}", async () => {
			fetchSpy.mockResolvedValueOnce(
				new Response(
					JSON.stringify([
						{ tag: "rust", count: 12, computed_count: 4 },
						{ tag: "cooking", count: 9, computed_count: 0 },
					]),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const result = await client.listTags();

			expect(result).toEqual([
				{ tag: "rust", count: 12 },
				{ tag: "cooking", count: 9 },
			]);
			expect(fetchSpy).toHaveBeenCalledWith(`${BASE_URL}/api/vault/index/tags`);
		});

		it("throws ArchiveError on non-OK status", async () => {
			fetchSpy.mockResolvedValueOnce(
				new Response("Internal Server Error", { status: 500 }),
			);

			try {
				await client.listTags();
				expect.unreachable("should have thrown");
			} catch (e) {
				expect(e).toBeInstanceOf(ArchiveError);
				expect((e as ArchiveError).message).toBe("Tag list failed: 500");
			}
		});
	});

	describe("isReachable", () => {
		it("returns true when server responds", async () => {
			const statusResponse: ArchiveStatusResponse = {
				enabled: true,
				blob_count: 42,
				total_size_bytes: 1024000,
			};

			fetchSpy.mockResolvedValueOnce(
				new Response(JSON.stringify(statusResponse), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const result = await client.isReachable();
			expect(result).toBe(true);
		});

		it("returns false when server is down", async () => {
			fetchSpy.mockRejectedValueOnce(new TypeError("Failed to fetch"));

			const result = await client.isReachable();
			expect(result).toBe(false);
		});
	});
});
