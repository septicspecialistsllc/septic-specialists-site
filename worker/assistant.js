// Office assistant on the CRM dashboard: Claude answers questions from the live CRM and
// permit data (read-only) and drafts texts and emails. It never changes anything.
import { json, bad, readJson } from "./permits.js";

const MODELS = ["claude-sonnet-5-5", "claude-sonnet-4-5"];
const API = "https://api.anthropic.com/v1/messages";
const MAX_ROUNDS = 8;
const ROW_LIMIT = 200;

// Only these tables can be read. Everything else (logins, Staff app HR data, Fleet, settings, signatures) is off limits.
const ALLOWED = {
  crm: (t) => /^crm_/.test(t) && t !== "crm_settings",
  permits: (t) => ["permits", "inspections", "inspectors", "notes", "documents", "inspection_messages"].includes(t),
};
const BLOCKED_SQL = /\b(password|pass_hash|token|doc_token|session|reset_tokens|crm_settings|signature|users)\b|\braw\b/i;
const WRITE_SQL = /\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex|begin|commit|rollback|savepoint)\b/i;

const schemaCache = {};
async function schemaText(db, key) {
  if (schemaCache[key] && schemaCache[key].at > Date.now() - 10 * 60e3) return schemaCache[key].text;
  const rows = (await db.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'view') AND sql IS NOT NULL ORDER BY name").all()).results;
  const out = [];
  schemaCache[key + ":denied"] = rows.map((r) => r.name).filter((n) => !ALLOWED[key](n));
  for (const r of rows) {
    if (!ALLOWED[key](r.name)) continue;
    // Current columns (ALTERs included), not just the original CREATE.
    const cols = (await db.prepare(`SELECT name, type FROM pragma_table_info('${r.name.replace(/'/g, "")}')`).all()).results
      .filter((c) => !/^(raw|doc_token|token|password|pass_hash)$/i.test(c.name));
    const notes = {};
    for (const line of String(r.sql).split("\n")) { const m = line.match(/^\s*(\w+)[^-]*--\s*(.+)$/); if (m) notes[m[1]] = m[2].trim(); }
    out.push(`${r.name}(${cols.map((c) => `${c.name} ${c.type || ""}`.trim() + (notes[c.name] ? ` /* ${notes[c.name]} */` : "")).join(", ")})`);
  }
  schemaCache[key] = { at: Date.now(), text: out.join("\n") };
  return schemaCache[key].text;
}

async function runSelect(db, key, sql) {
  let q = String(sql || "").trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(q)) return { error: "Only SELECT queries are allowed." };
  if (q.includes(";")) return { error: "One query at a time, no semicolons." };
  if (WRITE_SQL.test(q.replace(/pragma_table_info/gi, ""))) return { error: "Read-only: that query uses a word that changes data." };
  if (BLOCKED_SQL.test(q)) return { error: "That table or column is private (logins, tokens, signatures or raw ServiceM8 data)." };
  const lower = q.toLowerCase();
  const denied = (schemaCache[key + ":denied"] || []).find((t) => new RegExp(`(^|[^\\w])${t.toLowerCase().replace(/[^\w]/g, "")}([^\\w]|$)`).test(lower));
  if (denied || /sqlite_master|sqlite_schema|pragma_/.test(lower)) return { error: "That table is private. Only the tables listed in the schema can be read." };
  try {
    const rows = (await db.prepare(`SELECT * FROM (${q}) LIMIT ${ROW_LIMIT + 1}`).all()).results;
    return { rows: rows.slice(0, ROW_LIMIT), truncated: rows.length > ROW_LIMIT };
  } catch (e) { return { error: String(e.message || e).slice(0, 300) }; }
}

const TOOLS = [
  { name: "query_crm", description: "Run one read-only SQLite SELECT against the CRM database (jobs, customers, contacts, visits/schedule, line items, payments, staff, categories, queues, badges, notes, messages, truck receipts, suppliers). Returns up to 200 rows. Schema is in the system prompt.",
    input_schema: { type: "object", properties: { sql: { type: "string", description: "A single SELECT (or WITH ... SELECT) statement." } }, required: ["sql"] } },
  { name: "query_permits", description: "Run one read-only SQLite SELECT against the Permit Progress database (permits, inspections, inspectors, permit notes, documents, inspection messages). Returns up to 200 rows.",
    input_schema: { type: "object", properties: { sql: { type: "string" } }, required: ["sql"] } },
  { name: "team_stats", description: "Work done and revenue per employee for a day, week (Mon–Sun) or month: installs, service calls, pump-outs, sand loads, hours on the clock and completed revenue. Same numbers as the CRM's Team page.",
    input_schema: { type: "object", properties: { period: { type: "string", enum: ["day", "week", "month"] }, date: { type: "string", description: "Any date in the period, YYYY-MM-DD. Defaults to today." } }, required: ["period"] } },
  { name: "truck_board", description: "The dump truck / pump truck board: scheduled pit runs (sand loads needed, delivered, remaining, next booking), scheduled pump-outs, pit receipts and pump-outs done in the last 7 days.",
    input_schema: { type: "object", properties: {} } },
];

