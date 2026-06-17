import { invokeCommand } from "./api.js";
import { els, state } from "./app-state.js";

/**
 * Calls the backend to scan the full rekordbox library for duplicate candidates.
 * Populates state.duplicateTracks, then runs findDuplicates() to group them.
 */
export async function scanForDuplicates() {
  const dbPath = els.dbPath.value.trim();
  if (!dbPath) throw new Error("No database path set.");

  state.duplicateScanLoading = true;
  state.duplicateTracks = [];
  state.duplicateGroups = [];
  state.duplicateSelectedIds = new Set();

  const response = await invokeCommand("scan_for_duplicates", {
    req: {
      dbPath,
      includeSampler: !els.includeSampler.checked,
    },
  });

  state.duplicateTracks = response.tracks || [];
  state.duplicateScanLoading = false;

  findDuplicates();
}

/** Higher number = higher quality (keep preference). */
const FILE_TYPE_QUALITY = { FLAC: 7, WAV: 6, AIFF: 5, ALAC: 4, M4A: 3, MP3: 2 };

function trackQuality(track) {
  return FILE_TYPE_QUALITY[track.file_type] ?? 0;
}

/**
 * Groups state.duplicateTracks by the active dedupe criteria.
 * Populates state.duplicateGroups.
 * Within each group, sorts by quality descending so the best copy is first (kept),
 * and marks the rest for removal.
 */
export function findDuplicates() {
  const { fields, durationToleranceSec, bpmTolerance } = state.dedupeOptions;
  const noFieldSelected =
    !fields.title && !fields.artist && !fields.album && !fields.duration && !fields.bpm;

  if (noFieldSelected || !state.duplicateTracks.length) {
    state.duplicateGroups = [];
    state.duplicateSelectedIds = new Set();
    return;
  }

  const durationBucket = durationToleranceSec > 0 ? durationToleranceSec * 1000 : 1;
  const bpmBucketSize = bpmTolerance > 0 ? bpmTolerance * 100 : 1;

  const groups = new Map();

  for (const track of state.duplicateTracks) {
    const parts = [];

    if (fields.title) {
      parts.push(`t:${(track.title || "").trim().toLowerCase()}`);
    }
    if (fields.artist) {
      parts.push(`a:${(track.artist || "").trim().toLowerCase()}`);
    }
    if (fields.album) {
      parts.push(`al:${(track.album || "").trim().toLowerCase()}`);
    }
    if (fields.duration) {
      const ms = track.duration_ms ?? 0;
      const bucket = ms > 0 ? Math.round(ms / durationBucket) : -1;
      parts.push(`d:${bucket}`);
    }
    if (fields.bpm) {
      const bpm = track.bpm ?? 0;
      const bucket = bpm > 0 ? Math.round(bpm / bpmBucketSize) : -1;
      parts.push(`b:${bucket}`);
    }

    if (parts.length === 0) continue;

    const key = parts.join("|");
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(track.id);
  }

  let groupIndex = 0;
  const duplicateGroups = [];
  for (const [, trackIds] of groups) {
    if (trackIds.length > 1) {
      // Sort so the highest-quality track comes first (will be kept by default).
      const sorted = [...trackIds].sort((a, b) => {
        const ta = state.duplicateTracks.find((t) => t.id === a);
        const tb = state.duplicateTracks.find((t) => t.id === b);
        return trackQuality(tb ?? {}) - trackQuality(ta ?? {});
      });
      duplicateGroups.push({ groupId: groupIndex++, trackIds: sorted });
    }
  }

  state.duplicateGroups = duplicateGroups;

  // Auto-select: keep the first (highest quality) track, mark the rest for removal.
  const newSelected = new Set();
  for (const group of duplicateGroups) {
    for (let i = 1; i < group.trackIds.length; i++) {
      newSelected.add(group.trackIds[i]);
    }
  }
  state.duplicateSelectedIds = newSelected;
}

/**
 * Returns the group index for a duplicate track ID, or -1 if not a duplicate.
 */
export function dupeGroupIndex(trackId) {
  for (const group of state.duplicateGroups) {
    if (group.trackIds.includes(trackId)) {
      return group.groupId;
    }
  }
  return -1;
}

/**
 * Returns true if any duplicate groups have been found.
 */
export function hasDuplicates() {
  return state.duplicateGroups.length > 0;
}

/**
 * Returns the total number of tracks across all duplicate groups.
 */
export function totalDuplicateCount() {
  return state.duplicateGroups.reduce((sum, g) => sum + g.trackIds.length, 0);
}

/**
 * Returns the number of tracks currently selected for removal.
 */
export function selectedDupeCount() {
  return state.duplicateSelectedIds.size;
}

/**
 * Calls the Rust backend to delete the given track IDs from master.db
 * and move their audio files to Trash.
 * Returns the response object on success, throws on error.
 */
export async function removeDuplicates(trackIds) {
  const dbPath = els.dbPath.value.trim();
  if (!dbPath) throw new Error("No database path set.");
  if (!trackIds || trackIds.length === 0) throw new Error("No tracks selected for removal.");

  const response = await invokeCommand("remove_duplicate_tracks", {
    req: {
      dbPath,
      trackIds,
    },
  });

  // Remove deleted tracks from state.
  const removedSet = new Set(trackIds);
  state.duplicateTracks = state.duplicateTracks.filter((t) => !removedSet.has(t.id));
  for (const id of removedSet) {
    state.duplicateSelectedIds.delete(id);
  }

  // Re-run grouping on the remaining tracks.
  findDuplicates();

  return response;
}
