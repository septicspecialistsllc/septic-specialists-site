-- Employees archived in the Staff app (let go / quit). Keeps ServiceM8's sync from turning them back on.
ALTER TABLE crm_staff ADD COLUMN archived_at TEXT;
