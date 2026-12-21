-- Customer setting: 1 = don't ask this customer for the default deposit when they approve an estimate.
ALTER TABLE crm_customers ADD COLUMN no_deposit INTEGER NOT NULL DEFAULT 0;
