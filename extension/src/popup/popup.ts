import { ClepsydraClient } from "#/lib/api-client";
import {
	type CapturePhase,
	type CaptureStatus,
	isInProgress,
} from "#/lib/badge";
import { currentMonthTag, normalizeCaptureTags } from "#/lib/capture-tags";
import { describeInjectionFailure, isRestrictedUrl } from "#/lib/injection";
import { pageUrl } from "#/lib/page-url";
import {
	type ArchiveLookupResponse,
	DEFAULT_SETTINGS,
	type ExtensionSettings,
} from "#/lib/types";
import { webext } from "#/lib/webext";
import {
	type PageSignals,
	suggestFromVaultTags,
	tokenizeSignals,
} from "#/popup/content-suggestions";
import { createTagPicker } from "#/popup/tag-picker";

const POLL_INTERVAL_MS = 250;
const STATUS_TRANSPORT_ERROR =
	"Capture status is temporarily unavailable. You can try Capture this page again.";

interface CaptureStatusResponse {
	status: CaptureStatus | null;
}

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
	const tabs = await webext.tabs.query({ active: true, currentWindow: true });
	return tabs[0];
}

function isStatusResponse(value: unknown): value is CaptureStatusResponse {
	return Boolean(value && typeof value === "object" && "status" in value);
}

async function requestCaptureStatus(
	tabId: number,
): Promise<CaptureStatus | null> {
	const response: unknown = await webext.runtime.sendMessage({
		type: "capture_status",
		tabId,
	});
	if (!isStatusResponse(response)) {
		throw new Error("The extension worker returned no capture status.");
	}
	return response.status;
}

async function requestCaptureStart(
	tabId: number,
	additionalTags: string[],
): Promise<CaptureStatus> {
	const response: unknown = await webext.runtime.sendMessage({
		type: "capture_start",
		tabId,
		additionalTags,
	});
	if (!isStatusResponse(response) || response.status === null) {
		throw new Error("The extension worker did not acknowledge the capture.");
	}
	return response.status;
}

/**
 * Percent for the determinate span; null renders the indeterminate slide.
 * "uploading" is deliberately indeterminate (decision 3) — the upload POST
 * can be the longest span for a large snapshot, and a frozen determinate bar
 * reads as stalled.
 */
function progressPercent(status: CaptureStatus): number | null {
	if (status.phase === "processing") {
		const { chunksReceived, chunksTotal } = status;
		if (
			chunksReceived === undefined ||
			chunksTotal === undefined ||
			chunksTotal <= 0
		) {
			return null;
		}
		return 15 + Math.round(65 * Math.min(1, chunksReceived / chunksTotal));
	}
	return null;
}

function formatCapturedDate(iso: string): string {
	const parsed = new Date(iso);
	return Number.isNaN(parsed.getTime()) ? iso : parsed.toLocaleDateString();
}

function statusTone(phase: CapturePhase): string {
	switch (phase) {
		case "capturing":
			return "reading";
		case "processing":
		case "uploading":
			return "processing";
		case "done":
		case "duplicate":
			return "success";
		case "conflict":
			return "conflict";
		case "error":
			return "error";
	}
}

/** `new URL(url).hostname`, mirroring the worker's own domain extraction. */
function extractDomainFromUrl(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return "unknown";
	}
}

async function collectPageSignals(
	tabId: number,
	fallbackTitle: string,
): Promise<PageSignals> {
	const fallback = { title: fallbackTitle, description: "", keywords: [] };
	const scripting = webext.scripting;
	if (!scripting?.executeScript) return fallback;
	try {
		const [result] = await scripting.executeScript({
			target: { tabId },
			func: () => ({
				title: document.title,
				description:
					document
						.querySelector('meta[name="description"]')
						?.getAttribute("content") ?? "",
				keywords: (
					document
						.querySelector('meta[name="keywords"]')
						?.getAttribute("content") ?? ""
				).split(","),
			}),
		});
		return (result?.result as PageSignals | undefined) ?? fallback;
	} catch {
		return fallback;
	}
}

