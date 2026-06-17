/// Constructs the expected full file path for a track that may be missing.
///
/// rekordbox stores `FolderPath` in two different ways depending on the track:
///   - as a folder:    `/Music/Artist/Album/`           → join with FileNameL
///   - as a full path: `/Music/Artist/Album/Track.flac` → use directly
///
/// Unlike `resolve_rekordbox_audio_path` this does NOT require the file to
/// exist on disk, so it works correctly for missing/deleted files.
fn resolve_expected_path_for_missing(
    folder_path: &str,
    file_name_l: &str,
    file_name_s: &str,
) -> String {
    let base = normalize_rekordbox_path_value(folder_path);
    if base.is_empty() {
        return String::new();
    }
    let base_path = PathBuf::from(&base);

    // If the file still exists at the base path, return it directly.
    if path_is_file(&base_path) {
        return base;
    }

    // Try FileNameL then FileNameS.
    for raw in [file_name_l, file_name_s] {
        let file_name = normalize_rekordbox_path_value(raw);
        if file_name.is_empty() {
            continue;
        }

        // If FolderPath's last component already IS the filename, rekordbox
        // stored the full path — return it directly rather than appending again.
        let base_last = base_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        if base_last == file_name.as_str() {
            return base;
        }

        // FolderPath is a directory — join folder + filename.
        return base_path.join(&file_name).to_string_lossy().into_owned();
    }

    String::new()
}

/// Queries ALL tracks from the rekordbox DB, resolves each file path, and
/// returns those whose file no longer exists on disk. If `source_folder_path`
/// is provided the folder is searched recursively for files whose name matches
/// the missing track's expected filename; matches are returned as `candidates`.
fn scan_missing_tracks_impl(req: ScanMissingRequest) -> Result<ScanMissingResponse, String> {
    let db_path = PathBuf::from(&req.db_path);
    if !path_exists(&db_path)? {
        return Err(format!("database file not found: {}", db_path.display()));
    }
    if !command_available("sqlcipher") {
        return Err("sqlcipher command not found in PATH or bundled sidecar".into());
    }

    // Same SQL as scan_for_duplicates but for ALL tracks.
    let sampler_filter = if req.include_sampler {
        String::new()
    } else {
        format!("\nWHERE {}", sampler_path_predicate("c.FolderPath"))
    };

    let sql = format!(
        ".headers on\n.mode csv\nSELECT\n  COALESCE(c.ID, '') AS id,\n  COALESCE(c.Title, '') AS title,\n  COALESCE(a.Name, c.SrcArtistName, '') AS artist,\n  COALESCE(al.Name, '') AS album,\n  c.FileType AS file_type,\n  COALESCE(c.FolderPath, '') AS full_path,\n  COALESCE(c.FileNameL, '') AS file_name_l,\n  COALESCE(c.FileNameS, '') AS file_name_s\nFROM djmdContent c\nLEFT JOIN djmdArtist a ON a.ID = c.ArtistID\nLEFT JOIN djmdAlbum al ON al.ID = c.AlbumID{sampler_filter}\nORDER BY artist COLLATE NOCASE, title COLLATE NOCASE;"
    );

    let output = run_sqlcipher(&db_path, DEFAULT_KEY, &sql)?;
    let filtered = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && *line != "ok")
        .collect::<Vec<_>>()
        .join("\n");

    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .from_reader(filtered.as_bytes());

    let mut total_scanned = 0usize;
    let mut missing: Vec<(String, String, String, String, String, String)> = Vec::new();

    for record in reader.records() {
        let record = record.map_err(|e| e.to_string())?;
        total_scanned += 1;

        let file_type_id: i32 = record
            .get(4)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);

        let row = ScanRow {
            id: record.get(0).unwrap_or_default().to_string(),
            title: record.get(1).unwrap_or_default().to_string(),
            artist: record.get(2).unwrap_or_default().to_string(),
            album: record.get(3).unwrap_or_default().to_string(),
            file_type: file_type_id,
            bit_depth: None,
            sample_rate: None,
            bitrate: None,
            duration_ms: None,
            bpm: None,
            full_path: record.get(5).unwrap_or_default().to_string(),
            file_name_l: record.get(6).unwrap_or_default().to_string(),
            file_name_s: record.get(7).unwrap_or_default().to_string(),
        };

        // Build the expected full path WITHOUT requiring the file to exist.
        // We can't use resolve_rekordbox_audio_path because it falls back to
        // the folder path when the file is missing, causing double-joining.
        let expected_path = resolve_expected_path_for_missing(
            &row.full_path,
            &row.file_name_l,
            &row.file_name_s,
        );
        if expected_path.is_empty() {
            continue;
        }

        // Only report tracks whose file is actually missing.
        if path_is_file(Path::new(&expected_path)) {
            continue;
        }

        let file_type_str = match file_type_id {
            1 => "MP3",
            4 => "M4A",
            5 => "FLAC",
            6 => "ALAC",
            11 => "WAV",
            12 => "AIFF",
            _ => "Unknown",
        }
        .to_string();

        missing.push((
            row.id,
            row.title,
            row.artist,
            row.album,
            file_type_str,
            expected_path,
        ));
    }

    let missing_count = missing.len();
    let tracks = missing
        .into_iter()
        .map(|(id, title, artist, album, file_type, expected_path)| {
            MissingTrack {
                id,
                title,
                artist,
                album,
                file_type,
                expected_path,
                candidates: vec![],
            }
        })
        .collect();

    Ok(ScanMissingResponse {
        tracks,
        total_scanned,
        missing_count,
    })
}

