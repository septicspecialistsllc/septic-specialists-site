# Lead capture + chat assistant setup

The website's back end lives in `worker/index.js`. It does two things:

- **`/api/lead`**: the free-estimate form on the Contact page.
- **`/api/chat`**: the chat assistant (Claude Sonnet). It answers questions in English or Spanish, collects estimate requests, and suggests open times from ServiceM8.

Every estimate request, from the form or the chat, goes to **every channel you've set up** below. A channel with no keys is skipped. If no channel is set up yet, the form falls back to opening a pre-filled text message to (904) 999-0087, and the chat tells visitors to call.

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

## Permit Progress app (/permits)

A login-only web app at **/permits/** that replaces the Permit Progress Google Sheet. It works on phones and can be added to the home screen like an app. The code is `worker/permits.js` (back end) and the `permits/` folder (the app).

- **Permits**: search and filter by status, county and system type; open a permit to see details, documents, inspections and notes. The 89 rows from the sheet were imported, with their notes and Google Drive links.
- **Documents**: each permit has folders for Permit, Soils, Inspections, PPI, Operating Agreement, Maintenance Agreement, Deed of Restrictions, Abandonment Letter, Final and Other/Photos. A final inspection can only be requested once a PPI is uploaded. Upload PDFs or phone photos, or paste a Google Drive link.
- **Inspections**: "Request inspection" logs the request and emails it to the inspector (from info@ through Resend, with the permit/soils PDFs attached and you copied). Mark it Scheduled / Passed / Failed; a passed or failed 1st, 2nd or Final also updates the permit's inspection stage.
- **Logins**: Admin (everything, including logins), Staff (all permits), Inspector (sees permits assigned to them as the permit's Assigned inspector, plus any with inspections requested from them; can schedule, record results and upload reports; the office gets an email when they do).
- **New permit intake**: enter the ServiceM8 job # to pull in the address, customer name, phone and email, and pick files from the job card to copy in (permit-looking files are ticked and filed automatically). Add the permit file and the app reads the AP number, address, county, system type and permit date from it (Claude, using `ANTHROPIC_API_KEY`), then shows what it found to apply. On an existing permit, use **ServiceM8** on the Details card, or **Read** next to a permit file.
- **Rules**: a 1st inspection can only be requested once the permit is uploaded; a final only once the PPI is uploaded.
- **Archive**: archive a permit from its page, or filter to Finalized and tap **Archive all**. Archived permits are under the **Archived** filter and can be moved back. Inspector logins can archive permits too, but only in their own view (saved in `user_archived`); it doesn't change the office's list.
- **Search**: the Permits, Inspections and Inspectors screens each have a search box.
- **Export**: More → Export to spreadsheet downloads every permit as a CSV.

### One-time setup

1. Database: the `septic-permits` D1 database is already created and loaded (`permits-db/schema.sql`). It's bound as `DB` in `wrangler.jsonc`.
2. Setup code: `npx wrangler secret put PERMITS_SETUP_CODE` and enter any code. Open `/permits/`, enter that code, and create your admin login. The code only works while no logins exist.
3. File storage: uploads go to the R2 bucket `permits`, bound as `DOCS` in `wrangler.jsonc`.
4. Deploy: `npx wrangler deploy`.
5. In the app: More → Inspectors → add AH's email (and each DOH office you use). More → Logins → add office staff and AH.

Optional secrets: `PERMITS_NOTIFY_TO` (who's emailed when an inspector records a result; defaults to `LEAD_EMAIL_TO`) and `PERMITS_EMAIL_FROM`.

### Apple App Store

The app installs to an iPhone home screen today (Safari → Share → Add to Home Screen) with its own icon and full-screen view. For a real App Store listing, wrap `/permits/` with Capacitor (an Xcode project that loads the app), which needs an Apple Developer account ($99/year) and a Mac. Because only your staff and inspector use it, Apple's unlisted distribution or TestFlight is usually a better fit than a public listing, and Apple tends to reject apps that are just a website in a wrapper unless they add phone features such as camera upload or push notifications.

## Inventory app (/inventory)

Scan materials in and out with a phone camera (barcodes and QR) or a handheld scanner, see a photo and where each item is kept,
get a low-stock alarm, and email restock orders to each distributor.

- Code: `worker/inventory.js` (API at `/api/inventory/*`) and `inventory/` (the app). Uses the Permit Progress logins.
- Database: its own D1 database `septic-inventory` (binding `INV_DB`), schema in `inventory-db/schema.sql` (already loaded; safe to re-run).
- Photos: its own R2 bucket `inventory-photos` (binding `INV_PHOTOS`). Nothing inventory-related is stored with Permit Progress; only the logins are shared.
- Low-stock emails go to `INVENTORY_NOTIFY_TO` (comma separated) or, if that isn't set, `LEAD_EMAIL_TO`:
  one email the moment an item drops to its alarm level, plus a weekday 6:30am list of everything still low and not on order.
- Restock orders are sent from info@ through Resend, CC'd to whoever sends them, with replies going to them.
- Roles: admin and staff can do everything. **Installer / Tech (inventory only)** (role value `crew`) can only take materials out,
  always for a ServiceM8 job, and never sees distributors, part numbers, costs or orders (the API strips them).
- Jobs: picked by ServiceM8 job number (`/api/inventory/jobs/find?no=`). Installers / techs also see jobs scheduled for them,
  matched to ServiceM8 staff by login email (or name). Every pull leaves a note on the job in ServiceM8.
- Material lists: the office makes a list for a job (Lists tab); installers pick from it. If they take less than the list needs
  (or there isn't enough in stock), the office is emailed (`INVENTORY_NOTIFY_TO` / `LEAD_EMAIL_TO`). Tables: `inventory-db/002-job-lists.sql` (already run).
- List templates (More → List templates): saved sets of common materials; tap one inside a job's material list to add them all. Tables: `inventory-db/003-templates.sql` (already run).
- Labels print on Avery 5160/8160 (small) or 5163/8163 (large, with photo). Item labels hold a link, so a phone's normal camera opens the item too.

## Team portal (/portal) – everything in one place

**septicspecialistsllc.com/portal** (also **/team** and **/login**) is the one page the team opens: log in once, then tap CRM, Permits, Inventory, Truck receipts or Staff.
Each app shows what needs attention right now (to schedule, to invoice, unpaid invoices; open permits, inspections requested, waiting final;
low stock and open job lists). Add it to a phone's home screen to get one icon for everything. The logo at the top of every app goes back to it.

