-- 2 Dec 2026: the Admin can switch off a customer's feedback link (for example one sent to the wrong number).
-- A switched-off link shows a short polite message and takes no answers.
ALTER TABLE feedback ADD COLUMN switched_off_at TEXT;
ALTER TABLE feedback ADD COLUMN switched_off_by INTEGER REFERENCES users(id);
