-- Picture for each item on the price list (file lives in the CRM_FILES bucket under material-<id>/).
ALTER TABLE crm_materials ADD COLUMN photo_key TEXT;