- Office (admin / staff): all three apps.
- Installers / techs (`crew`): CRM (their jobs today, next stop) and Inventory.
- Inspectors: Permits only.
- Code: `portal/` (page) and `/api/crm/hub` in `worker/crm.js` (counts).

## Staff app (/staff)

**septicspecialistsllc.com/staff** (also a **Staff** tile on the team portal). Every employee gets their own dashboard; the office sees the same screens for anyone.
Code: `worker/staff.js` (API at `/api/staff/*`) and the `staff/` folder (the app). Same logins as everything else.

- **Employee dashboard**: hours this pay period, next job, latest pay stub, anything waiting for their signature, upcoming time off and PTO balances.
- **Hours** (from uAttend): each pay period's punches by day, totals (regular, overtime, vacation, sick, holiday), weeks, time-off balances and the clock's
  estimated gross pay. Missing punches are flagged. Go back to earlier pay periods. Read-only: punches are still fixed in uAttend.
- **Pay stubs**: QuickBooks Online doesn't let a company's own app read pay stubs (Intuit only opens its Payroll API to approved partners),
  so the office uploads them. **Pay stubs → Import**: in QuickBooks, Payroll → Employees → Paycheck list → tick the paychecks → Print pay stubs → save the PDF,
  then drop it in. The app splits it by page, matches each page to the person by name, reads the pay date, period and net pay, lets you check it, and uploads.
  Each person only sees their own, and can be emailed that it's ready. The page also links to QuickBooks Workforce (W-2s, year-to-date).
- **Jobs**: their visits on the CRM dispatch board (last 7 days, today, next 3 weeks) and jobs queued to them. Linked by Profile → "Name on the CRM schedule"
  (or matched by login email / name).
- **Time off**: employees request it (type, days or part of a day, note, optional file). The office gets an email; **Time off** shows what's waiting, who's off
  today and what's coming up. Reviewing a request shows any jobs they're booked on those days and who else is off. Approve / deny emails the employee.
  Employees can cancel a pending request, or an approved one before it starts (the office is emailed).
- **Training**: the office records what someone was trained on (from the **Training list**, or typed in), when, by whom, and signs it off.
  The employee signs that they received it. Items with "redo every N months" get an expiry date and show as expiring 30 days ahead. Attach certificates.
- **Records** (discipline): coaching, written / final warnings, suspensions, notes to file, with what happened, what needs to happen next and attachments.
  Shared records are emailed (without details) and the employee acknowledges them, with room for their side. "Office only" records aren't shown to them.
  Only an admin can delete a record.
