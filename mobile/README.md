# Septic Team – iPhone and Android app

The app opens the team portal (**septic-specialists-site.heath-a3a.workers.dev/portal** until septicspecialistsllc.com points at the new site; then change server.url in capacitor.config.json and rebuild) full screen, with the same logins.
Because it loads the live portal, **every change to the website shows up in the app straight away**; a new store
build is only needed when something in this folder changes (icon, name, permissions).

- App name: **Septic Team** · ID: `com.septicspecialistsllc.team` (same on both stores; can't be changed after the first upload)
- Built with Capacitor 9. Camera (VIN/barcode scanning, photos) and location (Get help pin, map) are switched on.
- No connection → a branded "No internet connection" screen with **Try again** and the office number.
- Icons and splash screens are made from the official logo (`assets/logo-source.png`, the full-size transparent PNG).
  To change them, update the files in `assets/` and run `npm run assets`.

## Tap to Pay (Android)

`TapToPayPlugin.kt` runs Stripe's reader; `crm/pay.js` is the screen and `worker/tap.js` sets the amount and records the payment.

- The **test APK** uses Stripe's pretend reader and works only in practice mode (CRM → More → Payments, needs `STRIPE_TEST_SECRET_KEY`).
- Real cards need a **store build** (Play internal testing), Android 13+, NFC on and Developer options off.
- iPhone: needs Apple's Tap to Pay entitlement first. Until then iPhones show the scan-to-pay code.

## Building (no Mac needed)

GitHub builds both apps: **Actions → Mobile apps**.

- Every push that changes `mobile/` makes an **Android test APK** (download it from the run's *Artifacts* and install it
  on an Android phone) and checks the iPhone build.
- **Run workflow** with *release* ticked makes the store builds once the secrets below are added.

## Secrets (GitHub → Settings → Secrets and variables → Actions)

**Google Play** – an upload key, made once and kept safe (losing it means asking Google to reset it):

| Secret | What |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the upload keystore (`.jks`), base64 |
| `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_PASSWORD` | its passwords |
| `ANDROID_KEY_ALIAS` | its alias (e.g. `upload`) |

**Apple** – App Store Connect → Users and Access → Integrations → App Store Connect API → generate a key with **Admin** access:

| Secret | What |
|---|---|
| `APPLE_TEAM_ID` | 10-character Team ID (developer.apple.com → Membership) |
| `ASC_KEY_ID` / `ASC_ISSUER_ID` | shown next to the key |
| `ASC_KEY_P8_BASE64` | the downloaded `AuthKey_XXXX.p8`, base64 |

Xcode signs the app in the cloud with that key, and the build goes straight to TestFlight.

## Meta glasses

The app connects to Ray-Ban Meta, Oakley Meta and Meta Ray-Ban Display glasses with Meta's Wearables Device Access Toolkit 1.2.0
(`MetaGlassesPlugin.kt` + `GlassesCamera.kt` on Android, `MetaGlasses.swift` on iPhone). The page side is `portal/glasses.js` on the
website, so changes there need no new app build. Needs Android 10+ or iOS 17.2+ and the Meta AI app on the phone.

- **Our own test pairs:** verify the company at wearables.developer.meta.com, name the test accounts, then turn on Developer Mode in
  the Meta AI app. The app's ID can stay 0.
- **Everyone else:** register the app there (Android package and iPhone bundle ID above, link `septicteam://`), submit it for Meta's review,
  add the two secrets below, and make new store builds.

| Secret | What |
|---|---|
| `META_WEARABLES_APP_ID` | the app's ID from the Wearables Developer Center |
| `META_WEARABLES_CLIENT_TOKEN` | its client token |

Every push runs the app in an Android emulator against Meta's simulated glasses (`GlassesTest.kt`).

## Store checklist

1. Apple: App Store Connect → My Apps → **+** → New App, bundle ID `com.septicspecialistsllc.team`.
   Google: Play Console → **Create app** → upload the first `.aab` by hand (Internal testing).
2. Privacy policy: https://septic-specialists-site.heath-a3a.workers.dev/privacy-policy
3. Reviewer login: make a demo login (Staff → Add employee) with sample data and put it in the review notes —
   both stores need to get past the login screen.
4. Staff-only: Apple **Unlisted** distribution (request it after the app is set up) or Google Play **private / internal
   testing** keeps it out of public search.
5. Screenshots: iPhone 6.9" and Android phone shots of the portal, CRM, Fleet and the scanner.
