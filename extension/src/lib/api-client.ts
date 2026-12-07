import type {
	ArchiveLookupResponse,
	ArchiveManifest,
	ArchiveResponse,
	ArchiveStatusResponse,
} from "./types";

export class ClepsydraClient {
	constructor(private baseUrl: string) {}

	async createBookmark(input: {
		url: string;
		title?: string;
		annotation?: string;
		tags?: string[];
	}): Promise<string> {
		const body = JSON.stringify(input);
		const response = await fetch(`${this.baseUrl}/api/vault/bookmarks`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body,
			// Small saves survive closing the popup. Fetch rejects keepalive bodies
			// over 64 KiB; a UTF-16 code unit uses at most three UTF-8 bytes.
			keepalive: body.length <= (64 * 1024) / 3,
		});
		if (!response.ok) {
			throw new Error(
				`Server returned ${response.status}: ${await response.text()}`,
			);
		}
		const page = await response.json();
		if (typeof page?.path !== "string" || !page.path) {
			throw new Error("Server returned no Folio path.");
		}
		return page.path;
	}

	async ingestArchive(manifest: ArchiveManifest): Promise<ArchiveResponse> {
		const res = await fetch(`${this.baseUrl}/api/vault/archive`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(manifest),
		});

		if (res.status === 200 || res.status === 201) {
			return res.json();
		}
		if (res.status === 409) {
			const body = await res.json();
			throw new ArchiveConflictError(body);
		}
		throw new ArchiveError(
			`Server returned ${res.status}: ${await res.text()}`,
		);
	}

	async getStatus(): Promise<ArchiveStatusResponse> {
		const res = await fetch(`${this.baseUrl}/api/vault/archive/status`);
		if (!res.ok) {
			throw new ArchiveError(`Status check failed: ${res.status}`);
		}
		return res.json();
	}

	async lookupArchive(url: string): Promise<ArchiveLookupResponse> {
		const res = await fetch(
			`${this.baseUrl}/api/vault/archive/lookup?url=${encodeURIComponent(url)}`,
		);
		if (!res.ok) {
			throw new ArchiveError(`Lookup failed: ${res.status}`);
		}
		return res.json();
	}

	async suggestTags(query: string, limit = 8): Promise<string[]> {
		const q = query.trim().toLowerCase();
		if (q === "") return [];
		const res = await fetch(
			`${this.baseUrl}/api/vault/index/tags?q=${encodeURIComponent(q)}&limit=${limit}`,
		);
		if (!res.ok) {
			throw new ArchiveError(`Tag suggestions failed: ${res.status}`);
		}
		const tags: { tag: string }[] = await res.json();
		return tags.map((entry) => entry.tag);
	}

	async listTags(): Promise<{ tag: string; count: number }[]> {
		const res = await fetch(`${this.baseUrl}/api/vault/index/tags`);
		if (!res.ok) {
			throw new ArchiveError(`Tag list failed: ${res.status}`);
		}
		const tags: { tag: string; count: number }[] = await res.json();
		return tags.map(({ tag, count }) => ({ tag, count }));
	}

	async isReachable(): Promise<boolean> {
		try {
			await this.getStatus();
			return true;
		} catch {
			return false;
		}
	}
}

export class ArchiveError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ArchiveError";
	}
}

export class ArchiveConflictError extends ArchiveError {
	constructor(public detail: unknown) {
		super("URL already archived with different content");
		this.name = "ArchiveConflictError";
	}
}
