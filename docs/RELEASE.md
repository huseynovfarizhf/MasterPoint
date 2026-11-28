# UstaTap release guide

## Release status

UstaTap uses Expo and React Native for the iOS and Android apps. The same project exports a web build for desktop administration. The EAS preview profile produces an Android APK for direct install and an internal iOS build for registered devices. The EAS production profile is configured for store builds. Signed distribution requires the product owner's Expo, Apple and Google accounts.

The implementation includes public professional discovery, reviews and reporting, account verification and approval, portfolios, private contact and text chat, moderation, and in-app account deletion. The development database uses fictional profiles and displays sample verification codes. Production needs a fresh database, a live verification provider, approved marketplace policy, and store signing. Use the starter location catalog for a pilot and confirm coverage before broad rollout.

## Deploy the API and admin web application

1. Provision a Node.js 24+ host and a persistent writable disk. Run a single API instance initially. The SQLite database holds user records, chat, moderation data and portfolio images. Use separate demo, staging and production volumes. Set up encrypted backups, restore tests and retention policies before onboarding real users. Use SQLite-aware backups that include committed WAL data.
2. Build the web app with `npm ci --include=dev` and `npm run build:web`, then run `npm run api` with the production environment. Serve the resulting `dist` behind HTTPS along with the API, preferably on the same origin. Preserve request timeouts for image uploads and keep event streams unbuffered. Limit direct access to the application port and monitor signup, OTP delivery, chat and disk usage.
3. Set `NODE_ENV=production`, `USTATAP_DEMO_MODE=0` and a fresh `USTATAP_DB_PATH` in the API process. A database seeded in demo mode is rejected in production. Create staging independently of any demo data.
4. Deploy a verification webhook that accepts HTTPS JSON POST requests with `method`, `recipient`, `purpose` and `code`. Send the code via email for `method=email` and SMS for `method=phone`. The purposes are `verify`, `recover` and `login`. Return a 2xx response after accepting delivery and preserve the secrecy of codes and recipients in logs.
5. Configure `USTATAP_VERIFICATION_WEBHOOK_URL` and a persistent, randomly generated `USTATAP_OTP_SECRET` of at least 32 characters. Set `USTATAP_VERIFICATION_WEBHOOK_TOKEN` and require the matching bearer token on the webhook. These are server secrets. Put them in your deployment secret manager.
6. Bootstrap the first admin with `USTATAP_ADMIN_EMAIL` and a unique `USTATAP_ADMIN_PASSWORD` of at least 14 characters. After a successful bootstrap, remove the password from the service configuration. Configure email delivery for the administrator's sign-in verification. Public registration creates only customer and professional accounts.
7. Set the public `EXPO_PUBLIC_API_URL` for native builds to the HTTPS API origin, with no `/api` suffix. Expo embeds this address in the client. Keep it unset for a same-origin web build.

The server binds to `0.0.0.0:8787` by default. Use `USTATAP_HOST` and `USTATAP_PORT` to override the bind address and port. `PORT` is a fallback. `USTATAP_DATA_DIR` controls the default database directory when `USTATAP_DB_PATH` is unset. For a separately hosted web frontend, set `USTATAP_CORS_ORIGINS` to the exact browser origins as a comma-separated list. Verify `/api/health` reports `ok: true` and `demo: false` for the release backend.

The admin dashboard currently shows up to 250 recent records per section, prioritizing pending or open work. Plan for searchable history as moderation volume grows.

## Live updates and mobile push

Keep the authenticated SSE endpoint `/api/events` unbuffered at the HTTPS reverse proxy. Allow a long-lived connection and forward request authentication headers. Test browser chat, unread badges and the activity dashboard across separate accounts. The app retries a broken stream and refreshes visible data while reconnecting.

Foreground message alerts and unread counters work with the live API. Desktop alerts are optional in a supported browser over HTTPS or localhost while the tab remains open. Native background push requires a linked EAS project, Apple APNs and Android FCM credentials, a signed build, and device notification permission. Set `USTATAP_EXPO_PUSH_ENABLED=1` on the API and permit HTTPS access to `exp.host`. If the Expo project requires push security, set `USTATAP_EXPO_ACCESS_TOKEN` in the server's secret manager. From the account page, enable device message notifications and test with two accounts on physical devices. The app uses generic lock-screen text and opens the authorized conversation when the recipient taps the notification.

Administrators can grant operators registration approval and complaint-based blocking independently, or assign view-only access to either queue. Operator blocks require an open complaint, its eligible reported account, and a reason. The audit log links the action to its complaint. When upgrading an existing database, registration decision permission becomes approval permission. Existing complaint decision permission becomes complaint viewing until an administrator explicitly grants blocking. Verify the audit log and email code delivery for staff sign-in.

