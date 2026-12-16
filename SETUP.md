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

## Testing

1. Submit the form on the Contact page with your own details and check ServiceM8, email and text.
2. Open the chat on any page, ask for a free estimate, and go through it.
3. Logs: Cloudflare → septic-specialists-site → **Observability** shows each lead delivery result (`lead delivery {...}`) and any errors.

## Changing what the assistant says

The assistant's knowledge and rules are in the `SYSTEM` text near the bottom of `worker/index.js` (hours, services, areas, pricing statement). Update it if anything about the business changes.
