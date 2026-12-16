# Lead capture + chat assistant setup

The website's back end lives in `worker/index.js`. It does two things:

- **`/api/lead`**: the free-estimate form on the Contact page.
- **`/api/chat`**: the chat assistant (Claude Sonnet). It answers questions in English or Spanish, collects estimate requests, and suggests open times from ServiceM8.

Every estimate request, from the form or the chat, goes to **every channel you've set up** below. A channel with no keys is skipped. If no channel is set up yet, the form falls back to opening a pre-filled text message to (904) 980-0493, and the chat tells visitors to call.

## Where to enter keys

Cloudflare dashboard → **Workers & Pages** → **septic-specialists-site** → **Settings** → **Variables and Secrets** → **Add**. Choose type **Secret** for every item below. Changes apply right away, with no redeploy needed.

| Secret name | What it is | Where to get it |
|---|---|---|
| `ANTHROPIC_API_KEY` | Turns on the chat assistant | console.anthropic.com → API Keys (add a payment method and set a monthly spend limit) |
| `SERVICEM8_API_KEY` | Creates a Quote job + contact in ServiceM8, and reads the schedule for open times | ServiceM8 → Settings → API Keys |
| `RESEND_API_KEY` | Sends lead emails | resend.com → API Keys |
| `LEAD_EMAIL_TO` | Who gets lead emails (comma-separate several) | e.g. `you@yourdomain.com` |
| `LEAD_EMAIL_FROM` | Optional sender override. Defaults to `Web Form <info@septicspecialistsllc.com>` (domain verified in Resend) | e.g. `Website <leads@septicspecialistsllc.com>` |
| `TWILIO_ACCOUNT_SID` | Text alerts | twilio.com console |
| `TWILIO_AUTH_TOKEN` | Text alerts | twilio.com console |
| `TWILIO_FROM` | Your Twilio phone number | e.g. `+19045550000` |
| `LEAD_SMS_TO` | Cell phone that gets lead texts | e.g. `+19045551234` |

Notes:
- Until a domain is verified in Resend, Resend only delivers to the email address you signed up with.
- US text messages from a Twilio number need A2P 10DLC registration in Twilio before carriers deliver them.
- Open times from ServiceM8 are suggestions (Mon–Fri, morning 8–12 / afternoon 12–5, for any free staff member). The chat never books. Your team confirms by phone.

## Online pump-out booking

`book-pumping.html` lets customers book a pump-out straight onto the ServiceM8 schedule.

- They pick tank size (1,000 / 1,250 / 1,500+ gal), dosing tank yes/no, and an open **morning (8–12)** or **afternoon (12–5)**, Mon–Sat, from tomorrow up to 14 days out.
- Openings come live from ServiceM8 (`/api/pump-slots`): a window is open when **Tyler Miskiv** has a free 2-hour gap in it.
- Booking (`/api/book-pumping`) re-checks the schedule, then creates a **Work Order** job in the **Pump Outs** category with the tank details, adds the customer as job contact, and schedules a 2-hour visit for Tyler. The team gets an email (and text, if Twilio is set up).
- **Email is required** on the booking page, the contact form and in chat. The customer is added to the ServiceM8 job as both the job contact and the **billing contact**, so invoices go to that address.
- **Saturdays and major holidays** (holidays: New Year's Day, Memorial Day, July 4th, Labor Day, Thanksgiving and the day after, Christmas Eve, Christmas; weekend ones move to the observed weekday) show online, marked "we'll call to confirm". Those bookings create an **unscheduled** Work Order labelled NEEDS CONFIRMATION and a "needs confirmation" email, so nothing lands on the schedule until the team calls. The list is in `majorHolidays()` in `worker/index.js`.
- The **chat assistant** can book pump-outs too: it collects the same details, offers real openings, reads everything back, and books after the customer confirms.
- To change who takes bookings, the visit length, the windows or how far ahead people can book, edit `PUMP_BOOKING` near the middle of `worker/index.js`. Staff UUIDs are in ServiceM8 → Staff.

## Customer emails and reminders

All customer emails come from **Septic Specialists <info@septicspecialistsllc.com>** (through Resend), and replies go to info@.

- **Booking confirmation**: sent right after an online/chat pump-out booking. Saturday and holiday requests get a "we'll call to confirm" version.
- **Estimate receipt**: sent after a free-estimate request (form or chat).
- **Reminders**: every day at **6:00pm** (for tomorrow) and **6:30am** (for today), the site checks ServiceM8 for scheduled jobs in the **Pump Outs** category with status Work Order and emails the job contact (or billing contact). This covers jobs your team schedules by hand too, including confirmed Saturday/holiday requests. Each reminder is added as a note on the job in ServiceM8. Times are set in `wrangler.jsonc` ("triggers") and the wording is in `runReminders()` in `worker/index.js`.

## Testing

1. Submit the form on the Contact page with your own details and check ServiceM8, email and text.
2. Open the chat on any page, ask for a free estimate, and go through it.
3. Logs: Cloudflare → septic-specialists-site → **Observability** shows each lead delivery result (`lead delivery {...}`) and any errors.

## Changing what the assistant says

The assistant's knowledge and rules are in the `SYSTEM` text near the bottom of `worker/index.js` (hours, services, areas, pricing statement). Update it if anything about the business changes.