function systemPrompt(user, crmSchema, permitSchema, now) {
  return `You are the office assistant inside the Septic Specialists LLC CRM (septic installs, repairs, pump-outs and inspections around Jacksonville and St. Augustine, Florida). You are talking to ${user.name}, who works in the office.

Right now it is ${now} (America/New_York). "Today", "tomorrow", "this week" etc. mean in that time zone; weeks run Monday to Sunday.

What you do:
- Answer questions about jobs, customers, the schedule, invoices and payments, quotes, permits and inspections, truck receipts and the team, using the tools. Always look the data up; never guess numbers, names or dates.
- Draft customer texts, emails, notes and job descriptions when asked. Keep texts short and friendly and sign them "Septic Specialists". Office phone: 904-999-0087. Put each draft on its own lines after a line saying "Draft:" so it's easy to copy.
- You can't change anything in the CRM (no booking, editing, sending or deleting). If asked, say so briefly and tell them where in the CRM to do it.

How the data works:
- crm_jobs.status is Quote, Work Order, Completed or Unsuccessful. Only rows with active = 1 are real; ignore active = 0 in every table.
- Money: crm_jobs.total is the job total (from its line items), amount_paid is what's been paid, paid = 1 means paid in full. Owed = total - amount_paid on jobs with invoice_sent = 1 and paid = 0. Invoice date is invoice_date. Line items are crm_job_items (qty, price). Payments are crm_payments.
- Schedule: crm_visits (start_at/end_at as 'YYYY-MM-DD HH:MM:SS' local time, staff_id, kind = job / pump / dump (null means job), active = 1). Staff names in crm_staff.
- Customers in crm_customers (name, mobile, phone, email). Job site address is crm_jobs.site_address. Job numbers (job_no) are what people use; when you mention a job, link it as [#1234](#/job/<id>) using crm_jobs.id.
- Sand / fill: crm_jobs.sand_needed (loads set by hand) else sand lines on the quote; pit receipts in crm_receipts (kind = 'pit', loads, voided_at null = counts). The truck_board tool does this math for you.
- Permits live in the other database; crm_jobs.permit_id points to permits.id there.
- Use LIKE with % for names and addresses; people often give partial names or street names. Dates are text, compare with strings like '2026-12-21'.

Answer style: short and plain, like a helpful coworker. Lead with the answer. Use short bullet lists for several items, no tables, no headings. Use **bold** sparingly. Dollar amounts like $1,250.00. If a lookup finds nothing, say so and suggest what to check.

CRM database tables:
${crmSchema}

Permit Progress database tables:
${permitSchema}`;
}

async function callClaude(env, body) {
  let last;
  for (const model of [env.ASSISTANT_MODEL, ...MODELS].filter(Boolean)) {
    const res = await fetch(env.ANTHROPIC_URL || API, {
      method: "POST",
      headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ ...body, model }),
    });
    if (res.ok) return res.json();
    last = `${res.status} ${(await res.text()).slice(0, 300)}`;
    console.log("assistant claude error", model, last);
    if (res.status !== 404 && !(res.status === 400 && /model/i.test(last))) break; // only retry on a missing model
  }
  throw new Error(/credit|billing/i.test(last || "") ? "The Anthropic account is out of credit. Add credit in the Anthropic console." : "The assistant couldn't reach Claude just now. Try again in a minute.");
}

export async function officeAssistant(request, env, user, deps) {
  if (!env.ANTHROPIC_API_KEY) return bad("The assistant needs the ANTHROPIC_API_KEY secret in Cloudflare.", 503);
  const b = (await readJson(request)) || {};
  const history = (Array.isArray(b.messages) ? b.messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-20).map((m) => ({ role: m.role, content: m.content.slice(0, 6000) }));
  if (!history.length || history[history.length - 1].role !== "user") return bad("Ask a question.");
  while (history.length && history[0].role !== "user") history.shift();

  const now = new Date().toLocaleString("en-US", { timeZone: "America/New_York", weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  const system = systemPrompt(user, await schemaText(env.CRM_DB, "crm"), await schemaText(env.DB, "permits"), now);
  const messages = [...history];
  const used = [];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const out = await callClaude(env, { max_tokens: 1500, system, tools: TOOLS, messages });
    const calls = (out.content || []).filter((c) => c.type === "tool_use");
    if (out.stop_reason !== "tool_use" || !calls.length) {
      const text = (out.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      return json({ reply: text || "Sorry, I didn't get an answer. Try asking another way.", looked_at: [...new Set(used)] });
    }
    messages.push({ role: "assistant", content: out.content });
    const results = [];
    for (const c of calls) {
      let r;
      try {
        if (c.name === "query_crm") { used.push("CRM"); r = await runSelect(env.CRM_DB, "crm", c.input.sql); }
        else if (c.name === "query_permits") { used.push("Permits"); r = await runSelect(env.DB, "permits", c.input.sql); }
        else if (c.name === "team_stats") {
          used.push("Team stats");
          const u = new URL("https://x/?period=" + encodeURIComponent(c.input.period || "week") + (c.input.date ? "&date=" + encodeURIComponent(c.input.date) : ""));
          r = await (await deps.teamStats(env, u)).json();
        } else if (c.name === "truck_board") { used.push("Truck board"); r = await deps.boardData(env); }
        else r = { error: "Unknown tool." };
      } catch (e) { r = { error: String(e.message || e).slice(0, 300) }; }
      let s = JSON.stringify(r);
      if (s.length > 60000) s = s.slice(0, 60000) + "…(cut off: narrow the query)";
      results.push({ type: "tool_result", tool_use_id: c.id, content: s });
    }
    messages.push({ role: "user", content: results });
  }
  return json({ reply: "That one needed too many lookups. Try a narrower question (a date range, a customer or a job number).", looked_at: [...new Set(used)] });
}
