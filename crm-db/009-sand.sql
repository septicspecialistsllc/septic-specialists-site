-- Loads of sand/fill a job needs (set by hand; blank = use the quote's quantity). Run once on septic-crm.
ALTER TABLE crm_jobs ADD COLUMN sand_needed REAL;
