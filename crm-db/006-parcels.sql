-- Property looked up for a job (county parcel data + outline + site plan settings). Run once on septic-crm.
CREATE TABLE IF NOT EXISTS crm_parcels (
  job_id INTEGER PRIMARY KEY,
  address TEXT,                                 -- what was looked up
  data TEXT NOT NULL,                           -- JSON: parcel attributes, outline ring, buildings, street point
  plan TEXT,                                    -- JSON: site plan choices (proposed house size/setback/offset, show existing)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
