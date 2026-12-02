-- 3 Dec 2026: monthly targets and bonus (the race track).
-- A target is a number of paid orders for one person in one month, set by the Admin. What counts is worked out from the
-- sale records each time (never stored as a total). The bonus steps and big-order extras live in settings ('bonus_plan').
CREATE TABLE targets (
  user_id  INTEGER NOT NULL REFERENCES users(id),
  month    TEXT NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),     -- YYYY-MM
  orders   INTEGER NOT NULL CHECK (orders > 0),
  set_by   INTEGER NOT NULL REFERENCES users(id),
  set_at   TEXT NOT NULL DEFAULT now_iso(),
  PRIMARY KEY (user_id, month)
);
ALTER TABLE targets ENABLE ROW LEVEL SECURITY;

-- Awards given by the Admin or a Manager, and suggestions they passed over ("Not this time"), so a suggestion is asked once.
CREATE TABLE awards (
  id        SERIAL PRIMARY KEY,
  user_id   INTEGER NOT NULL REFERENCES users(id),
  month     TEXT NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  kind      TEXT NOT NULL,                                    -- e.g. reached_120, streak, biggest_order:2027-01-11, zero_mistakes
  title     TEXT NOT NULL,
  note      TEXT,
  status    TEXT NOT NULL DEFAULT 'given' CHECK (status IN ('given', 'skipped')),
  by_user   INTEGER NOT NULL REFERENCES users(id),
  at        TEXT NOT NULL DEFAULT now_iso()
);
CREATE UNIQUE INDEX ux_awards_once ON awards (user_id, month, kind);
CREATE INDEX ix_awards_user ON awards (user_id, status);
ALTER TABLE awards ENABLE ROW LEVEL SECURITY;
