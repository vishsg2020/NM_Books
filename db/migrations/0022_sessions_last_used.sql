-- Longer sign-ins (29 Nov 2026): a sign-in lasts while it is used and ends after 30 days without use.
-- last_used_at is when it was last renewed (at most once an hour), shown as "last used" in Settings → Users.
ALTER TABLE sessions ADD COLUMN last_used_at TEXT;
UPDATE sessions SET last_used_at = created_at;
