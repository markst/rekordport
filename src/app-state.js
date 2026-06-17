// to import raw files out of src-tauri.
export const appIcon = `${import.meta.env.BASE_URL}app-icon.png`;

export const APP_VERSION = import.meta.env.VITE_APP_VERSION || "0.0.0";
export const DEFAULT_MIN_BIT_DEPTH = 16;
export const RELEASES_URL = "https://github.com/chuan-p/rekordport/releases";
export const STORAGE_KEY = "rekordbox-lossless-scan-settings";
export const SKIPPED_UPDATE_KEY = "rekordport-skipped-update-version";
export const IS_MACOS = /\bMac OS X\b|\bMacintosh\b/.test(navigator.userAgent);
export const IS_WINDOWS = /\bWindows\b/.test(navigator.userAgent);
export const PROFILE = {
  kicker: "Info",
  name: "rekordport",
  handle: "@chuan_p",
  url: "https://www.instagram.com/chuan_p/",
  suffix: "with heavy use of Codex.",
  year: "2026",
};

const $ = (id) => document.getElementById(id);

export function makeOperationId(prefix) {
  if (crypto?.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export const state = {
  // ── Convert tab ──────────────────────────────────────────────
  tracks: [],
  scanSummary: null,
  selectedIds: new Set(),
  conversionCompleted: false,
  lastBackupDir: "",
  loading: false,
  loadingTask: null,
  preflight: null,
  preflightRequestId: 0,
  scanRequestId: 0,
  scanOperationId: null,
  convertOperationId: null,

  // ── Duplicates tab ───────────────────────────────────────────
  activeTab: "convert",
  duplicateTracks: [],
  duplicateScanLoading: false,
  dedupeOptions: {
    fields: {
      title: true,
      artist: true,
      album: false,
      duration: false,
      bpm: false,
    },
    durationToleranceSec: 2,
    bpmTolerance: 1,
  },
  /** @type {{ groupId: number, trackIds: string[] }[]} */
  duplicateGroups: [],
  /** Set of track IDs marked for removal (checked). */
  duplicateSelectedIds: new Set(),

  // ── Relocate tab ─────────────────────────────────────────
  relocateSourcePath: "",
  relocateScanLoading: false,
  /** @type {Array<{id:string,title:string,artist:string,album:string,file_type:string,expected_path:string,candidates:string[]}>} */
  missingTracks: [],
  relocateTotalScanned: 0,
  /** Set of track IDs selected for restoration (only those with a match). */
  relocateSelectedIds: new Set(),

  // ── Update ───────────────────────────────────────────────────
  update: {
    status: "checking",
    latestVersion: null,
    url: RELEASES_URL,
    changelog: "",
  },

  // ── Progress ─────────────────────────────────────────────────
  scanProgress: {
    active: false,
    phase: "idle",
    current: 0,
    total: 0,
    message: "",
  },
  convertProgress: {
    active: false,
    phase: "idle",
    current: 0,
    total: 0,
    message: "",
  },

  // ── Player ───────────────────────────────────────────────────
  player: {
    track: null,
    currentTime: 0,
    duration: 0,
    loading: false,
    desiredPlaying: false,
    seeking: false,
    seekValue: 0,
    requestSeq: 0,
  },

  settings: null,
  ui: {
    profileOpen: false,
    updateOpen: false,
  },
};

export const els = {
  // ── Scan panel (shared) ─────────────────────────────────────
  statusPill: $("status-pill"),
  statusMeta: $("status-meta"),
  scanProgress: $("scan-progress"),
  scanProgressBar: $("scan-progress-bar"),
  scanProgressText: $("scan-progress-text"),
  dbPath: $("db-path"),
  includeSampler: $("include-sampler"),
  scan: $("scan"),
  pickDb: $("pick-db"),

  // ── Tab bar ─────────────────────────────────────────────────
  tabConvertBtn: document.querySelector(".main-tab[data-tab='convert']"),
  tabDuplicatesBtn: document.querySelector(".main-tab[data-tab='duplicates']"),
  tabRelocateBtn: document.querySelector(".main-tab[data-tab='relocate']"),
  tabConvertContent: $("tab-convert"),
  tabDuplicatesContent: $("tab-duplicates"),
  tabRelocateContent: $("tab-relocate"),

  // ── Relocate tab ─────────────────────────────────────────────
  relocateSourcePathEl: $("relocate-source-path"),
  pickRelocateSource: $("pick-relocate-source"),
  pickRelocateTrash: $("pick-relocate-trash"),
  scanMissing: $("scan-missing"),
  relocateSelectAll: $("relocate-select-all"),
  relocateResultsMeta: $("relocate-results-meta"),
  relocateBody: $("relocate-results-body"),
  relocateRestoreSummary: $("relocate-restore-summary"),
  restoreTracksBtn: $("restore-tracks"),
  relocateConfirmRow: $("relocate-confirm-row"),
  relocateConfirmMessage: $("relocate-confirm-message"),
  relocateConfirmCancel: $("relocate-confirm-cancel"),
  relocateConfirmProceed: $("relocate-confirm-proceed"),
  relocateFooterError: $("relocate-footer-error"),

  // ── Convert tab ─────────────────────────────────────────────
  exportProgress: $("export-progress"),
  exportProgressBar: $("export-progress-bar"),
  exportProgressText: $("export-progress-text"),
  resultsMeta: $("results-meta"),
  body: $("results-body"),
  footerCopy: $("footer-copy"),
  footerNote: $("footer-note"),
  footerError: $("footer-error"),
  preset: $("preset"),
  sourceHandling: $("source-handling"),
  convert: $("convert"),
  selectAll: $("select-all"),
  previewAudio: $("preview-audio"),
  playerPlay: $("player-play"),
  playerSeek: $("player-seek"),
  playerCurrent: $("player-current"),
  playerTotal: $("player-total"),
  profileTrigger: $("profile-trigger"),
  profileBackdrop: $("profile-backdrop"),
  profileCard: $("profile-card"),
  profileAvatarImage: $("profile-avatar-image"),
  profileKicker: $("profile-kicker"),
  profileName: $("profile-name"),
  profileRole: $("profile-role"),
  profileVersion: $("profile-version"),
  profileBackup: $("profile-backup"),
  profileYear: $("profile-year"),
  updateBackdrop: $("update-backdrop"),
  updateDialog: $("update-dialog"),
  updateTitle: $("update-title"),
  updateChangelog: $("update-changelog"),
  updateDownload: $("update-download"),
  updateSkip: $("update-skip"),

  // ── Duplicates tab ───────────────────────────────────────────
  scanDupes: $("scan-dupes"),
  dupeFieldTitle: $("dupe-field-title"),
  dupeFieldArtist: $("dupe-field-artist"),
  dupeFieldAlbum: $("dupe-field-album"),
  dupeFieldDuration: $("dupe-field-duration"),
  dupeFieldBpm: $("dupe-field-bpm"),
  dupeDurationTolerance: $("dupe-duration-tolerance"),
  dupeBpmTolerance: $("dupe-bpm-tolerance"),
  dupeSelectAll: $("dupe-select-all"),
  dupeDeselectAll: $("dupe-deselect-all"),
  dupeResultsMeta: $("dupe-results-meta"),
  dupeBody: $("dupe-results-body"),
  dupeRemoveSummary: $("dupe-remove-summary"),
  removeDupes: $("remove-dupes"),
  dupeConfirmRow: $("dupe-confirm-row"),
  dupeConfirmMessage: $("dupe-confirm-message"),
  dupeConfirmCancel: $("dupe-confirm-cancel"),
  dupeConfirmProceed: $("dupe-confirm-proceed"),
  dupeFooterError: $("dupe-footer-error"),
};