## Portfolio upgrades and store billing

Free accounts have five project slots. The web demo can exercise admin-confirmed upgrade requests. Native release builds hide the manual payment form. Extra portfolio capacity is a digital feature consumed in the app. Before public release, verify the production API also disables manual upgrades, or implement StoreKit and Google Play Billing with server-side purchase verification, restore and refund handling. Keep payment amounts unset until the owner confirms pricing. The manual confirmation flow records an external reference for admin review. [Apple in-app purchase rules](https://developer.apple.com/app-store/review/guidelines/#in-app-purchase) · [Google Play payments policy](https://support.google.com/googleplay/android-developer/answer/9858738)

## Prepare storefront accounts and signing

- Enroll the publisher in the Apple Developer Program and Google Play Console. Complete the required identity, organization and contact verification, including a D‑U‑N‑S number when requested. A publisher account holder must accept the relevant agreements. Record the legal publisher name and support contact.
- Create the EAS project under the publisher's Expo organization. Confirm ownership and availability of the iOS bundle ID and Android application ID. Both currently default to `com.ustatap.app` in `app.json`. Choose the final IDs before the first store upload and keep them for subsequent releases.
- Create the corresponding App Store Connect and Play Console listings. Set up Apple signing credentials and turn on Play App Signing. Store signing materials and any submission keys in EAS or the publisher's secret manager.
- Publish public HTTPS privacy, terms and support pages. Describe contact and login data, account details, photos, discoverable review names and locations, chat, complaint data, OTP vendors, backups, deletion and retention. Verify the deployed web app's `/account-deletion` flow and supply its public URL in Play Console. Set `EXPO_PUBLIC_PRIVACY_URL`, `EXPO_PUBLIC_TERMS_URL` and `EXPO_PUBLIC_SUPPORT_URL` to make those HTTPS pages available from the account screen.
- Set the policies for objectionable content, complaint review and removals. Review the in-app community rules, confirm that their version and terms link cover public reviews, profiles, portfolios and chat, and staff moderation. The app prompts for acceptance before contributions and the API checks the submitted rules version. Chat supports user blocking and reporting. Verify both controls in the release candidate. [Apple user-generated content rules](https://developer.apple.com/app-store/review/guidelines/#user-generated-content) · [Google Play user-generated content policy](https://support.google.com/googleplay/android-developer/answer/9876937)
- Supply localized descriptions and current screenshots, choose content ratings and markets, and complete App Store privacy, export compliance and Google Play Data safety forms. Provide approved reviewer credentials and steps for both account roles so review can reach protected functionality. [Apple account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/) · [Google Play account deletion](https://support.google.com/googleplay/android-developer/answer/13327111)

## Build and validate

From the repository, run the local checks before generating signed builds.

```sh
npm ci --include=dev
npm run typecheck
npm test
npm run build:web
npm run build:mobile
```

The multi-platform export verifies Android and iOS JavaScript bundling. Use EAS builds to verify native compilation, signing and device installation. Check current [Apple submission requirements](https://developer.apple.com/news/upcoming-requirements/) and [Google Play target API requirements](https://support.google.com/googleplay/android-developer/answer/11926878) against the effective EAS build toolchains.

After authenticating as a publisher collaborator, link the repository to the EAS project and set `EXPO_PUBLIC_API_URL` in the EAS `preview` and `production` environments to their respective HTTPS API origins. Use a staging API for preview builds so testers exercise verification without accessing production data. [EAS Build setup](https://docs.expo.dev/build/setup/) · [EAS environment variables](https://docs.expo.dev/eas/environment-variables/)

```sh
npx eas-cli@latest init
npx eas-cli@latest build --platform all --profile preview
npx eas-cli@latest build --platform all --profile production
```

Install the preview builds on physical Android and iOS devices. Exercise signup by email and phone, approval, discovery and locale changes, portfolio photo upload, guest reviews and reporting, chat across two accounts, blocking and deletion. Check unavailable network and permission recovery. Test the signed production builds via TestFlight and Play internal or closed testing, using approved test credentials. Meet Play Console's account-specific testing requirements before applying for production access.

## Submit and publish

Upload the signed iOS build to App Store Connect and the Android App Bundle to Play Console. EAS Submit can upload to App Store Connect with authorized credentials. Google's publishing API requires the first build to be uploaded manually, after which an authorized service account can upload with EAS Submit. The `production` submit profile is provided in `eas.json`. [EAS Submit](https://docs.expo.dev/submit/introduction/)

Choose the reviewed builds in the publisher consoles, provide release notes and reviewer instructions, and submit for review. Store listing approval and the publisher's release action are needed before the app can be downloaded by the public. A staged rollout allows the team to monitor registration, OTP delivery, support requests and crash rates.
