-- Log a call (30 Nov 2026): an answered call with the outcome Interested can be marked a hot lead (very likely to buy).
-- Hot leads come first in Follow-ups to make. Visits were removed the same day: the visits table and its rows stay, unused.
ALTER TABLE calls ADD COLUMN hot_lead INTEGER NOT NULL DEFAULT 0 CHECK (hot_lead IN (0, 1));