function isBookmarkUrl(url: string | undefined): url is string {
	if (!url || !/^https?:\/\//i.test(url) || /\s/u.test(url)) return false;
	for (const char of url) {
		const code = char.charCodeAt(0);
		if (code < 32 || (code >= 127 && code <= 159)) return false;
	}
	try {
		const parsed = new URL(url);
		return Boolean(parsed.hostname && !parsed.username && !parsed.password);
	} catch {
		return false;
	}
}

function init(): void {
	const dot = document.getElementById("status-dot") as HTMLElement;
	const text = document.getElementById("status-text") as HTMLElement;
	const error = document.getElementById("error-msg") as HTMLElement;
	const button = document.getElementById("capture-btn") as HTMLButtonElement;
	const panel = document.getElementById("capture-status") as HTMLElement;
	const progressBar = document.getElementById(
		"capture-progress",
	) as HTMLElement;
	const progressFill = document.getElementById(
		"capture-progress-fill",
	) as HTMLElement;
	const link = document.getElementById("capture-link") as HTMLAnchorElement;
	const defaultTags = document.getElementById("default-tags") as HTMLElement;
	const additionalInput = document.getElementById(
		"additional-tags",
	) as HTMLInputElement;
	const selectedTags = document.getElementById("selected-tags") as HTMLElement;
	const tagSuggestions = document.getElementById(
		"tag-suggestions",
	) as HTMLElement;
	const optionsLink = document.getElementById(
		"options-link",
	) as HTMLAnchorElement;
	const capturedIndicator = document.getElementById(
		"captured-indicator",
	) as HTMLElement;
	const suggestedTags = document.getElementById(
		"suggested-tags",
	) as HTMLElement;

	const bookmark = document.getElementById("bookmark-btn") as HTMLButtonElement;
	const annotation = document.getElementById(
		"bookmark-annotation",
	) as HTMLTextAreaElement;
	const bookmarkStatus = document.getElementById(
		"bookmark-status",
	) as HTMLElement;
	const bookmarkLink = document.getElementById(
		"bookmark-link",
	) as HTMLAnchorElement;
	const suggest = document.getElementById(
		"suggest-from-page",
	) as HTMLButtonElement;
	let bookmarkTab: { id: number; url: string } | undefined;
	bookmark.disabled = true;
	let stopped = false;
	let startPending = false;
	let captureUiGeneration = 0;
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	let settings: ExtensionSettings = DEFAULT_SETTINGS;
	// Constructed synchronously so the picker's fetchSuggestions closure has
	// something to call immediately; reassigned once stored settings resolve
	// (see below), which is why this is a mutable `let` rather than `const`.
	let client = new ClepsydraClient(DEFAULT_SETTINGS.server_url);
	let suggestedTagPool: string[] = [];
	let suggestedChips: HTMLButtonElement[] = [];
	let captureActive = false;

	const refreshSuggestedTags = (): void => {
		const currentTags = new Set(picker.getTags());
		const visible = suggestedTagPool.filter((tag) => !currentTags.has(tag));
		suggestedTags.replaceChildren();
		suggestedChips = [];
		for (const tag of visible) {
			const chip = document.createElement("button") as HTMLButtonElement;
			chip.type = "button";
			chip.className = "tag tag-suggested";
			chip.textContent = tag;
			chip.setAttribute("aria-label", `Add tag ${tag}`);
			// The picker's add paths no-op while disabled, so the chip must not
			// present as clickable during a capture.
			chip.disabled = captureActive;
			chip.addEventListener("click", () => {
				// addTag triggers onTagsChanged, which already calls
				// refreshSuggestedTags — no need to call it again here.
				picker.addTag(tag);
			});
			suggestedTags.append(chip);
			suggestedChips.push(chip);
		}
		suggestedTags.hidden = visible.length === 0;
	};
	const renderSuggestedTags = (tags: string[]): void => {
		suggestedTagPool = tags;
		refreshSuggestedTags();
	};

	const picker = createTagPicker({
		input: additionalInput,
		chipList: selectedTags,
		suggestionList: tagSuggestions,
		fetchSuggestions: (query) => client.suggestTags(query),
		onTagsChanged: () => refreshSuggestedTags(),
	});

	const clearError = () => {
		error.textContent = "";
		error.style.display = "none";
	};
	const showError = (message: string) => {
		error.textContent = message;
		error.style.display = "block";
	};
	const renderDefaultTags = (tags: string[]) => {
		defaultTags.replaceChildren();
		if (tags.length === 0) {
			defaultTags.textContent = "None";
			return;
		}
		for (const tag of tags) {
			const chip = document.createElement("span");
			chip.className = "tag";
			chip.textContent = tag;
			defaultTags.append(chip);
		}
	};
	const renderProgress = (active: boolean, percent: number | null) => {
		progressBar.hidden = !active;
		if (!active) return;
		if (percent === null) {
			progressFill.classList.add("indeterminate");
			progressFill.style.width = "";
			progressBar.removeAttribute("aria-valuenow");
		} else {
			progressFill.classList.remove("indeterminate");
			progressFill.style.width = `${percent}%`;
			progressBar.setAttribute("aria-valuenow", String(percent));
		}
	};
	const renderPhase = (
		phase: CapturePhase,
		detail: string,
		percent: number | null = null,
	) => {
		const active = isInProgress(phase);
		panel.textContent = detail;
		panel.dataset.tone = statusTone(phase);
		panel.style.display = "block";
		button.disabled = active;
		picker.setDisabled(active);
		captureActive = active;
		for (const chip of suggestedChips) {
			chip.disabled = active;
		}
		// A prior terminal status's outcome link must not survive into whatever
		// phase renders next; renderStatus below re-shows it only once it has
		// confirmed the new status is itself terminal and has a vaultPath.
		link.hidden = true;
		renderProgress(active, percent);
	};
	const renderStatus = (status: CaptureStatus) => {
		if (isInProgress(status.phase)) {
			picker.setTags(status.additionalTags);
		} else {
			picker.setTags([]);
		}
		renderPhase(status.phase, status.detail, progressPercent(status));
		if (!isInProgress(status.phase) && status.vaultPath) {
			link.href = pageUrl(settings.server_url, status.vaultPath);
			link.hidden = false;
		} else {
			link.hidden = true;
		}
	};
	const renderCapturedIndicator = (lookup: ArchiveLookupResponse) => {
		if (lookup.status === "none") return;
		capturedIndicator.replaceChildren();
		if (lookup.status === "rubbish") {
			capturedIndicator.textContent =
				"A previous capture of this page is in the Rubbish Bin.";
			capturedIndicator.hidden = false;
			return;
		}
		const prefix = lookup.captured_at
			? `Captured ${formatCapturedDate(lookup.captured_at)} — `
			: "Captured previously — ";
		capturedIndicator.append(document.createTextNode(prefix));
		if (lookup.vault_path) {
			const view = document.createElement("a");
			view.textContent = "View";
			view.href = pageUrl(settings.server_url, lookup.vault_path);
			view.target = "_blank";
			view.setAttribute("rel", "noopener");
			capturedIndicator.append(view);
		}
		capturedIndicator.hidden = false;
	};
	const stopPolling = () => {
		stopped = true;
		if (pollTimer !== undefined) clearTimeout(pollTimer);
		pollTimer = undefined;
	};
	const showStatusTransportError = () => {
		showError(STATUS_TRANSPORT_ERROR);
		button.disabled = false;
		picker.setDisabled(false);
	};
	const showAbsentStatus = () => {
		clearError();
		renderPhase(
			"error",
			"No capture is currently running. You can try Capture this page again.",
		);
	};
	const schedulePoll = (tabId: number) => {
		if (stopped || pollTimer !== undefined) return;
		pollTimer = setTimeout(async () => {
			pollTimer = undefined;
			if (stopped) return;
			try {
				const status = await requestCaptureStatus(tabId);
				if (stopped) return;
				if (status === null) {
					showAbsentStatus();
					return;
				}
				clearError();
				renderStatus(status);
				if (isInProgress(status.phase)) schedulePoll(tabId);
			} catch {
				if (!stopped) showStatusTransportError();
			}
		}, POLL_INTERVAL_MS);
	};

	// All interaction and teardown hooks are installed before initialization can
	// wait on storage, tab lookup, worker rehydration, or server reachability.
	window.addEventListener("unload", () => {
		stopPolling();
		picker.destroy();
	});
	button.addEventListener("click", async () => {
		if (stopped || startPending || button.disabled) return;
		picker.commitInput();
		const additionalTags = picker.getTags();
		startPending = true;
		captureUiGeneration += 1;
		clearError();
		renderPhase("capturing", "Starting capture…");
		try {
			const target = await activeTab();
			if (stopped) return;
			if (target?.id === undefined) {
				renderPhase("error", "No active tab to capture.");
				return;
			}
			if (isRestrictedUrl(target.url)) {
				renderPhase("error", describeInjectionFailure(target.url));
				button.disabled = true;
				return;
			}

			renderPhase("capturing", "reading the page…");
			const status = await requestCaptureStart(target.id, additionalTags);
			if (stopped) return;
			renderStatus(status);
			if (isInProgress(status.phase)) schedulePoll(target.id);
		} catch (err) {
			if (stopped) return;
			const reason = err instanceof Error ? err.message : String(err);
			const punctuatedReason = /[.!?]$/.test(reason) ? reason : `${reason}.`;
			renderPhase(
				"error",
				`Capture could not start: ${punctuatedReason} Try again.`,
			);
		} finally {
			startPending = false;
		}
	});
	bookmark.addEventListener("click", async () => {
		if (!bookmarkTab || stopped || bookmark.disabled) return;
		bookmark.disabled = true;
		annotation.disabled = true;
		picker.commitInput();
		const tags = normalizeCaptureTags([
			...settings.default_tags,
			...picker.getTags(),
		]);
		const note = annotation.value;
		bookmarkStatus.dataset.tone = "";
		bookmarkStatus.textContent = "Saving bookmark…";
		try {
			const tab = await activeTab();
			if (stopped) return;
			if (
				tab?.id !== bookmarkTab.id ||
				tab.url !== bookmarkTab.url ||
				(tab.pendingUrl && tab.pendingUrl !== tab.url)
			) {
				bookmarkStatus.dataset.tone = "error";
				bookmarkStatus.textContent =
					"The tab changed. Reopen the popup to bookmark the current page.";
				return;
			}
			const path = await client.createBookmark({
				url: bookmarkTab.url,
				title: tab.title || undefined,
				annotation: note.trim() ? note : undefined,
				tags,
			});
			if (stopped) return;
			bookmarkLink.href = pageUrl(settings.server_url, path);
			bookmarkLink.hidden = false;
			bookmarkStatus.dataset.tone = "success";
			bookmarkStatus.textContent = "Bookmark saved.";
		} catch (err) {
			if (stopped) return;
			bookmarkStatus.dataset.tone = "error";
			bookmarkStatus.textContent = `Bookmark failed: ${err instanceof Error ? err.message : String(err)}. Try again.`;
			bookmark.disabled = false;
			annotation.disabled = false;
		}
	});
	optionsLink.addEventListener("click", (event) => {
		event?.preventDefault();
		webext.runtime.openOptionsPage();
	});

	void (async () => {
		const openingGeneration = captureUiGeneration;
		try {
			const stored = await webext.storage.sync.get("settings");
			if (stopped) return;
			const storedSettings =
				stored.settings &&
				typeof stored.settings === "object" &&
				!Array.isArray(stored.settings)
					? stored.settings
					: {};
			settings = { ...DEFAULT_SETTINGS, ...storedSettings };
			renderDefaultTags(normalizeCaptureTags(settings.default_tags));
		} catch {
			if (stopped) return;
			defaultTags.textContent = "Defaults unavailable";
		}
		client = new ClepsydraClient(settings.server_url);

		// Reachability is informational. It never gates capture interaction or
		// mutates capture feedback.
		void client
			.isReachable()
			.catch(() => false)
			.then((reachable) => {
				if (stopped) return;
				dot.classList.add(reachable ? "connected" : "disconnected");
				text.textContent = reachable
					? `Connected to ${settings.server_url}`
					: "Archive status unavailable";
			});

		const tab = await activeTab().catch(() => undefined);
		if (stopped) return;
		if (
			tab?.id !== undefined &&
			isBookmarkUrl(tab.url) &&
			!isRestrictedUrl(tab.url)
		) {
			bookmarkTab = { id: tab.id, url: tab.url };
			bookmark.disabled = false;
		} else {
			bookmarkStatus.textContent =
				"Open an unrestricted HTTP or HTTPS page without credentials to bookmark it.";
		}
		if (captureUiGeneration !== openingGeneration) return;
		if (isRestrictedUrl(tab?.url)) {
			button.disabled = true;
			showError(describeInjectionFailure(tab?.url));
			return;
		}
		if (tab?.id === undefined) return;

		if (isBookmarkUrl(tab.url)) {
			void client
				.lookupArchive(tab.url)
				.then((lookup) => {
					if (stopped || captureUiGeneration !== openingGeneration) return;
					renderCapturedIndicator(lookup);
				})
				.catch(() => {
					// The indicator is best-effort; capture stays available.
				});

			const tabId = tab.id;
			const tabUrl = tab.url;
			suggest.hidden = false;
			suggest.addEventListener("click", async () => {
				if (stopped || suggest.disabled) return;
				const generation = captureUiGeneration;
				suggest.disabled = true;
				try {
					const current = await activeTab();
					if (stopped || current?.id !== tabId || current.url !== tabUrl)
						return;
					const [signals, vaultTags] = await Promise.all([
						collectPageSignals(tabId, tab.title ?? ""),
						client.listTags(),
					]);
					if (stopped || captureUiGeneration !== generation) return;
					const implicit = new Set(
						normalizeCaptureTags([
							"archive",
							extractDomainFromUrl(tabUrl),
							currentMonthTag(),
							...settings.default_tags,
						]),
					);
					renderSuggestedTags(
						suggestFromVaultTags(
							tokenizeSignals(signals),
							vaultTags,
							new Set([...implicit, ...picker.getTags()]),
						),
					);
				} catch {
					// Suggestions are best-effort; capture stays available.
				} finally {
					if (!stopped) suggest.disabled = false;
				}
			});
		}

		try {
			const status = await requestCaptureStatus(tab.id);
			if (
				stopped ||
				captureUiGeneration !== openingGeneration ||
				status === null
			) {
				return;
			}
			clearError();
			renderStatus(status);
			if (isInProgress(status.phase)) schedulePoll(tab.id);
		} catch {
			if (!stopped && captureUiGeneration === openingGeneration) {
				showStatusTransportError();
			}
		}
	})();
}

init();