/// Recursively walks `folder` up to `max_depth` levels looking for files whose
/// lowercased name is in `filenames`. Returns a map of lowercase filename →
/// list of absolute paths found.
fn search_folder_for_filenames(
    folder: &Path,
    filenames: &HashSet<String>,
    max_depth: u32,
) -> HashMap<String, Vec<String>> {
    let mut result: HashMap<String, Vec<String>> = HashMap::new();
    if max_depth == 0 {
        return result;
    }

    let Ok(entries) = fs::read_dir(folder) else {
        return result;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let sub = search_folder_for_filenames(&path, filenames, max_depth - 1);
            for (k, v) in sub {
                result.entry(k).or_default().extend(v);
            }
        } else if path.is_file() {
            if let Some(raw_name) = path.file_name().and_then(|n| n.to_str()) {
                // NFC-normalise the found name for comparison only; the key in
                // the result map must match the NFC key used in filenames_needed.
                let name_nfc: String = raw_name.nfc().collect();
                if filenames.contains(&name_nfc) {
                    result
                        .entry(name_nfc)
                        .or_default()
                        .push(path.to_string_lossy().to_string());
                }
            }
        }
    }

    result
}

/// Given a list of expected file paths and a source folder, searches the
/// folder for files whose name (case-insensitive) matches the expected
/// filename. Returns a map of expected_path → [candidate_paths].
/// No DB query is performed — use after `scan_missing_tracks` to populate
/// matches without a full library rescan.
fn find_missing_matches_impl(req: FindMatchesRequest) -> Result<FindMatchesResponse, String> {
    let src = PathBuf::from(&req.source_folder_path);
    if !src.is_dir() {
        return Err(format!(
            "source folder not found: {}",
            src.display()
        ));
    }

    // Build the set of NFC-normalised filenames to look for.
    // We compare with NFC on both sides so that the same character
    // stored as precomposed (NFC, e.g. from the DB) or decomposed
    // (NFD, e.g. from HFS+ filesystem) still matches.
    let filenames_needed: HashSet<String> = req
        .expected_paths
        .iter()
        .filter_map(|p| {
            Path::new(p)
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.nfc().collect::<String>())
        })
        .collect();

    // Search source folder — comparison uses NFC keys, results keep original paths.
    let by_name = search_folder_for_filenames(&src, &filenames_needed, 6);

    // Map back to expected_path → candidates.
    let matches: HashMap<String, Vec<String>> = req
        .expected_paths
        .into_iter()
        .filter_map(|expected| {
            let name_nfc: String = Path::new(&expected)
                .file_name()
                .and_then(|n| n.to_str())?
                .nfc()
                .collect();
            let candidates = by_name.get(&name_nfc).cloned().unwrap_or_default();
            if candidates.is_empty() {
                None // omit entries with no match to keep the response small
            } else {
                Some((expected, candidates))
            }
        })
        .collect();

    Ok(FindMatchesResponse { matches })
}

