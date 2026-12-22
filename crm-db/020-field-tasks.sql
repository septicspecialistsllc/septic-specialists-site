-- Job tasks for the crew (installers / service techs see and tick these) vs the office's own tasks.
ALTER TABLE crm_tasks ADD COLUMN audience TEXT NOT NULL DEFAULT 'office';
