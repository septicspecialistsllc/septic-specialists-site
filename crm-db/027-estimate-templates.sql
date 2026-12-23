-- Estimate templates: a named set of lines (and crew days) to start an estimate from.
CREATE TABLE IF NOT EXISTS crm_estimate_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  lines TEXT NOT NULL,        -- JSON: [{ material_id, name, qty, price, cost, price_mode, margin, no_cost, tax_rate_id }]; price null = today's price list
  labor TEXT,                 -- JSON: { labor: [{ crew, days }], labor_mode, target }
  source TEXT,                -- "Job #1478", shown under the name
  created_by TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
