import { createRootRoute, HeadContent, Outlet } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useEffect, useRef } from "react";
import { CodexFrame } from "#/components/codex/CodexFrame";
// Static on purpose: a lazy chunk makes the first ⌘K show a loading screen.
import { CommandPalette } from "#/components/codex/CommandPalette";
import { LinkPreviewLayer } from "#/components/codex/LinkPreviewLayer";
import { ReadingProgressProvider } from "#/components/codex/ReadingProgressContext";
import { FeatureFlagsProvider } from "#/components/FeatureFlagsProvider";
import { NotFoundPage } from "#/components/FeatureGate";
import { RouteError } from "#/components/RouteError";
import { Toaster } from "#/components/ui/Toaster";
import { GlobalShortcuts } from "#/hooks/useGlobalShortcuts";
import { useVaultEvents } from "#/hooks/useVaultEvents";
import { useOfflineSync } from "#/offline/useOfflineSync";
import { usePreviewStore } from "#/store/preview";
import { useUiStore } from "#/store/ui";

export { NotFoundPage };

const SettingsModal = lazy(() =>
  import("#/components/SettingsModal").then((module) => ({
    default: module.SettingsModal,
  })),
);
const InscribeModal = lazy(() =>
  import("#/components/codex/InscribeModal").then((module) => ({
    default: module.InscribeModal,
  })),
);
const SavedQuiresDialog = lazy(() =>
  import("#/components/codex/SavedQuiresDialog").then((module) => ({
    default: module.SavedQuiresDialog,
  })),
);
const CaptureAsideModal = lazy(() =>
  import("#/components/codex/CaptureAsideModal").then((module) => ({
    default: module.CaptureAsideModal,
  })),
);
const BookImportModal = lazy(() =>
  import("#/components/books/BookImportModal").then((module) => ({
    default: module.BookImportModal,
  })),
);
const SkyModal = lazy(() =>
  import("#/components/codex/SkyModal").then((module) => ({
    default: module.SkyModal,
  })),
);
const LocationModal = lazy(() =>
  import("#/components/codex/LocationModal").then((module) => ({
    default: module.LocationModal,
  })),
);
const ShortcutHelpModal = lazy(() =>
  import("#/components/codex/ShortcutHelpModal").then((module) => ({
    default: module.ShortcutHelpModal,
  })),
);
const DictionaryModal = lazy(() =>
  import("#/components/dictionary/DictionaryModal").then((module) => ({
    default: module.DictionaryModal,
  })),
);
const BootSequence = lazy(() =>
  import("#/components/codex/BootSequence").then((module) => ({
    default: module.BootSequence,
  })),
);

export function GlobalOverlays() {
  const searchOpen = useUiStore((state) => state.isSearchOpen);
  const settingsOpen = useUiStore((state) => state.isSettingsOpen);
  const inscribeOpen = useUiStore((state) => state.isInscribeOpen);
  const captureOpen = useUiStore((state) => state.isCaptureAsideOpen);
  const bookImportOpen = useUiStore((state) => state.isBookImportOpen);
  const locationOpen = useUiStore((state) => state.isLocationOpen);
  const skyOpen = useUiStore((state) => state.isSkyOpen);
  const shortcutHelpOpen = useUiStore((state) => state.isShortcutHelpOpen);
  const booting = useUiStore((state) => state.isBooting);
  const savedQuireDialog = useUiStore((state) => state.savedQuireDialog);
  const dictionaryDialog = useUiStore((state) => state.dictionaryDialog);
  const closeSavedQuires = useUiStore((state) => state.closeSavedQuires);
  const closeDictionary = useUiStore((state) => state.closeDictionary);
  const closeSettings = useUiStore((state) => state.closeSettings);
  const closeInscribe = useUiStore((state) => state.closeInscribe);
  const closeCaptureAside = useUiStore((state) => state.closeCaptureAside);
  const closeBookImport = useUiStore((state) => state.closeBookImport);
  const closeLocation = useUiStore((state) => state.closeLocation);
  const closeSky = useUiStore((state) => state.closeSky);
  const closeShortcutHelp = useUiStore((state) => state.closeShortcutHelp);
  const endBoot = useUiStore((state) => state.endBoot);
  const hasPreviews = usePreviewStore((state) => state.windows.length > 0);

  return (
    <>
      {searchOpen && <CommandPalette />}
      {settingsOpen && (
        <OverlayBoundary onDismiss={closeSettings} label="Settings">
          <SettingsModal />
        </OverlayBoundary>
      )}
      {inscribeOpen && (
        <OverlayBoundary onDismiss={closeInscribe} label="Inscribe">
          <InscribeModal />
        </OverlayBoundary>
      )}
      {savedQuireDialog && (
        <OverlayBoundary onDismiss={closeSavedQuires} label="Saved quires">
          <SavedQuiresDialog />
        </OverlayBoundary>
      )}
      {captureOpen && (
        <OverlayBoundary onDismiss={closeCaptureAside} label="Capture">
          <CaptureAsideModal />
        </OverlayBoundary>
      )}
      {bookImportOpen && (
        <OverlayBoundary onDismiss={closeBookImport} label="Add book">
          <BookImportModal />
        </OverlayBoundary>
      )}
      {skyOpen && (
        <OverlayBoundary onDismiss={closeSky} label="Sky">
          <SkyModal />
        </OverlayBoundary>
      )}
      {locationOpen && (
        <OverlayBoundary onDismiss={closeLocation} label="Location">
          <LocationModal />
        </OverlayBoundary>
      )}
      {shortcutHelpOpen && (
        <OverlayBoundary onDismiss={closeShortcutHelp} label="Shortcut help">
          <ShortcutHelpModal />
        </OverlayBoundary>
      )}
      {dictionaryDialog && (
        <OverlayBoundary onDismiss={closeDictionary} label="Dictionary">
          <DictionaryModal />
        </OverlayBoundary>
      )}
      {hasPreviews && <LinkPreviewLayer />}
      {booting && (
        <OverlayBoundary onDismiss={endBoot} label="Boot sequence">
          <BootSequence />
        </OverlayBoundary>
      )}
    </>
  );
}

export function OverlayBoundary({
  children,
  onDismiss,
  label,
}: {
  children: ReactNode;
  onDismiss: () => void;
  label: string;
}) {
  return (
    <Suspense
      fallback={<OverlayLoadingFallback onDismiss={onDismiss} label={label} />}
    >
      {children}
    </Suspense>
  );
}

function OverlayLoadingFallback({
  onDismiss,
  label,
}: {
  onDismiss: () => void;
  label: string;
}) {
  const targetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    targetRef.current?.focus();
  }, []);

  return (
    <div
      ref={targetRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Loading ${label}`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onDismiss();
        }
      }}
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-ground outline-none"
    >
      <span className="text-[14px] text-mute">Loading {label}…</span>
    </div>
  );
}

function RootComponent() {
  useVaultEvents();
  useOfflineSync();

  return (
    <>
      <HeadContent />
      <FeatureFlagsProvider>
        <ReadingProgressProvider>
          <CodexFrame>
            <Outlet />
          </CodexFrame>
          <GlobalShortcuts />
          <GlobalOverlays />
          <Toaster />
        </ReadingProgressProvider>
      </FeatureFlagsProvider>
    </>
  );
}

export const Route = createRootRoute({
  staticData: { codexView: "atrium" },
  notFoundComponent: NotFoundPage,
  errorComponent: RouteError,
  head: () => ({
    meta: [{ title: "clepsydra" }],
  }),
  component: RootComponent,
});
