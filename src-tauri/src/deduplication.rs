fn scan_for_duplicates_impl(req: DuplicateScanRequest) -> Result<DuplicateScanResponse, String> {
    let db_path = PathBuf::from(&req.db_path);
    if !path_exists(&db_path)? {
        return Err(format!("database file not found: {}", db_path.display()));
    }
    if !command_available("sqlcipher") {
        return Err("sqlcipher command not found in PATH or bundled sidecar".into());
    }

    let sampler_filter = if req.include_sampler {
        String::new()
    } else {
        format!("\nWHERE {}", sampler_path_predicate("c.FolderPath"))
    };

    let sql = format!(
        ".headers on\n.mode csv\nSELECT\n  COALESCE(c.ID, '') AS id,\n  COALESCE(c.Title, '') AS title,\n  COALESCE(a.Name, c.SrcArtistName, '') AS artist,\n  COALESCE(al.Name, '') AS album,\n  c.Length AS duration_ms,\n  c.BPM AS bpm,\n  c.FileType AS file_type,\n  COALESCE(c.FolderPath, '') AS full_path,\n  COALESCE(c.FileNameL, '') AS file_name_l,\n  COALESCE(c.FileNameS, '') AS file_name_s\nFROM djmdContent c\nLEFT JOIN djmdArtist a ON a.ID = c.ArtistID\nLEFT JOIN djmdAlbum al ON al.ID = c.AlbumID{sampler_filter}\nORDER BY\n  artist COLLATE NOCASE,\n  title COLLATE NOCASE,\n  full_path COLLATE NOCASE;"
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

    let mut tracks = Vec::new();
    for record in reader.records() {
        let record = record.map_err(|e| e.to_string())?;

        let file_type_id: i32 = record
            .get(6)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);

        // Reuse the same path resolution as the main scan.
        let scan_row = ScanRow {
            id: record.get(0).unwrap_or_default().to_string(),
            title: record.get(1).unwrap_or_default().to_string(),
            artist: record.get(2).unwrap_or_default().to_string(),
            album: record.get(3).unwrap_or_default().to_string(),
            file_type: file_type_id,
            bit_depth: None,
            sample_rate: None,
            bitrate: None,
            duration_ms: parse_optional_u64(record.get(4)),
            bpm: parse_optional_u32(record.get(5)),
            full_path: record.get(7).unwrap_or_default().to_string(),
            file_name_l: record.get(8).unwrap_or_default().to_string(),
            file_name_s: record.get(9).unwrap_or_default().to_string(),
        };

        let full_path = resolve_existing_rekordbox_audio_path(&scan_row)
            .unwrap_or_else(|| scan_row.full_path.clone());

        let file_type_str = match file_type_id {
            4 => "M4A",
            5 => "FLAC",
            6 => "ALAC",
            11 => "WAV",
            12 => "AIFF",
            1 => "MP3",
            _ => "Unknown",
        }
        .to_string();

        tracks.push(DuplicateScanTrack {
            id: scan_row.id,
            title: scan_row.title,
            artist: scan_row.artist,
            album: scan_row.album,
            duration_ms: scan_row.duration_ms,
            bpm: scan_row.bpm,
            file_type: file_type_str,
            full_path,
        });
    }

    let total = tracks.len();
    Ok(DuplicateScanResponse { tracks, total })
}

