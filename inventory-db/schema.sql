-- Septic Specialists inventory (/inventory). Own D1 database: septic-inventory.
-- Logins come from Permit Progress; nothing inventory-related is stored there. Safe to run more than once.
CREATE TABLE IF NOT EXISTS inv_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,                           -- e.g. "Shop – Rack A", "Truck 2", "Yard"
  kind TEXT NOT NULL DEFAULT 'Shop',            -- Shop | Yard | Truck | Trailer | Other
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS inv_distributors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact_name TEXT, email TEXT, cc_email TEXT, phone TEXT, account_no TEXT, website TEXT, notes TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS inv_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT,
  unit TEXT NOT NULL DEFAULT 'each',            -- each | ft | box | bag | roll | gal …
  qty REAL NOT NULL DEFAULT 0,
  min_qty REAL,                                 -- alarm when qty is at or below this
  order_qty REAL,                               -- usual amount to reorder
  location_id INTEGER,
  bin TEXT,                                     -- shelf / bin / spot within the location
  photo_key TEXT,                               -- R2 key (DOCS bucket, inventory/…)
  distributor_id INTEGER,
  dist_part_no TEXT,                            -- the distributor's part / SKU number
  cost REAL,                                    -- last unit cost
  low_alerted_at TEXT,                          -- set when the low-stock email went out; cleared when back above min
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS inv_items_loc ON inv_items(location_id);
CREATE INDEX IF NOT EXISTS inv_items_dist ON inv_items(distributor_id);
-- Every barcode / QR value that points at an item (maker's UPC, distributor label, our own QR).
CREATE TABLE IF NOT EXISTS inv_codes (
  code TEXT PRIMARY KEY,
  item_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS inv_codes_item ON inv_codes(item_id);
CREATE TABLE IF NOT EXISTS inv_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL,
  delta REAL NOT NULL,
  qty_after REAL NOT NULL,
  kind TEXT NOT NULL,                           -- take | add | count | receive | adjust
  job_ref TEXT, note TEXT,
  user_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS inv_moves_item ON inv_moves(item_id);
CREATE TABLE IF NOT EXISTS inv_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  distributor_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Sent',          -- Sent | Received | Cancelled
  email_to TEXT, email_status TEXT,
  notes TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  received_at TEXT
);
CREATE TABLE IF NOT EXISTS inv_order_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  qty REAL NOT NULL,
  received_qty REAL
);
CREATE INDEX IF NOT EXISTS inv_order_lines_order ON inv_order_lines(order_id);
