import { IS_MACOS, els, state } from "./app-state.js";
import { invokeCommand, listenEvent, openContainingFolder, openExternalUrl, openFolder } from "./api.js";
import { checkForUpdates, renderUpdateDialog, skipUpdateVersion } from "./updates.js";
import { loadSettings, normalizeSettings, saveSettings } from "./settings.js";
import { numberOrZero } from "./utils.js";
import { convertSelected } from "./convert-flow.js";
import { invalidateScanState, pickDatabase, refreshPreflight, scan } from "./scan-flow.js";
import { attemptPreviewPlayback, loadPreviewTrack, previewErrorMessage, previewTrack, renderPlayer, togglePreviewPlay } from "./preview-player.js";
import { applyPreflightState, clearDupeRemoveProgress, closeProfileCard, renderActiveTab, renderChips, renderDupeControls, renderDupeGroups, renderDupeRemoveSummary, renderDupeResultsMeta, renderProfileCard, renderResults, renderScanProgress, renderSummary, selectableTracks, setConvertProgress, setDupeError, setDupeRemoveProgress, setError, setScanProgress, setStatus, toggleProfileCard } from "./render-results.js";
import { findDuplicates, removeDuplicates, scanForDuplicates } from "./dedupe-flow.js";

async function wireEvents() {
  await listenEvent("scan-progress", (event) => {
    const payload = event.payload || {};
    if (!payload.operationId || payload.operationId !== state.scanOperationId) {
      return;
    }
    setScanProgress({
      active: payload.phase !== "done" && payload.phase !== "error",
      phase: payload.phase || "processing",
      current: numberOrZero(payload.current),
      total: numberOrZero(payload.total),
      message: payload.message || "Scanning…",
    });
    if (payload.phase === "querying" || payload.phase === "processing") {
      setStatus("Scanning", "", "busy");
    }
  });

  await listenEvent("convert-progress", (event) => {
    const payload = event.payload || {};
    if (!payload.operationId || payload.operationId !== state.convertOperationId) {
      return;
    }
    setConvertProgress({
      active: payload.phase !== "done" && payload.phase !== "error",
      phase: payload.phase || "processing",
      current: numberOrZero(payload.current),
      total: numberOrZero(payload.total),
      message: payload.message || "Converting…",
    });
    if (payload.phase === "preparing" || payload.phase === "processing" || payload.phase === "migrating") {
      setStatus("Converting", "", "busy");
    }
  });

  await listenEvent("dedupe-progress", (event) => {
    const payload = event.payload || {};
    setDupeRemoveProgress({
      active: payload.phase !== "done" && payload.phase !== "error",
      phase: payload.phase || "processing",
      current: numberOrZero(payload.current),
      total: numberOrZero(payload.total),
      message: payload.message || "Removing…",
    });
  });

  // ── Shared scan-panel controls ──────────────────────────────────────────────

  els.dbPath.addEventListener("input", async () => {
    if (state.loading) return;
    await invalidateScanState({ clearPreflight: true });
    saveSettings();
    renderDupeControls();
    refreshPreflight().catch((error) => setError(String(error)));
  });
  els.includeSampler.addEventListener("change", async () => {
    if (state.loading) return;
    await invalidateScanState();
    saveSettings();
  });
  els.preset.addEventListener("change", saveSettings);
  els.sourceHandling.addEventListener("change", saveSettings);

  els.pickDb.addEventListener("click", pickDatabase);
  els.scan.addEventListener("click", scan);

  // ── Tab switching ───────────────────────────────────────────────────────────

  document.querySelector(".main-tabs")?.addEventListener("click", (event) => {
    const tab = event.target.closest(".main-tab[data-tab]");
    if (!tab) return;
    const targetTab = tab.dataset.tab;
    if (targetTab === state.activeTab) return;
    state.activeTab = targetTab;
    renderActiveTab();
    if (targetTab === "duplicates") {
      renderDupeControls();
    }
  });

  // ── Convert tab ─────────────────────────────────────────────────────────────

  els.convert.addEventListener("click", () => {
    convertSelected().catch((error) => {
      setStatus("Error", "", "error");
      setError(String(error));
    });
  });
  els.selectAll.addEventListener("change", () => {
    state.selectedIds = new Set(
      els.selectAll.checked ? selectableTracks().map((track) => track.id) : [],
    );
    if (state.selectedIds.size > 0) state.conversionCompleted = false;
    renderResults();
    renderChips();
  });
  els.body.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const previewButton = target.closest("button[data-preview-id]");
    if (previewButton) {
      if (state.loadingTask === "convert") {
        return;
      }
      const trackId = previewButton.dataset.previewId;
      const track = state.tracks.find((candidate) => candidate.id === trackId);
      if (track) {
        setError("");
        if (previewTrack()?.id === track.id) {
          togglePreviewPlay();
        } else {
          await loadPreviewTrack(track, true);
        }
      }
      return;
    }

    const button = target.closest("button[data-path]");
    if (button) {
      const path = button.dataset.path;
      if (!path) return;

      try {
        await openContainingFolder(path);
      } catch (error) {
        setStatus("Error", "", "error");
        setError(String(error));
      }
    }
  });
  els.body.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== "checkbox" || !target.dataset.id) {
      return;
    }
    if (target.checked) {
      state.selectedIds.add(target.dataset.id);
    } else {
      state.selectedIds.delete(target.dataset.id);
    }
    if (state.selectedIds.size > 0) state.conversionCompleted = false;
    renderResults();
    renderChips();
  });

  // ── Duplicates tab ──────────────────────────────────────────────────────────

  els.scanDupes?.addEventListener("click", async () => {
    if (state.duplicateScanLoading) return;
    setDupeError("");

    state.duplicateScanLoading = true;
    renderDupeControls();
    renderDupeGroups();

    try {
      await scanForDuplicates();
    } catch (error) {
      state.duplicateScanLoading = false;
      renderDupeControls();
      renderDupeGroups();
      setDupeError(`Scan failed: ${String(error)}`);
      return;
    }

    state.duplicateScanLoading = false;
    renderDupeControls();
    renderDupeGroups();
  });

  function onCriteriaChange() {
    if (!state.duplicateTracks.length) return;
    findDuplicates();
    renderDupeGroups();
    renderDupeControls();
  }

  els.dupeFieldTitle?.addEventListener("change", () => {
    state.dedupeOptions.fields.title = els.dupeFieldTitle.checked;
    onCriteriaChange();
  });
  els.dupeFieldArtist?.addEventListener("change", () => {
    state.dedupeOptions.fields.artist = els.dupeFieldArtist.checked;
    onCriteriaChange();
  });
  els.dupeFieldAlbum?.addEventListener("change", () => {
    state.dedupeOptions.fields.album = els.dupeFieldAlbum.checked;
    onCriteriaChange();
  });
  els.dupeFieldDuration?.addEventListener("change", () => {
    state.dedupeOptions.fields.duration = els.dupeFieldDuration.checked;
    renderDupeControls();
    onCriteriaChange();
  });
  els.dupeFieldBpm?.addEventListener("change", () => {
    state.dedupeOptions.fields.bpm = els.dupeFieldBpm.checked;
    renderDupeControls();
    onCriteriaChange();
  });
  els.dupeDurationTolerance?.addEventListener("change", () => {
    const val = parseFloat(els.dupeDurationTolerance.value);
    if (!Number.isNaN(val) && val >= 0) {
      state.dedupeOptions.durationToleranceSec = val;
      onCriteriaChange();
    }
  });
  els.dupeBpmTolerance?.addEventListener("change", () => {
    const val = parseFloat(els.dupeBpmTolerance.value);
    if (!Number.isNaN(val) && val >= 0) {
      state.dedupeOptions.bpmTolerance = val;
      onCriteriaChange();
    }
  });

  els.dupeSelectAll?.addEventListener("click", () => {
    for (const group of state.duplicateGroups) {
      for (const id of group.trackIds) {
        state.duplicateSelectedIds.add(id);
      }
    }
    renderDupeGroups();
  });

  els.dupeDeselectAll?.addEventListener("click", () => {
    state.duplicateSelectedIds.clear();
    renderDupeGroups();
  });

  // Individual row checkboxes in the duplicate groups table
  els.dupeBody?.addEventListener("change", (event) => {
    const target = event.target;
    if (
      !(target instanceof HTMLInputElement) ||
      target.type !== "checkbox" ||
      !target.dataset.dupeId
    ) {
      return;
    }
    const trackId = target.dataset.dupeId;
    if (target.checked) {
      state.duplicateSelectedIds.add(trackId);
    } else {
      state.duplicateSelectedIds.delete(trackId);
    }
    // Update row styling in-place (no full re-render for responsiveness)
    const row = els.dupeBody.querySelector(`tr[data-dupe-id="${CSS.escape(trackId)}"]`);
    if (row) {
      row.classList.toggle("dupe-marked", target.checked);
      row.classList.toggle("dupe-keep", !target.checked);
    }
    renderDupeRemoveSummary();
    renderDupeResultsMeta();
  });

  // Reveal in folder from duplicate results
  els.dupeBody?.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const button = target.closest("button[data-path]");
    if (!button) return;
    const path = button.dataset.path;
    if (!path) return;
    try {
      await openContainingFolder(path);
    } catch (error) {
      setDupeError(`Could not reveal file: ${String(error)}`);
    }
  });

  // Frozen snapshot of the IDs shown in the active confirmation.
  // Set when "Remove Selected" is clicked, cleared on confirm or cancel.
  let pendingRemoveIds = [];

  function showDupeConfirm(trackIds) {
    if (!els.dupeConfirmRow || !els.dupeConfirmMessage) return;
    // Freeze the selection at this exact moment — the confirm must act on this
    // list regardless of any state changes while the row is visible.
    pendingRemoveIds = [...trackIds];
    const n = pendingRemoveIds.length;
    els.dupeConfirmMessage.textContent =
      `Remove exactly ${n} track${n !== 1 ? "s" : ""} from rekordbox and move ` +
      `the audio file${n !== 1 ? "s" : ""} to Trash? ` +
      `A backup of master.db is created first. Files can be recovered from Trash.`;
    els.dupeConfirmRow.hidden = false;
    els.removeDupes.disabled = true;
    renderDupeControls();
  }

  function hideDupeConfirm() {
    pendingRemoveIds = [];
    if (els.dupeConfirmRow) els.dupeConfirmRow.hidden = true;
    renderDupeControls();
  }

  async function proceedRemove(trackIds) {
    hideDupeConfirm();
    setDupeError("");
    setStatus("Removing duplicates…", "", "busy");
    state.duplicateScanLoading = true;
    renderDupeControls();

    try {
      const result = await removeDuplicates(trackIds);
      state.lastBackupDir = result.backup_dir || "";
      renderProfileCard();
      renderDupeGroups();
      renderDupeControls();

      const trashNote = result.trash_failures > 0
        ? ` (${result.trash_failures} file${result.trash_failures !== 1 ? "s" : ""} could not be moved to Trash)`
        : "";
      setStatus(
        "Ready",
        `Removed ${result.removed_count} duplicate${result.removed_count !== 1 ? "s" : ""}${trashNote}`,
        "ready",
      );
      if (result.warnings?.length) {
        setDupeError(result.warnings.join("\n"));
      }
    } catch (error) {
      setStatus("Error", "", "error");
      setDupeError(`Failed to remove duplicates: ${String(error)}`);
    } finally {
      state.duplicateScanLoading = false;
      clearDupeRemoveProgress();
      renderDupeControls();
    }
  }

  els.removeDupes?.addEventListener("click", () => {
    const trackIds = [...state.duplicateSelectedIds];
    if (trackIds.length === 0) return;
    showDupeConfirm(trackIds);
  });

  els.dupeConfirmCancel?.addEventListener("click", () => {
    hideDupeConfirm();
    renderDupeRemoveSummary();
  });

  els.dupeConfirmProceed?.addEventListener("click", () => {
    // Always use the frozen snapshot — never re-read from state here.
    if (pendingRemoveIds.length === 0) { hideDupeConfirm(); return; }
    proceedRemove([...pendingRemoveIds]);
  });

  // ── Profile card ────────────────────────────────────────────────────────────

  els.profileCard.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const button = target.closest("button[data-backup-path]");
    if (!button) return;

    const path = button.dataset.backupPath;
    if (!path) return;

    try {
      await openFolder(path);
    } catch (error) {
      setStatus("Error", "", "error");
      setError(String(error));
    }
  });

  // ── Preview player ──────────────────────────────────────────────────────────

  els.previewAudio.addEventListener("loadedmetadata", () => {
    state.player.duration = els.previewAudio.duration || 0;
    state.player.currentTime = els.previewAudio.currentTime || 0;
    state.player.seekValue = state.player.currentTime;
    renderPlayer();
  });
  els.previewAudio.addEventListener("canplay", () => {
    if (!previewTrack() || !state.player.desiredPlaying || !els.previewAudio.paused) return;
    attemptPreviewPlayback(state.player.requestSeq).catch(() => {
      state.player.loading = false;
      renderPlayer();
      renderResults();
    });
  });
  els.previewAudio.addEventListener("timeupdate", () => {
    state.player.currentTime = els.previewAudio.currentTime || 0;
    if (!state.player.seeking) {
      state.player.seekValue = state.player.currentTime;
    }
    renderPlayer();
  });
  els.previewAudio.addEventListener("play", () => {
    state.player.loading = false;
    state.player.desiredPlaying = true;
    renderPlayer();
    renderResults();
  });
  els.previewAudio.addEventListener("pause", () => {
    const wasLoading = state.player.loading;
    state.player.loading = false;
    if (!wasLoading) {
      state.player.desiredPlaying = false;
    }
    renderPlayer();
    renderResults();
  });
  els.previewAudio.addEventListener("ended", () => {
    state.player.loading = false;
    state.player.desiredPlaying = false;
    state.player.currentTime = 0;
    state.player.seeking = false;
    state.player.seekValue = 0;
    renderPlayer();
    renderResults();
  });
  els.previewAudio.addEventListener("error", () => {
    state.player.loading = false;
    state.player.desiredPlaying = false;
    renderPlayer();
    renderResults();
    setStatus("Error", "", "error");
    setError(`This file could not be previewed: ${previewErrorMessage()}`);
  });
  els.playerPlay.addEventListener("click", togglePreviewPlay);
  els.playerSeek.addEventListener("pointerdown", () => {
    state.player.seeking = true;
    state.player.seekValue = numberOrZero(els.playerSeek.value);
    renderPlayer();
  });
  els.playerSeek.addEventListener("input", () => {
    if (!previewTrack()) return;
    state.player.seeking = true;
    state.player.seekValue = numberOrZero(els.playerSeek.value);
    renderPlayer();
  });
  els.playerSeek.addEventListener("change", () => {
    if (!previewTrack()) return;
    const nextTime = numberOrZero(els.playerSeek.value);
    els.previewAudio.currentTime = nextTime;
    state.player.currentTime = nextTime;
    state.player.seekValue = nextTime;
    state.player.seeking = false;
    renderPlayer();
  });
  els.playerSeek.addEventListener("pointerup", () => {
    if (!previewTrack()) return;
    const nextTime = numberOrZero(els.playerSeek.value);
    els.previewAudio.currentTime = nextTime;
    state.player.currentTime = nextTime;
    state.player.seekValue = nextTime;
    state.player.seeking = false;
    renderPlayer();
  });

  // ── Profile & update dialogs ────────────────────────────────────────────────

  els.profileTrigger.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleProfileCard();
  });
  els.profileBackdrop.addEventListener("click", closeProfileCard);
  els.updateDownload.addEventListener("click", async () => {
    const url = state.update.url;
    try {
      await openExternalUrl(url);
      state.ui.updateOpen = false;
      renderUpdateDialog();
    } catch (error) {
      setStatus("Error", "", "error");
      setError(`Could not open update link: ${String(error)}`);
    }
  });
  els.updateSkip.addEventListener("click", () => {
    if (state.update.latestVersion) {
      skipUpdateVersion(state.update.latestVersion);
    }
    state.ui.updateOpen = false;
    renderUpdateDialog();
  });
  document.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const link = target.closest("[data-external-link]");
    if (!link) return;

    event.preventDefault();
    const url = link.dataset.externalLink;
    if (!url) return;

    try {
      await openExternalUrl(url);
    } catch (error) {
      setStatus("Error", "", "error");
      setError(`Could not open link: ${String(error)}`);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (state.ui.updateOpen) {
        state.ui.updateOpen = false;
        renderUpdateDialog();
        return;
      }
      closeProfileCard();
    }
  });
}

export function initialize() {
  state.settings = loadSettings();
  document.documentElement.classList.toggle("platform-macos", IS_MACOS);
  normalizeSettings();
  renderActiveTab();
  renderProfileCard();
  renderScanProgress();
  renderSummary();
  renderChips();
  renderResults();
  renderPlayer();
  renderDupeControls();
  renderDupeGroups();
  els.footerCopy.hidden = true;
  wireEvents().catch((error) => {
    setError(`Failed to register the scan progress listener: ${String(error)}`);
  });
  saveSettings();
  applyPreflightState();
  checkForUpdates();
  setStatus("Ready", "", "ready");
  bootstrapDefaultPath().catch((error) => {
    setError(String(error));
  });
}

async function bootstrapDefaultPath() {
  if (!els.dbPath.value) {
    const defaultPath = await invokeCommand("default_database_path");
    if (defaultPath) {
      els.dbPath.value = defaultPath;
      saveSettings();
    }
  }
  await refreshPreflight();
  renderSummary();
  renderChips();
  renderDupeControls();
}
