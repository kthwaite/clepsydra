import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";

const { parseHTML } = createRequire(import.meta.url)("linkedom") as {
	parseHTML: (markup: string) => { document: Document; window: Window };
};

async function openOptions(fetchStatus: typeof fetch) {
	vi.resetModules();
	vi.useFakeTimers();
	const { document, window } = parseHTML(
		readFileSync(new URL("./options.html", import.meta.url), "utf8"),
	);
	const settings = { server_url: "http://old.test", max_request_size_mb: 64 };
	const set = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("document", document);
	vi.stubGlobal("window", window);
	vi.stubGlobal("fetch", fetchStatus);
	vi.stubGlobal("browser", undefined);
	vi.stubGlobal("chrome", {
		runtime: {},
		storage: { sync: { get: async () => ({ settings }), set } },
	});
	// The entry point reads browser globals and binds this document on import.
	await import("./options");
	await vi.advanceTimersByTimeAsync(0);
	return {
		set,
		url: document.getElementById("server-url") as HTMLInputElement,
		save: document.getElementById("save-btn") as HTMLButtonElement,
		feedback: document.getElementById("saved-msg") as HTMLElement,
		status: document.getElementById("status-box") as HTMLElement,
	};
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("announces saved settings and reconnects using the saved server", async () => {
	const fetchStatus = vi
		.fn()
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce(
			Response.json({ blob_count: 12, total_size_bytes: 1572864 }),
		);
	const { set, url, save, feedback, status } = await openOptions(fetchStatus);
	expect(status.textContent).toMatch(/unreachable/i);
	url.value = "https://new.test/";
	save.click();
	await vi.advanceTimersByTimeAsync(0);
	expect(set).toHaveBeenCalledWith({
		settings: expect.objectContaining({
			server_url: "https://new.test",
			max_request_size_mb: 64,
		}),
	});
	expect(fetchStatus).toHaveBeenLastCalledWith(
		"https://new.test/api/vault/archive/status",
	);
	expect(status.textContent).toMatch(/Connected.*12 blobs, 1\.5 MB/);
	expect(feedback.textContent).toBe("Saved");
	await vi.advanceTimersByTimeAsync(2000);
	expect(feedback.textContent).toBe("");
});

it("does not overwrite a successful reconnect with a late failure", async () => {
	let rejectOld!: (error: Error) => void;
	const fetchStatus = vi
		.fn()
		.mockReturnValueOnce(
			new Promise((_, reject) => {
				rejectOld = reject;
			}),
		)
		.mockResolvedValueOnce(
			Response.json({ blob_count: 1, total_size_bytes: 0 }),
		);
	const { url, save, status } = await openOptions(fetchStatus);
	url.value = "https://new.test";
	save.click();
	await vi.advanceTimersByTimeAsync(0);
	rejectOld(new Error("offline"));
	await vi.advanceTimersByTimeAsync(0);
	expect(status.textContent).toMatch(/Connected/);
});

it("keeps failed settings available for retry without checking an unsaved URL", async () => {
	const fetchStatus = vi.fn().mockRejectedValue(new Error("offline"));
	const { url, set, save, feedback } = await openOptions(fetchStatus);
	set.mockRejectedValueOnce(new Error("quota exceeded"));
	url.value = "https://new.test";
	save.click();
	await vi.advanceTimersByTimeAsync(0);
	expect(fetchStatus).toHaveBeenCalledTimes(1);
	expect(feedback.textContent).toMatch(/could not save/i);
	expect(url.value).toBe("https://new.test");
	expect(save.disabled).toBe(false);
	save.click();
	await vi.advanceTimersByTimeAsync(0);
	expect(feedback.textContent).toBe("Saved");
});
