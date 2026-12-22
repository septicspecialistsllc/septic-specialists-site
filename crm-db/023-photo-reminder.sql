-- Photo reminder after check-in (text sent once per visit if no photos yet).
ALTER TABLE crm_visits ADD COLUMN photo_reminded_at TEXT;
