-- Office agents (Collections, Bookkeeper, Operations, CSR, Office Admin, Accountant). See worker/agents.js.
CREATE TABLE IF NOT EXISTS crm_agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,                          -- collections | bookkeeper | operations | csr | office | accountant
  slot TEXT,                                    -- scheduled run it covers ('YYYY-MM-DD HH:MM' local); null = started by hand
  started_by TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',       -- running | ok | failed
  headline TEXT,
  report TEXT,
  did TEXT,                                     -- JSON list of what it did on its own (tasks, notes)
  error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS crm_agent_runs_slot ON crm_agent_runs(agent, slot);
CREATE INDEX IF NOT EXISTS crm_agent_runs_agent ON crm_agent_runs(agent, id);
CREATE TABLE IF NOT EXISTS crm_agent_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  run_id INTEGER,
  tool TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  reason TEXT,
  job_id INTEGER,
  customer_id INTEGER,
  payload TEXT NOT NULL,                        -- JSON {method, path, body}: what runs when a person approves
  sends INTEGER NOT NULL DEFAULT 0,             -- 1 = goes to a customer
  status TEXT NOT NULL DEFAULT 'pending',       -- pending | working | done | failed | dismissed | expired
  note TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_agent_actions_status ON crm_agent_actions(status, agent);
