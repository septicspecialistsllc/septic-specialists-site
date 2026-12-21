-- One booking with several staff: each person gets a visit row; rows in a booking share grp.
ALTER TABLE crm_visits ADD COLUMN grp TEXT;
CREATE INDEX IF NOT EXISTS crm_visits_grp ON crm_visits(grp);
