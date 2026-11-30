-- Single sign-in through NM Office (30 Nov 2026). A Books session started with a one-time pass from NM Office
-- follows the NM Office session: its id, when it ends, when it was last checked and how often to check.
-- Sessions started with Books' own password keep these empty and keep Books' own 30-day rule.
ALTER TABLE sessions ADD COLUMN nm_session_id TEXT;
ALTER TABLE sessions ADD COLUMN nm_expires_at TEXT;
ALTER TABLE sessions ADD COLUMN nm_checked_at TEXT;
ALTER TABLE sessions ADD COLUMN nm_check_after INTEGER;
