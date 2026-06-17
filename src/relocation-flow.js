import { invokeCommand } from "./api.js";
import { els, state } from "./app-state.js";

/**
 * Queries the backend for every track whose file no longer exists on disk.
 * Returns missing tracks with empty candidates — call findMatchesInFolder()
 * afterwards to populate matches without a full DB rescan.
 */
export async function scanMissingTracks() {
  const dbPath = els.dbPath.value.trim();
  if (!dbPath) throw new Error("No database path set.");

  state.relocateScanLoading = true;
  state.missingTracks = [];
  state.relocateTotalScanned = 0;
  state.relocateSelectedIds = new Set();

  const includeSampler = !els.includeSampler.checked;

  const response = await invokeCommand("scan_missing_tracks", {
    req: { dbPath, includeSampler },
  });

  state.missingTracks = response.tracks ?? [];
  state.relocateTotalScanned = response.total_scanned ?? 0;

  state.relocateScanLoading = false;

  // If a source folder is already set, automatically find matches.
  const sourceFolderPath = els.relocateSourcePathEl.value.trim();
  if (sourceFolderPath && state.missingTracks.length > 0) {
    await findMatchesInFolder(sourceFolderPath);
  }
}

/**
 * Searches sourceFolderPath for files whose name matches each missing track's
 * expected filename (case-insensitive). Updates state.missingTracks candidates
 * in-place and auto-selects rows that gained a match.
 */
export async function findMatchesInFolder(sourceFolderPath) {
  if (!sourceFolderPath || state.missingTracks.length === 0) return;

  const expectedPaths = state.missingTracks.map((t) => t.expected_path);

  const response = await invokeCommand("find_missing_matches", {
    req: { expectedPaths, sourceFolderPath },
  });

  const matchMap = response.matches ?? {};

  // Merge candidates back into state.missingTracks.
  state.missingTracks = state.missingTracks.map((track) => ({
    ...track,
    candidates: matchMap[track.expected_path] ?? [],
  }));

  // Auto-select every track that now has a match.
  state.relocateSelectedIds = new Set(
    state.missingTracks.filter((t) => t.candidates.length > 0).map((t) => t.id)
  );
}

/**
 * Copies each selected track's best candidate file back to its expected path.
 * Returns the backend response (restored_count, failed_count, warnings).
 */
export async function restoreTracks(trackIds) {
  const relocations = trackIds
    .map((id) => {
      const track = state.missingTracks.find((t) => t.id === id);
      if (!track || track.candidates.length === 0) return null;
      return {
        trackId: id,
        sourcePath: track.candidates[0],
        expectedPath: track.expected_path,
      };
    })
    .filter(Boolean);

  if (relocations.length === 0) {
    return { restored_count: 0, failed_count: 0, warnings: [] };
  }

  const response = await invokeCommand("restore_missing_tracks", {
    req: { relocations },
  });

  // Remove all attempted tracks from state so the list reflects reality.
  // Any still-missing tracks will re-appear on the next scan.
  const attemptedPaths = new Set(relocations.map((r) => r.expectedPath));
  state.missingTracks = state.missingTracks.filter(
    (t) => !attemptedPaths.has(t.expected_path)
  );
  state.relocateSelectedIds = new Set(
    [...state.relocateSelectedIds].filter((id) =>
      state.missingTracks.some((t) => t.id === id)
    )
  );

  return response;
}

export function missingWithMatch() {
  return state.missingTracks.filter((t) => t.candidates.length > 0);
}

export function selectedRestoreCount() {
  return state.relocateSelectedIds.size;
}
