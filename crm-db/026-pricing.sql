-- Margin pricing on estimates: how each line is priced, crew labor cost, and the job's target margin.
ALTER TABLE crm_job_items ADD COLUMN price_mode TEXT;   -- null/job = follows the job's margin | margin = its own margin | manual = typed price
ALTER TABLE crm_job_items ADD COLUMN margin REAL;       -- the line's own gross margin % (price_mode = margin)
ALTER TABLE crm_job_items ADD COLUMN no_cost INTEGER NOT NULL DEFAULT 0; -- 1 = really has no cost (not just missing)
ALTER TABLE crm_job_items ADD COLUMN kind TEXT;         -- labor = the crew labor line
ALTER TABLE crm_jobs ADD COLUMN pricing TEXT;           -- JSON: { target, labor: [{ crew, days, rate }], labor_mode: line|spread }
