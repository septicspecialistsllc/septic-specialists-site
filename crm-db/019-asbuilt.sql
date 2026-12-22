-- As-built site plan: the same drawing as the permit site plan, redrawn after the install.
ALTER TABLE crm_parcels ADD COLUMN asbuilt TEXT;
ALTER TABLE crm_parcels ADD COLUMN asbuilt_at TEXT;
ALTER TABLE crm_parcels ADD COLUMN asbuilt_by TEXT;
