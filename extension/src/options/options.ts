import { ClepsydraClient } from "#/lib/api-client";
import type { ExtensionSettings } from "#/lib/types";
import { DEFAULT_SETTINGS } from "#/lib/types";
import { webext } from "#/lib/webext";

function input(id: string): HTMLInputElement {
	return document.getElementById(id) as HTMLInputElement;
}

function element(id: string): HTMLElement {
	return document.getElementById(id) as HTMLElement;
}

/** Read a positive integer field, falling back to the default when unusable. */
function positiveNumber(id: string, fallback: number): number {
	const value = Number.parseInt(input(id).value, 10);
	return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function init() {
	const save = element("save-btn") as HTMLButtonElement;
	const savedMsg = element("saved-msg");
	let clearSaved: number | undefined;
	let stored: { settings?: Partial<ExtensionSettings> };
	try {
		stored = await webext.storage.sync.get("settings");
	} catch {
		const status = element("status-box");
		status.dataset.tone = "error";
		status.textContent = "Could not load settings. Reload this page to retry.";
		return;
	}
	const settings: ExtensionSettings = {
		...DEFAULT_SETTINGS,
		...stored.settings,
	};

	// Populate form
	input("server-url").value = settings.server_url;
	input("default-tags").value = settings.default_tags.join(", ");
	input("notify-success").checked = settings.notify_on_success;
	input("notify-duplicate").checked = settings.notify_on_duplicate;
	input("max-blob-mb").value = String(settings.max_blob_size_mb);

	save.disabled = false;
	save.addEventListener("click", async () => {
		const newSettings: ExtensionSettings = {
			// max_request_size_mb has no form field to read any more (see the
			// comment on ExtensionSettings), so the loaded value carries forward
			// unchanged; the fields below override what the form does edit.
			...settings,
			server_url: input("server-url").value.replace(/\/$/, ""),
			default_tags: input("default-tags")
				.value.split(",")
				.map((t) => t.trim())
				.filter(Boolean),
			notify_on_success: input("notify-success").checked,
			notify_on_duplicate: input("notify-duplicate").checked,
			max_blob_size_mb: positiveNumber(
				"max-blob-mb",
				DEFAULT_SETTINGS.max_blob_size_mb,
			),
		};

		save.disabled = true;
		window.clearTimeout(clearSaved);
		savedMsg.dataset.tone = "";
		savedMsg.textContent = "Saving…";
		try {
			await webext.storage.sync.set({ settings: newSettings });
		} catch {
			savedMsg.dataset.tone = "error";
			savedMsg.textContent = "Could not save settings. Try again.";
			return;
		} finally {
			save.disabled = false;
		}

		savedMsg.dataset.tone = "ok";
		savedMsg.textContent = "Saved";
		clearSaved = window.setTimeout(() => {
			savedMsg.dataset.tone = "";
			savedMsg.textContent = "";
		}, 2000);

		void checkStatus(newSettings.server_url);
	});

	void checkStatus(settings.server_url);
}

let statusGeneration = 0;

async function checkStatus(serverUrl: string) {
	const generation = ++statusGeneration;
	const statusBox = element("status-box");
	statusBox.dataset.tone = "";
	statusBox.textContent = "Checking…";
	const client = new ClepsydraClient(serverUrl);
	const status = await client.getStatus().catch(() => null);
	if (generation !== statusGeneration) return;
	if (!status) {
		statusBox.textContent = "Server unreachable. Check the URL and save again.";
		statusBox.dataset.tone = "error";
		return;
	}
	const { blob_count: count, total_size_bytes: bytes } = status;
	const size = (bytes / 1024 / 1024).toFixed(1);
	statusBox.textContent = `Connected — ${count} ${count === 1 ? "blob" : "blobs"}, ${size} MB`;
	statusBox.dataset.tone = "ok";
}

init();