- **Documents**: licenses, CDL / medical cards, certificates, signed handbooks. Employees can upload their own; the office can mark a file "office only".
- **Profile**: employees edit their phone and emergency contact; the office also sets job title, hire date, the CRM schedule name, the uAttend person and private notes.
- **Access** (per person): role (Admin / Office / Installer-Tech / Driver) and which apps they can open: CRM, Permits, Inventory, Truck receipts, Staff.
  Unticking an app keeps them out of it completely (enforced on the server for every API call, and the portal hides the tile). Office logins can be given
  **Can manage staff** (see everyone's hours, pay stubs, records and training, and approve time off). Admins always can. Only admins change access,
  add employees, or send the **set-password link** (good for 7 days). Inspector logins stay in Permits → More → Logins.

### Setup

1. **uAttend**: ask uAttend support (from an admin account, through their Help Center) for an API key for your own company app reading timecards.
   Add it as the Cloudflare secret **`UATTEND_API_KEY`**. Then link each person: Team → person → Profile → "Person in uAttend" (or the Hours tab).
2. Optional secrets: `STAFF_NOTIFY_TO` (who gets time-off requests; defaults to `LEAD_EMAIL_TO`), `QBO_WORKFORCE_URL`.
3. Database: nothing to run. The staff tables (`staff-db/schema.sql`) are created in the logins database (`septic-permits`) the first time the portal or
   Staff app is opened, along with the new `users.access` column.
4. Files go in the `crm-files` R2 bucket under `staff/`. To keep them in their own bucket instead, create one (e.g. `staff-files`) and bind it as `STAFF_FILES`.
5. Give office managers the right: Staff → Team → person → Access → **Can manage staff**.

### One place for people
- Everyone **active on the CRM schedule** gets a Staff login automatically the first time an admin opens Staff → Team (and again later for anyone new from ServiceM8 or the CRM). Logins are matched by email, then full name, then first name. People with office titles (office, admin, manager, dispatch…) get the Office role; everyone else gets Installer / Tech. **No emails are sent.** New people show "No password yet" until you press **Email set-password links** on the Team page (or send a link from their Access tab).
- Left out on purpose: placeholder names ("Holding temp", "test", "TBD"…) and anyone without an email in the CRM. They're listed on the Team page with an **Add with an email** button.
- When you save someone's name, job title, phone, dispatch-board row or schedule colour in the Staff app, the CRM updates too. Turning a login off takes the person off the schedule; turning it on puts them back. **Add employee** can put a new person straight onto the dispatch board.
- While ServiceM8 still syncs, it can switch someone back on in the CRM if they're still active in ServiceM8. Turn them off in ServiceM8 too.

## Fleet & equipment (/fleet)

**septicspecialistsllc.com/fleet** (also a **Fleet & equipment** tile on the portal). Code: `worker/fleet.js` (`/api/fleet/*`) and the `fleet/` folder. The `fleet_*` tables (`fleet-db/schema.sql`) are created in the logins database on first use. Photos go in `crm-files` under `fleet/`; bind a separate bucket as `FLEET_FILES` if you want them kept apart.

- **Equipment**: trucks, vehicles, trailers, heavy equipment, small equipment and tools. Each record holds a VIN (type or scan it, then **Look up** fills in year, make and model from the free NHTSA decoder), unit #, plate, serial, miles or hours, who usually drives it, where it's kept, registration / insurance / DOT dates, purchase info, notes, photos and paperwork.
- **Scanning**: scans the printed QR tags (**Print tags**; codes look like SS-0001) and the VIN barcode on the door jamb. You can also type a unit #, plate, serial or the last 6 of the VIN. A phone's camera app opens a tag too.
- **Check out / check in**: odometer or hour meter, photos (required at check-out unless turned off for that piece), a pre-use checklist, job # and a note. At check-in: the reading, photos and "any problems?". A problem can be marked **Unsafe — out of service**. Readings lower than the last one are refused (the office can override for a replaced meter).
- **Problems**: anyone can report one, with photos. The office gets an email (`FLEET_NOTIFY_TO`, otherwise `STAFF_NOTIFY_TO` / `LEAD_EMAIL_TO`).
- **Maintenance** (office logins, or field logins given "Can record maintenance" under Staff → Access): schedules by miles, hours and/or months, whichever comes first. **Record service** marks those schedules done and the problems fixed, and tracks cost per piece. The **Maintenance due**, **Problems**, **Who used what** and **Print tags** pages are office-only.
- **Access**: on for every role except inspectors; turn it off for a person in Staff → Access.

### Pictures, assignments and training
- **Picture**: add one when you create a piece of equipment, or tap the picture box on its page to take or change one. It shows on the list, on the check-out screen ("make sure this is the one you're taking") and on the "Assigned to you" cards.
- **Assigned to**: set it in Edit. That person sees it under "Assigned to you" on their Fleet home. The office can also check equipment out *to* someone from the check-out screen ("Who's taking it").
- **Training needed to use it**: tick items from the Staff training list in Edit. At check-out the person must have each one signed off by the office (and not expired). If they don't, they're warned and the office gets an email, and the check-out is marked "untrained" in the history. Tick **Don't let anyone check it out until they're signed off** to block it instead; the office can still override.

### Live map and GPS trackers
- **Fleet → Map** and **CRM → Dispatch board → Map** show every tracked truck and machine (green = moving, orange = stopped, grey = no signal for 30+ min), updating every 15 seconds, plus open help requests. The Dispatch map also shows that day's jobs, numbered and coloured by person. Tap a vehicle for its driver, speed and today's trail. Office logins only.
- **Fleet → Map → GPS trackers** gives your private server address. Any tracker that can send to a web address (the OsmAnd / Traccar protocol) works:
  - **Free option**: an old phone in the truck running the **Traccar Client** app, with its server URL set to that address and a device ID like `pumptruck2`.
  - **Plug-in / hard-wired trackers** (Teltonika, Queclink, Concox…): run them through a free Traccar server that forwards positions to the address.
  - **Paid services** like Samsara, Bouncie or Motive can be connected too, by pulling positions from their system. Tell Claude which one you use.
  New devices show up in the list as soon as they report. Pick which truck each one belongs to. Positions are kept for 120 days.

### Get help (emergency button)
- A red **Vehicle or equipment trouble? Get help** button is on each employee's Staff dashboard, on the portal for field logins, and on Fleet (also **Get help** on each piece of equipment). It works for every team login, even without Fleet access.
- It starts with **Call 911** for anyone hurt or in danger. The employee picks what happened (breakdown, accident, flat tire, stuck, injury, other), the equipment (whatever they have checked out is preselected), and adds a note. Their phone's GPS location goes with it.
- The office is emailed straight away. If Twilio is set up, the numbers in the secret **`FLEET_ALERT_SMS`** (comma-separated, e.g. `904-555-1111, 904-555-2222`) are texted too, with a Google Maps link and the employee's phone number. The request shows as a pulsing red pin on both maps and as a red banner on the portal.
- The employee's location keeps updating while the request is open. When the office taps **On it** and types a reply ("Heath on the way, 20 min"), the employee sees it on their screen and gets a text. Either side can close it (**Resolved** / **I'm OK now**). A breakdown, flat or accident is also logged as a problem on that equipment.

