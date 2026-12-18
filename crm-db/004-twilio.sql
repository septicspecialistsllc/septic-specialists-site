-- Twilio texting: delivery status, Twilio message id, unread replies. Run once on septic-crm.
-- Texts from numbers that don't match a job are kept with job_id = 0 (Texts → Not on a job).
ALTER TABLE crm_messages ADD COLUMN ext_id TEXT;
ALTER TABLE crm_messages ADD COLUMN status TEXT;
ALTER TABLE crm_messages ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS crm_messages_ext ON crm_messages(ext_id);
CREATE INDEX IF NOT EXISTS crm_messages_unread ON crm_messages(unread);
CREATE INDEX IF NOT EXISTS crm_messages_addr ON crm_messages(channel, to_addr);
