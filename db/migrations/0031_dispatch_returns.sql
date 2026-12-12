-- 12 Dec 2026: books and sets that came back on a day, typed with the daily dispatch report.
-- Each count puts its books back on stock (a set adds each of its books); changing it later moves stock by the difference.
-- Returns recorded on an order (or by the Amazon upload) are not typed here: they put their books back themselves.
CREATE TABLE dispatch_returns (
  id      SERIAL PRIMARY KEY,
  day     TEXT NOT NULL,                              -- YYYY-MM-DD
  book_id INTEGER NOT NULL REFERENCES books(id),
  qty     INTEGER NOT NULL CHECK (qty > 0),
  user_id INTEGER REFERENCES users(id),
  at      TEXT NOT NULL DEFAULT now_iso(),
  UNIQUE (day, book_id)
);
CREATE INDEX ix_dispatch_returns_day ON dispatch_returns(day);
ALTER TABLE dispatch_returns ENABLE ROW LEVEL SECURITY;
