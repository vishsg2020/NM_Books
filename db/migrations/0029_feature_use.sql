-- 3 Dec 2026: Feature use — what people open and use, counted per day, role and phone/desktop. Never per person:
-- there is no user column, so a per-person view can't be made from this table. Same shape as the Online school's.
-- kind: page (visits + active seconds), load (page open time), task_done / task_left / task_wait (forms),
-- field_error, error, rage, dead, click, seen (button shown), bounce (A → B → A), search (extra = found nothing).
CREATE TABLE feature_use (
  day     TEXT NOT NULL,                 -- 'YYYY-MM-DD' (IST)
  role    TEXT NOT NULL,                 -- admin, manager, telesales, online, onsite, dispatch, viewer
  device  TEXT NOT NULL CHECK (device IN ('phone', 'desktop')),
  kind    TEXT NOT NULL,
  name    TEXT NOT NULL,                 -- page or form key
  detail  TEXT NOT NULL DEFAULT '',      -- field, button, error code or the page bounced to; never anything typed
  n       INTEGER NOT NULL DEFAULT 0,
  secs    DOUBLE PRECISION NOT NULL DEFAULT 0,
  extra   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, role, device, kind, name, detail)
);
CREATE INDEX ix_feature_use_day ON feature_use(day);
ALTER TABLE feature_use ENABLE ROW LEVEL SECURITY;

-- "Mark as handled" on a suggestion: hidden until its number changes noticeably.
CREATE TABLE feature_use_handled (
  key        TEXT PRIMARY KEY,
  value      DOUBLE PRECISION NOT NULL,
  handled_by INTEGER REFERENCES users(id),
  handled_at TEXT NOT NULL DEFAULT now_iso()
);
ALTER TABLE feature_use_handled ENABLE ROW LEVEL SECURITY;