fn remove_duplicate_tracks_impl<F>(
    req: RemoveDuplicatesRequest,
    on_progress: F,
) -> Result<RemoveDuplicatesResponse, String>
where
    F: Fn(&str, usize, usize, &str),
{
    if req.track_ids.is_empty() {
        return Ok(RemoveDuplicatesResponse {
            removed_count: 0,
            trash_failures: 0,
            backup_dir: String::new(),
            warnings: vec![],
        });
    }

    if process::rekordbox_process_running()? {
        return Err(
            "rekordbox appears to be running. Close rekordbox before removing duplicates, then try again. No files or database rows were changed."
                .to_string(),
        );
    }

    let db_path = PathBuf::from(&req.db_path);
    if !path_exists(&db_path)? {
        return Err(format!("database file not found: {}", db_path.display()));
    }

    let total = req.track_ids.len();

    // Fetch the full_path for each track ID before we delete them from the DB.
    on_progress("backup", 0, total, "Backing up database…");
    let paths_to_trash = fetch_track_paths(&db_path, DEFAULT_KEY, &req.track_ids)?;

    // Create a dated backup of master.db in the same parent directory.
    let backup_root = db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!(
            "{}{}",
            conversion_session::BACKUP_DIR_PREFIX,
            Uuid::new_v4()
        ));
    create_dir_path(&backup_root)?;

    let db_backup = backup_root.join("master.db");
    copy_path(&db_path, &db_backup)?;

    on_progress("db", 0, total, "Removing from library…");

    // Build SQL to delete each track and all related records.
    let mut sql = String::from(".bail on\n");
    for id in &req.track_ids {
        let quoted_id = sql_quote(id);
        sql.push_str(&format!(
            "DELETE FROM djmdSongPlaylist WHERE ContentID = {quoted_id};\n"
        ));
        sql.push_str(&format!(
            "DELETE FROM djmdSongHistory WHERE ContentID = {quoted_id};\n"
        ));
        sql.push_str(&format!(
            "DELETE FROM djmdCue WHERE ContentID = {quoted_id};\n"
        ));
        sql.push_str(&format!(
            "DELETE FROM contentFile WHERE ContentID = {quoted_id};\n"
        ));
        sql.push_str(&format!(
            "DELETE FROM djmdContent WHERE ID = {quoted_id};\n"
        ));
    }

    run_sqlcipher(&db_path, DEFAULT_KEY, &sql).map_err(|error| {
        // Restore DB backup on failure.
        let _ = copy_path(&db_backup, &db_path);
        format!("failed to remove duplicate tracks from database: {error}")
    })?;

    let removed_count = req.track_ids.len();

    // Trash the audio files; collect failures as warnings rather than aborting.
    let trash_total = paths_to_trash.len();
    let mut trash_failures = 0usize;
    let mut warnings = Vec::new();
    for (i, path_str) in paths_to_trash.iter().enumerate() {
        on_progress(
            "trash",
            i,
            trash_total,
            &format!("Moving to Trash {} / {}…", i + 1, trash_total),
        );
        let path = Path::new(path_str);
        if !path.exists() {
            continue;
        }
        if let Err(error) = trash::delete(path) {
            trash_failures += 1;
            warnings.push(format!(
                "failed to move file to Trash (database entry was removed): {path_str}: {error}"
            ));
        }
    }

    Ok(RemoveDuplicatesResponse {
        removed_count,
        trash_failures,
        backup_dir: backup_root.to_string_lossy().to_string(),
        warnings,
    })
}

/// Queries the database to get the full_path for each of the given track IDs.
fn fetch_track_paths(
    db_path: &Path,
    key: &str,
    track_ids: &[String],
) -> Result<Vec<String>, String> {
    if track_ids.is_empty() {
        return Ok(vec![]);
    }

    let id_list = track_ids
        .iter()
        .map(|id| sql_quote(id))
        .collect::<Vec<_>>()
        .join(", ");

    let sql = format!(
        ".headers on\n.mode csv\nSELECT\n  COALESCE(c.FolderPath, '') AS folder_path,\n  COALESCE(c.FileNameL, '') AS file_name_l,\n  COALESCE(c.FileNameS, '') AS file_name_s\nFROM djmdContent c\nWHERE c.ID IN ({id_list});"
    );

    let output = run_sqlcipher(db_path, key, &sql)?;
    let filtered = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && *line != "ok")
        .collect::<Vec<_>>()
        .join("\n");

    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .from_reader(filtered.as_bytes());

    let mut paths = Vec::new();
    for record in reader.records() {
        let record = record.map_err(|e| e.to_string())?;
        let folder_path = record.get(0).unwrap_or_default().to_string();
        let file_name_l = record.get(1).unwrap_or_default().to_string();
        let file_name_s = record.get(2).unwrap_or_default().to_string();

        // Reuse the same path resolution logic used during scanning.
        let row = ScanRow {
            id: String::new(),
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            file_type: 0,
            bit_depth: None,
            sample_rate: None,
            bitrate: None,
            duration_ms: None,
            bpm: None,
            full_path: folder_path,
            file_name_l,
            file_name_s,
        };
        if let Some(full_path) = resolve_existing_rekordbox_audio_path(&row) {
            paths.push(full_path);
        }
    }

    Ok(paths)
}