## CRM (/crm) – replacing ServiceM8

A login-only app at **/crm/** that does what ServiceM8 does, with Permit Progress and Inventory built in. Same logins as Permits and Inventory.
Code: `worker/crm.js` (API at `/api/crm/*`) and the `crm/` folder (the app). Data: D1 database `septic-crm` (binding `CRM_DB`, schema `crm-db/schema.sql`);
files and photos: R2 bucket `crm-files` (binding `CRM_FILES`).

- **Home**: jobs still to schedule, today's visits, ready to invoice, money owed, recent jobs.
- **Jobs**: search by job #, name, address, phone or email; filter by status, category, queue, badge. New job from a template, for an existing or new customer.
- **Job page**: status dropdown (Quote / Work Order / Completed / Unsuccessful), quote & invoice (line items, tax, payments, email), queue + assigned + due-back date, badges, contacts, schedule, notes & diary,
  files & photos, and the job's **permit** and **materials**. Both open in a pop-up on the job: **Permit** adds or edits the job's
  Permit Progress record (details, documents, request inspection, note) or links an existing one; **Materials** builds the job's
  Inventory material list (search items, templates, quantities, notes). **Save & back to job** writes straight to Permit Progress /
  Inventory and returns to the job. Inventory looks jobs up in the CRM first (ServiceM8 as fallback).
- **Dispatch board**: one row per person, 7am–6pm, plus a week view. Click an empty spot or drag a job from "To schedule" to book it.
  Booking a quote turns it into a work order. Staff colours and who shows on the board: More → Staff.
- **Customers**: search, customer page with all their jobs and contacts.
- **Installers / techs** (login role `crew`, linked to their staff row under More → Staff, or matched by email/name): see "My jobs" for the next 7 days,
  open those jobs, get directions, check in / check out, add notes and photos. They can't see other jobs or change status.

- **Invoicing**: Ready to invoice (completed, not invoiced), Sent not paid (with balance owed), Paid, Quotes to send.
  On a job: add line items from **More → Materials** (your price list) or type your own, pick the tax rate, **Email quote** / **Email invoice**
  (the customer gets a link to a printable page; sent from info@ through Resend), **Record payment**, **View / print**.
  The wording at the bottom of quotes and invoices: **More → Quote & invoice wording**. Tables: `crm-db/002-invoicing.sql`.

- **Diary** (job page): one timeline, newest first, like ServiceM8's: notes, photos (shown as pictures) and files, bookings,
  status changes (a quote turning into a work order is shown as **Quote approved**), payments, quotes/invoices sent, and every
  text and email on the job, including **customer replies** and when an email was **opened**. Filter: texts & emails / photos & files / notes.
  Texts and emails come from ServiceM8's job message history (`sms.json` / `email.json`, refreshed each time the job is opened;
  also part of the full import). Status changes made in ServiceM8 are picked up by the hourly sync.
- **Email from the job**: pick a contact, write, attach the job's photos/files; sent through Resend from info@ with the user's name,
  replies go to the info@ inbox. Logged in the diary and copied as a note to the ServiceM8 job.
- **Text from the job**: opens the phone's Messages app with the number and message filled in, and logs it in the diary (and ServiceM8).
  ServiceM8's own sending API only works for registered ServiceM8 add-ons (OAuth), not this API key.
  Table: `crm-db/003-messages.sql`.

### Forms (More → Forms)

A library of PDF forms (DOH applications, operating permits, ATU agreements, checklists…) that fill themselves from a job.
- **Upload** a PDF, or a photo/scan of a paper form (turned into a one-page PDF in the browser). Stored in R2 `CRM_FILES` under `forms/`.
- **Set up** once: fillable PDFs have their blanks found automatically (outlined on the form) and matched to job data by name;
  for flat PDFs/scans, **Add a text box** and click where the writing goes (drag to move, set size/width). Each blank is filled with
  job / customer / permit / company data, **fixed text** (e.g. license #), **fill in when filling**, **always ticked**, or **leave blank**.
  **Try it on a job** checks it against a real job number.
- **Fill**: on a job, diary → **Form** → pick one → check/fill the values → **Preview** or **Save to job**. The finished, flattened PDF
  is saved on the job and shows in the diary as a Form (email it with the Email button). Installers can fill forms on their jobs too.
- Done in the browser with pdf-lib + pdf.js (`crm/vendor/`). Table: `crm-db/005-forms.sql`.

### Texting (Twilio)

Real two-way texting from the company number. Until it's connected, the Text button opens the phone's Messages app instead.
- **Send** from a job (Text button in the diary). Delivery status (sending / delivered / failed) shows on the text.
- **Replies** come in on `/api/crm/public/twilio/sms` (checked with Twilio's signature) and land in the job's diary, with any photos
  the customer texts saved to the job. The job is found by: the job we last texted that number from → an open job with that contact
  number → the newest job for a customer with that number. Otherwise the text waits in **Texts → Not on a job** (Move to job #).
- **Texts** page (top menu, red count = new replies) and a "New texts" card on Home. Opening a job marks its replies read.
- An email alert goes to info@ (change under More → Texting) for every incoming text. A copy of each text goes on the ServiceM8 job.
- Cloudflare secrets: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` (+1904…), optional `TWILIO_MESSAGING_SERVICE_SID`.
  In Twilio set the number's (or Messaging Service's) incoming message webhook to `https://septicspecialistsllc.com/api/crm/public/twilio/sms` (POST).
  Status callbacks (`/api/crm/public/twilio/status`) are requested automatically with each text. Table changes: `crm-db/004-twilio.sql`.

### Running side by side with ServiceM8

- More → ServiceM8 → **Start import** copies staff, categories, badges, queues, job templates, customers and contacts, every job, the schedule,
  notes and the list of job files. Re-running updates instead of duplicating. A ServiceM8 file is copied into R2 the first time someone opens it.
- While "running side by side" is on, changes made in the CRM (status, queue, badges, notes, contacts, new jobs and customers, bookings) are also sent
  to ServiceM8, new jobs get their number from ServiceM8 so both match, and anything changed in ServiceM8 is pulled in hourly (cron at :15).
- **Switch over** (same page) stops all reading from and writing to ServiceM8. New jobs then continue the job-number sequence.
- Uses the existing `SERVICEM8_API_KEY`.

### One-time setup

1. `npx wrangler d1 create septic-crm`, put its id in `wrangler.jsonc`, then `npx wrangler d1 execute septic-crm --remote --file crm-db/schema.sql`.
2. `npx wrangler r2 bucket create crm-files`.
3. Deploy, open `/crm/`, log in as an admin, More → ServiceM8 → Start import.

### Payment reminders (calls, texts, emails for unpaid invoices)

**Invoicing → 📞 Payment reminders** (and a card on each customer). Code: `worker/collections.js`. Table changes: `crm-db/017-collections.sql`.

- Tick which customers get reminders and how often (every N days, at least 3). Each customer can be set to call / text / email.
- While switched on, the 5-minute cron reminds ticked customers who owe money on an invoice older than the waiting period,
  only inside the calling hours (default Mon–Fri 8:15 am–7:00 pm Jacksonville time; can't be set outside 8 am–9 pm).
- Email and text: amount owed + a link to their statement page (`/api/crm/public/statement/<token>`) listing each unpaid invoice with View and Pay online.
- Call (Twilio voice, from `TWILIO_FROM`): automated message with the balance; voicemail gets a short message after the beep;
  **press 1** rings the office (setting "Press 1 rings"; must not be the Twilio number itself), **press 9** stops reminder calls for that customer.
  Replying STOP to a text stops texts (Twilio handles it).
- Everything is logged on the customer and in "Recent reminders". Jobs with no customer on them can't be reminded.

### Online payments (Stripe) and QuickBooks Online

Set up and checked under **More → Payments & QuickBooks** (admins). Code: `worker/payments.js`. Table changes: `crm-db/012-payments.sql`.

- **Customers pay online**: an emailed invoice's button becomes "View & pay your invoice", and the invoice page shows **Pay $… online**
  (Stripe Checkout: card, plus bank/ACH if it's turned on in Stripe). It always charges what's still owed.
- **Office**: on a job, **Card / bank payment** → *Take the payment now* (type in the card) or copy / text the pay link.
- When Stripe confirms the payment (`/api/crm/public/stripe/webhook`), it's recorded on the job (method Card or ACH, card brand and last 4 in the note),
  added to the diary, sent to ServiceM8 while side by side, emailed to the office (`PAYMENTS_NOTIFY_TO`, else `LEAD_EMAIL_TO`), and sent to QuickBooks.
  Stripe emails the customer a receipt. Bank payments are recorded when they clear (about 4 business days); a failed one is noted on the job.
  Refunds are done in Stripe; the job gets a note to adjust the payment.
- Cloudflare secrets: `STRIPE_SECRET_KEY` (a restricted key rk_live_… with Checkout Sessions: Write, PaymentIntents: Read, Charges: Read; test first with a sandbox key), `STRIPE_WEBHOOK_SECRET` (whsec_… from the webhook endpoint
  `https://septic-specialists-site.heath-a3a.workers.dev/api/crm/public/stripe/webhook` with events `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `checkout.session.async_payment_failed`, `charge.refunded`).

**Card processing fee (surcharge)** — More → Payments & QuickBooks → "Charge the fee" (up to 3%, credit cards only).
- When on, **Pay online** opens our own pay page (Stripe Payment Element) instead of Stripe Checkout. After the customer enters a card the
  CRM checks it (ConfirmationToken): credit cards get the fee, shown with the new total before paying; debit, prepaid and bank payments don't.
- The charge is a PaymentIntent with `amount_details[surcharge]` (Stripe public preview, API version 2026-03-25.preview), so Stripe's receipt lists the fee.
  The job records the invoice amount; the fee is in the payment note and the office email.
- Needs: `STRIPE_PUBLISHABLE_KEY` (pk_live_…), the secret key with PaymentIntents: Write + Confirmation Tokens: Read, and webhook events
  `payment_intent.succeeded` and `payment_intent.payment_failed`. Visa must be notified 30 days before surcharging (ask Stripe support).
  Refunds must include the fee (whole fee on a full refund, a matching share on a partial one).

**QuickBooks Online**
- Make an app at developer.intuit.com (Accounting scope), add the redirect URI `https://septicspecialistsllc.com/api/crm/public/qbo/callback`,
  put its Production keys in the secrets `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET` (`QBO_SANDBOX=1` to try a sandbox company), then **Connect to QuickBooks**.
- Pick the product/service for invoice lines (lines named exactly like a QuickBooks product/service use that one), a start date, and **Send automatically**.
- Then: an invoice goes to QuickBooks when it's emailed (customer found by name or created; invoice # = job #), is updated when its lines change,
  and every payment recorded in the CRM (online, check, cash…) becomes a QuickBooks payment against it, in Undeposited Funds. Removing a payment removes it there.
  Anything missed is retried hourly; **Send what's waiting now** does it on demand, and each job shows its QuickBooks status with a **Send to QuickBooks** button.
- Sales tax: the CRM's tax amount is sent as the invoice tax. If QuickBooks' automatic sales tax won't accept that, QuickBooks works it out and the job is flagged if the totals differ.
- **Turn off ServiceM8's own QuickBooks add-on before turning on "Send automatically"**, or invoices and payments land in QuickBooks twice.

### Still to come
The field forms (ATU report, closeout, install checklist), text/email templates and automatic
follow-ups, then the Google Play / App Store builds.

## Starting a permit from a job (county records + site plan)

On a job with no permit, tap **Start permit**. Type or confirm the property address and tap **Look up**:

- The address is found with the U.S. Census geocoder, then matched to the parcel in the **Florida Statewide Cadastral** layer (FL Dept. of Revenue / county property appraiser data, updated yearly).
- You get the **owner of record** (used as the applicant — never the customer), owner mailing address, county, parcel ID, legal description, section/township/range, and lot size.
- Existing buildings come from **FEMA USA Structures** outlines (approximate).
- The **site plan** is line art only: lot lines with each side's length, the street, north arrow, engineer's scale, and the existing building and/or a proposed house (width, depth, distance from the front line, left/right shift) with its distances to the lot lines. If the road is on the wrong side, tap **Street is on another side**.
- When you save, the site plan PDF goes into the permit (under **Application & Site Plan**) and the job's files, and the property data is kept on the job.

Agent and "submitted by" (default **Aqua Breeze Plumbing and AC**, 904-999-0087, info@septicspecialistsllc.com, title **Contractor**) are under **More → Permit applications**. The application date is the day the permit was started.

In **Forms**, a new "Permit application" group of blanks is available (owner of record, owner address, parcel ID, legal, S-T-R, lot size, agent, submitted by, title, date). Forms set up before this keep their old choices — open the form under More → Forms and switch the applicant/owner blanks to *Applicant / owner of record*. When a job has a site plan, filling a permit form offers **Add the site plan as the last page**.

Data sources are public and need no keys. Not a survey: lot lines are approximate and the yearly tax roll may lag a recent sale.

## Field Helper (/helper)

Photo, video and voice troubleshooting for the installation and service crews. A **Field Helper** tile on the portal, and **Field Helper** in a job's actions in the CRM (opens with that job attached). Code: `worker/helper.js` (`/api/helper/*`) and the `helper/` folder. The `helper_*` tables are created in the logins database on first use; pictures go in `crm-files` under `helper/`.

- **Pictures and answers:** Claude, using the existing `ANTHROPIC_API_KEY`, with web search for manuals and rules (same switch as the office assistant: `ASSISTANT_WEB = "0"` turns it off).
- **Video:** the phone takes 4 to 12 still frames from it, plus any spoken words. Claude can't see motion or hear a pump.
- **Voice:** Cloudflare Workers AI through the `AI` binding in `wrangler.jsonc` (no key). Workers AI has a free daily allowance shared by the account; past it, answers are read by the phone's own voice, and people can use the mic on the phone's keyboard.
- **Access:** on for every team login except inspectors. Turn it off for a person in Staff → Access. A person can only attach jobs they can see in the CRM. Customer names, phone numbers and prices aren't given to the helper.
- **Limit:** 60 questions a day per person; set `HELPER_DAILY_LIMIT` to change it.
- **Phone app:** needs microphone permission, which means a new build (`mobile/`).

## Training (/training)

Lessons in English and Spanish, one page: `training/index.html` (lessons are the `L` list; `K` says which lessons each course has: installer, service, driver, inspector; trainer notes are `TR`). A **Training** tile shows on the portal for every login; each role sees its own courses and the office sees all. The driver lesson `dump-station` describes the paper-ticket stopgap: rewrite it when the dump station receipt is built. It needs a team login. Checkmarks are kept on each person's phone; the official record is Staff → Training. When a button is renamed in an app, change the lesson too.

## Paralegal (/paralegal)

Notices of Commencement, Notices to Owner, final demand letters, Claims of Lien, releases and small claims papers, made from the CRM's jobs. Code: `worker/legal.js` (`/api/paralegal/*`), `worker/legaldocs.js` (the PDFs) and the `paralegal/` folder. The `legal_*` tables are created in the CRM database on first use.

- **Access:** admin and office staff who also have the Payments permission. Turn it off per person in Staff → Access.
- **Deadlines** count from the job's visits (pump-outs left out) until the office sets the first and last day: Notice to Owner 45 days from the first day, lien 90 days from the last day (warns at 45, due at 60, urgent at 75).
- **Approval:** demand letters, liens, releases and court papers stay a watermarked draft until an admin approves them. The balance is checked again at approval.
- **Weekday mornings (6:30):** prepares what's due from the records (drafts only) and emails the office the deadlines. Switch the email off in the app's Settings.
- **Agent:** uses `ANTHROPIC_API_KEY`. It can look up, fill in and prepare. It can't approve, file or mark anything done.
- **Certified mail (Stamps.com):** `worker/stamps.js`, REST API "SERA". Secrets `STAMPS_CLIENT_ID` and `STAMPS_CLIENT_SECRET` from developer.stamps.com, redirect address `<site>/api/paralegal/stamps/callback`, then Paralegal → Settings → Connect. Starts in practice mode (free sample labels). A person buys each label; tracking is checked on weekday mornings.
- **Nothing is filed automatically.** Recording is done in Simplifile and court filing at myflcourtaccess.com, by a person.

## Work orders, Pump truck (/pump) and Service (/service)
- **Work orders** (worker/workorders.js, table crm_work_orders): job #1210 is the customer, estimate and invoice. The work is 1210-1, 1210-2… one per kind (pump-out, service, ATU, install, dump truck). A booking makes its own. Each closes by itself. Closing all of them never completes the job, but completing the job closes what's open. Anyone on the job can open another. Pit receipts are numbered 1210-R1 so they don't look like work orders.
- **Sand planner** (CRM → Dispatch → Sand planner, worker/sandplan.js): installs by day up to 4 weeks out, which have sand, which need it, and which dump truck brings it. Drivers are picked under Trucks; a new truck means ticking its driver there and turning on Truck receipts in Staff → Access.
- **Front page** (portal/app.js, worker/frontpage.js): field crews see their next stop, the office sees "Needs you". First-day checklist and lessons are saved per login (staff_start). "Who's set up" shows the whole team.
- **One estimate follow-up per customer:** Service reminders skip anyone the CSR agent has a message for, and the agent skips anyone already followed up this week.
- **Two apps, one set of screens** (service/app.js, picked by window.SVC_APP): Pump truck for the driver, Service for the techs. ATU maintenance is under Service. Each has its own scoreboard. Installers and techs get Service by default, truck drivers get Pump truck (Staff → Access).
- **Which truck uses what:** the dump truck (sand pits) uses Truck receipts (/driver). The pump truck uses Pump truck (/pump): run, pick-ups, dumps, cancelling a pump-out.
- **Pump truck gauge and schedule** (worker/truck.js, service/gauge.js): how full the truck is, from pick-ups logged and not dumped (no sensor). Shown in Pump truck, the CRM dispatch board and the portal, and refreshed every 15 seconds. Pump schedule times each day with OSRM drive times (no live traffic, a percentage is added in Settings), dump trips and closed days. "Fit in a pump-out" finds openings. JEA's closed days are typed into Settings from their emails.
- Tank records, reminder drafts, ATU contracts, hauling log, pump routes, job profit, estimate options, renewals, scoreboard. Tables `svc_*` in septic-crm are created on first use (copy: crm-db/030-service.sql).
- Customers are never messaged automatically. Reminder emails need the switch in Service → Settings AND a person pressing Send.
- Customer login (/account) and the automated phone line are off until switched on in Service → Settings.
- ATU inspections: techs fill out the Florida biannual report at /service/#/inspect/job/ID (CRM job → ATU inspection). The PDF goes on the job and the visit goes on the state report. It also goes in the customer folder (CRM customer → Documents). "Email the county" sends the PDF to that county (addresses in Service → Settings) only when someone presses Send. MARS and owner-email dates are marked by the office.
- Phone line: Twilio number → Voice webhook (POST) `https://<site>/api/service/public/phone/voice`, then forward the office line to it after hours or on no answer.

## Take payments on site (Tap to Pay)

**Take payment** on a job, for people with "Take payments on site" switched on (Staff → Access; off for crew and drivers until you turn it on). They see the amount due, not the prices. Code: `worker/tap.js`, `crm/pay.js`; the Android part is `mobile/` → `TapToPayPlugin.kt`.

- **Scan to pay** works on any phone: the customer scans a code and pays on the normal pay page.
- **Card taps** need the Septic Team Android app. CRM → More → Payments & QuickBooks sets them to Off, Practice or On.
- Practice uses the secret `STRIPE_TEST_SECRET_KEY` (sk_test_…) and is never recorded on the job or in QuickBooks.
- On uses `STRIPE_SECRET_KEY`; a restricted key also needs **Terminal: Write**. The webhook event `payment_intent.succeeded` records the payment if the phone loses signal.
- One Stripe payment per job at a time: after a decline or a dropped signal the same one is reused, so a customer can't be charged twice.
- The tapped-card fee is separate from the online fee, because a fee can't be more than the card costs you.