/// Copies each source file back to its expected path, creating parent
/// directories as needed. No database changes are made — the DB already
/// records the correct paths; the files just need to exist there again.
fn restore_missing_tracks_impl(req: RestoreTracksRequest) -> Result<RestoreTracksResponse, String> {
    let mut restored_count = 0usize;
    let mut failed_count = 0usize;
    let mut warnings = Vec::new();

    for relocation in &req.relocations {
        let source = Path::new(&relocation.source_path);
        let target = Path::new(&relocation.expected_path);

        // A previous buggy restore run created directories at every target path,
        // and an earlier copy-based run placed the file inside each one, producing
        // a "doubled" structure like:
        //   /Music/Output/Track.flac/          ← directory (should be a file)
        //       Track.flac                     ← the only copy of the audio file
        //
        // We resolve this before the source-exists check because the inner file
        // may now be the ONLY copy (the original source may have since been
        // removed from e.g. the Trash). If that is the case we use the inner file
        // as the effective source and move it to the correct path.
        //
        // Any other non-empty directory is left completely untouched.
        let effective_source: PathBuf;
        if target.is_dir() {
            let target_filename = target.file_name().unwrap_or_default();
            let doubled_inner = target.join(target_filename);

            let entry_count = fs::read_dir(target)
                .map(|d| d.flatten().count())
                .unwrap_or(0);

            if entry_count == 1 && doubled_inner.is_file() {
                if source.exists() {
                    // Original source still present — delete the stale inner
                    // copy and clear the directory, then move from source.
                    if let Err(e) = fs::remove_file(&doubled_inner) {
                        failed_count += 1;
                        warnings.push(format!(
                            "could not remove stale inner file {}: {e}",
                            doubled_inner.display()
                        ));
                        continue;
                    }
                    if let Err(e) = fs::remove_dir(target) {
                        failed_count += 1;
                        warnings.push(format!(
                            "could not remove leftover directory at target path {}: {e}",
                            relocation.expected_path
                        ));
                        continue;
                    }
                    effective_source = source.to_path_buf();
                } else {
                    // Original source gone — the inner file is the only copy.
                    // Move it to a temp name in the parent, delete the directory
                    // shell, then rename to the correct target path.
                    let parent = target.parent().unwrap_or(Path::new("."));
                    let tmp_name = format!(
                        ".rekordport_tmp_{}",
                        target_filename.to_string_lossy()
                    );
                    let tmp_path = parent.join(&tmp_name);

                    if let Err(e) = fs::rename(&doubled_inner, &tmp_path) {
                        failed_count += 1;
                        warnings.push(format!(
                            "could not stage inner file to temp path: {e}"
                        ));
                        continue;
                    }
                    if let Err(e) = fs::remove_dir(target) {
                        // Roll back the temp rename so we don't lose the file.
                        let _ = fs::rename(&tmp_path, &doubled_inner);
                        failed_count += 1;
                        warnings.push(format!(
                            "could not remove leftover directory at target path {}: {e}",
                            relocation.expected_path
                        ));
                        continue;
                    }
                    effective_source = tmp_path;
                }
            } else {
                failed_count += 1;
                warnings.push(format!(
                    "target path is a non-empty directory with unexpected content, skipping: {}",
                    relocation.expected_path
                ));
                continue;
            }
        } else {
            if !source.exists() {
                failed_count += 1;
                warnings.push(format!(
                    "source file not found: {}",
                    relocation.source_path
                ));
                continue;
            }
            effective_source = source.to_path_buf();
        }

        // Create parent directories if they don't exist.
        if let Some(parent) = target.parent() {
            if !parent.exists() {
                if let Err(e) = fs::create_dir_all(parent) {
                    failed_count += 1;
                    warnings.push(format!(
                        "could not create directory {}: {e}",
                        parent.display()
                    ));
                    continue;
                }
            }
        }

        // Prefer rename (atomic, same-filesystem move). Fall back to
        // copy + delete when source and target are on different volumes.
        let move_result = fs::rename(&effective_source, target).or_else(|_| {
            fs::copy(&effective_source, target)
                .and_then(|_| fs::remove_file(&effective_source))
        });

        if let Err(e) = move_result {
            failed_count += 1;
            warnings.push(format!(
                "could not move {} → {}: {e}",
                effective_source.display(),
                relocation.expected_path
            ));
            continue;
        }

        restored_count += 1;
    }

    Ok(RestoreTracksResponse {
        restored_count,
        failed_count,
        warnings,
    })
}
