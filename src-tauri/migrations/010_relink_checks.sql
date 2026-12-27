-- File size and timestamp may survive a move even when the content changed.
-- A confirmed mismatch must be checked by digest on subsequent quick scans.
CREATE TABLE IF NOT EXISTS relink_checks (
    file_id INTEGER PRIMARY KEY REFERENCES version_files(id) ON DELETE CASCADE
);
