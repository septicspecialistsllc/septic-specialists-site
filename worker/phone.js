/**
 * Automated call taker (Service app → Settings, off to start). When the office line forwards here (after hours, or no answer),
 * it says it's an automated line, asks four questions, reads nothing back as a promise, and emails the office with a lead.
 * It never quotes a price or books a time. Pressing 0, or saying "person", rings the transfer number if one is set.
 * Twilio number → Voice webhook (POST): /api/service/public/phone/voice    Every request's signature is checked.
 */
import { clean, sendMail, esc } from "./permits.js";
import { twilioVerify, e164, COMPANY } from "./crm.js";
import { logLead } from "./marketing.js";
import { one, run, cfgOf } from "./service.js";
const xml = (s) => String(s ?? "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
const twiml = (x) => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${x}</Response>`, { headers: { "Content-Type": "text/xml" } });
const say = (t) => `<Say voice="Polly.Joanna">${xml(t)}</Say>`;
const ASK = [["name", "First, what is your full name?"], ["address", "What is the address of the property, including the city?"], ["problem", "What's going on with your septic system, or what do you need done?"], ["callback", "What is the best number to call you back? You can say it or type it in. Or just say, this number."]];
const URGENT = /back(ing|ed)?[ -]?up|overflow|flood|sewage|emergency|urgent|alarm|toilet|smell|leak/i;

export async function handlePhone(request, env, url, path, ctx) {
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  const p = new URLSearchParams(await request.text());
  if (!(await twilioVerify(request, env, p))) return new Response("Forbidden", { status: 403 });
  const cfg = await cfgOf(env), sid = clean(p.get("CallSid"), 64), to = e164(cfg.phone_transfer), canDial = to && to !== e164(env.TWILIO_FROM) && to !== e164(p.get("To"));
  const dial = () => twiml(say("Please hold.") + `<Dial timeout="25">${xml(to)}</Dial>` + say("Sorry, no one could answer. Please call back during office hours. Goodbye."));
  if (!sid) return twiml("<Hangup/>");
  if (!cfg.phone_on) return canDial ? dial() : twiml(say(`Thank you for calling Septic Specialists. Please call us at ${COMPANY.phone}. Goodbye.`) + "<Hangup/>");
  const step = (i, lead = "") => twiml(`<Gather input="speech dtmf" timeout="7" speechTimeout="auto" ${i === 3 ? 'finishOnKey="#"' : 'numDigits="1"'} action="${url.origin}/api/service/public/phone/answer?s=${i}" method="POST">${say(lead + ASK[i][1])}</Gather><Redirect method="POST">${url.origin}/api/service/public/phone/answer?s=${i}&amp;quiet=1</Redirect>`);
  if (path === "/public/phone/voice") {
    await run(env, "INSERT OR IGNORE INTO svc_calls (sid, from_no) VALUES (?, ?)", sid, clean(p.get("From"), 30));
    return step(0, `Thank you for calling Septic Specialists. This is our automated line, and our office will get your message right away. ${canDial ? "To try reaching a person, press zero at any time. " : ""}`);
  }
  if (path !== "/public/phone/answer") return new Response("Not found", { status: 404 });
  const c = await one(env, "SELECT * FROM svc_calls WHERE sid = ?", sid); if (!c || c.finished) return twiml(say("Thank you. Goodbye.") + "<Hangup/>");
  const i = Math.min(3, Math.max(0, Number(url.searchParams.get("s")) || 0)), digits = clean(p.get("Digits"), 20), said = clean(p.get("SpeechResult"), 600);
  if (canDial && ((digits === "0" && i < 3) || /\b(real person|human|representative|operator|speak (to|with) (a |some)?(person|one))\b/i.test(said))) { ctx.waitUntil(finish(env, sid, "asked for a person")); return dial(); }
  let v = i === 3 && digits.length >= 7 ? digits : said;
  if (!v && !url.searchParams.get("quiet") && i !== 3) return step(i, "Sorry, I didn't catch that. ");
  if (!v && url.searchParams.get("quiet") && !url.searchParams.get("again")) return twiml(`<Gather input="speech dtmf" timeout="7" speechTimeout="auto" action="${url.origin}/api/service/public/phone/answer?s=${i}" method="POST">${say("Sorry, I didn't hear anything. " + ASK[i][1])}</Gather><Redirect method="POST">${url.origin}/api/service/public/phone/answer?s=${i}&amp;quiet=1&amp;again=1</Redirect>`);
  if (!v && i < 3 && i === 0 && !c.name) { ctx.waitUntil(finish(env, sid, "hung up or silent")); return twiml(say(`We couldn't hear you. Please call ${COMPANY.phone}. Goodbye.`) + "<Hangup/>"); }
  if (i === 3 && (!v || /this (number|one)|same/i.test(v))) v = c.from_no || "";
  await run(env, `UPDATE svc_calls SET ${ASK[i][0]} = ?, step = ? WHERE sid = ?`, v || null, i + 1, sid);
  if (i < 3) return step(i + 1, "Thank you. ");
  ctx.waitUntil(finish(env, sid, ""));
  return twiml(say("Thank you. Your message is on its way to our office, and someone will call you back. If sewage is backing up, please stop using water in the building until we reach you. Goodbye.") + "<Hangup/>");
}
async function finish(env, sid, note) {
  const r = await run(env, "UPDATE svc_calls SET finished = 1 WHERE sid = ? AND finished = 0", sid); if (!r.meta.changes) return;
  const c = await one(env, "SELECT * FROM svc_calls WHERE sid = ?", sid), urgent = URGENT.test(c.problem || "");
  if (c.problem || c.address) await logLead(env, { source: "phone", lead: { name: c.name, phone: c.callback || c.from_no, address: c.address, service: "Phone message", details: c.problem }, attr: {} });
  const rows = [["Name", c.name], ["Call back", c.callback], ["Called from", c.from_no], ["Address", c.address], ["Problem", c.problem], ["Note", note]].filter(([, v]) => v);
  await sendMail(env, { to: String(env.LEAD_EMAIL_TO || COMPANY.email).split(",").map((x) => x.trim()).filter(Boolean), subject: `${urgent ? "URGENT: " : ""}Phone message from ${c.name || c.from_no || "a caller"}`,
    text: rows.map(([k, v]) => `${k}: ${v}`).join("\n") + "\n\nTyped up from speech by the automated line, so check spellings and numbers.", html: `<table>${rows.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0"><b>${esc(k)}</b></td><td>${esc(v)}</td></tr>`).join("")}</table><p>Typed up from speech by the automated line, so check spellings and numbers.</p>` });
}
