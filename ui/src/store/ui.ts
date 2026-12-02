import { create } from "zustand";

export type SettingsSection =
  | "general"
  | "navigation"
  | "appearance"
  | "location"
  | "editor"
  | "advanced";

export type SavedQuireDialogRequest =
  | { kind: "picker" }
  | { kind: "save" | "update"; quireId: string };

export type DictionaryDialogRequest = {
  word?: string;
  query?: string;
};

interface UiState {
  isSettingsOpen: boolean;
  activeSettingsSection: SettingsSection;
  isSearchOpen: boolean;
  isInscribeOpen: boolean;
  isCaptureAsideOpen: boolean;
  isBookImportOpen: boolean;
  isLocationOpen: boolean;
  isSkyOpen: boolean;
  isShortcutHelpOpen: boolean;
  isBooting: boolean;
  isContentsOpen: boolean;
  isTabGridOpen: boolean;
  savedQuireDialog: SavedQuireDialogRequest | null;
  openSavedQuires: (request: SavedQuireDialogRequest) => void;
  closeSavedQuires: () => void;
  dictionaryDialog: DictionaryDialogRequest | null;
  openDictionary: (request?: DictionaryDialogRequest) => void;
  closeDictionary: () => void;
  setTabGridOpen: (open: boolean) => void;
  setContentsOpen: (open: boolean) => void;
  toggleContents: () => void;
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  setActiveSettingsSection: (section: SettingsSection) => void;
  openSearch: () => void;
  closeSearch: () => void;
  toggleSearch: () => void;
  setSearchOpen: (open: boolean) => void;
  openInscribe: () => void;
  closeInscribe: () => void;
  openCaptureAside: () => void;
  closeCaptureAside: () => void;
  openBookImport: () => void;
  closeBookImport: () => void;
  openLocation: () => void;
  closeLocation: () => void;
  openSky: () => void;
  closeSky: () => void;
  openShortcutHelp: () => void;
  closeShortcutHelp: () => void;
  runBoot: () => void;
  endBoot: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  isSettingsOpen: false,
  activeSettingsSection: "general",
  isSearchOpen: false,
  isInscribeOpen: false,
  isCaptureAsideOpen: false,
  isBookImportOpen: false,
  isLocationOpen: false,
  isSkyOpen: false,
  isShortcutHelpOpen: false,
  isBooting: false,
  isContentsOpen: false,
  isTabGridOpen: false,
  savedQuireDialog: null,
  openSavedQuires: (request) => set({ savedQuireDialog: request }),
  closeSavedQuires: () => set({ savedQuireDialog: null }),
  dictionaryDialog: null,
  openDictionary: (request = {}) => set({ dictionaryDialog: request }),
  closeDictionary: () => set({ dictionaryDialog: null }),
  setTabGridOpen: (open) => set({ isTabGridOpen: open }),
  setContentsOpen: (open) => set({ isContentsOpen: open }),
  toggleContents: () =>
    set((state) => ({ isContentsOpen: !state.isContentsOpen })),
  openSettings: (section = "general") =>
    set({ isSettingsOpen: true, activeSettingsSection: section }),
  closeSettings: () => set({ isSettingsOpen: false }),
  setActiveSettingsSection: (section) =>
    set({ activeSettingsSection: section }),
  openSearch: () => set({ isSearchOpen: true }),
  closeSearch: () => set({ isSearchOpen: false }),
  toggleSearch: () => set((state) => ({ isSearchOpen: !state.isSearchOpen })),
  setSearchOpen: (open) => set({ isSearchOpen: open }),
  openInscribe: () => set({ isInscribeOpen: true }),
  closeInscribe: () => set({ isInscribeOpen: false }),
  openCaptureAside: () => set({ isCaptureAsideOpen: true }),
  closeCaptureAside: () => set({ isCaptureAsideOpen: false }),
  openBookImport: () => set({ isBookImportOpen: true }),
  closeBookImport: () => set({ isBookImportOpen: false }),
  openLocation: () => set({ isLocationOpen: true }),
  closeLocation: () => set({ isLocationOpen: false }),
  openSky: () => set({ isSkyOpen: true }),
  closeSky: () => set({ isSkyOpen: false }),
  openShortcutHelp: () => set({ isShortcutHelpOpen: true }),
  closeShortcutHelp: () => set({ isShortcutHelpOpen: false }),
  runBoot: () => set({ isBooting: true }),
  endBoot: () => set({ isBooting: false }),
}));
