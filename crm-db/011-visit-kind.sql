-- What a booking is for: a regular job visit, a pump-out, or a dump truck (sand/fill) run.
ALTER TABLE crm_visits ADD COLUMN kind TEXT;
