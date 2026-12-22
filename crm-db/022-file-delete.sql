-- Photos/files deleted from a job's diary (kept in storage, hidden from the job).
ALTER TABLE crm_files ADD COLUMN deleted_at TEXT;
ALTER TABLE crm_files ADD COLUMN deleted_by TEXT;
