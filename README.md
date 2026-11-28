# UstaTap

UstaTap is a portfolio marketplace for finding local tradespeople in Azerbaijan. The Expo app targets iOS and Android and also runs in the browser. The same browser build provides the administration dashboard.

## Run locally

Requires Node.js 24 or newer. In Windows PowerShell, run these commands from the app folder.

```powershell
npm.cmd ci
npm.cmd run demo
```

On macOS and Linux, run `npm ci` followed by `npm run demo`. The demo command builds the web app and starts its API. When updating an existing demo, stop the API with Ctrl+C and keep the `data/` folder to retain test accounts and messages.

Open `http://localhost:8787`. The local API serves the exported web app and uses a persistent SQLite database under `data/`. Guest browsing works immediately. The default development database contains fictional profiles, completed projects and reviews. Portfolio and profile images in the demo are generated illustrations of fictional listings.

| Demo role | Email | Password |
| --- | --- | --- |
| Approved customer | `customer@ustatap.test` | `UstaTapDemo2026!` |
| Approved professional | `usta@ustatap.test` | `UstaTapDemo2026!` |
| Administrator | `admin@ustatap.test` | `UstaTapDemo2026!` |

Register a new test user with email or mobile phone, enter the code shown by the demo, then approve the verified registration using the admin account. Sign in as the new account to test contact or messaging. Approval status is refreshed automatically while signed in. Use the globe in the header to switch between Azerbaijani, Russian, English, Turkish and Simplified Chinese. Saved professionals and language preferences stay on the device.

## iOS and Android development

Keep the API running. Start Metro using the API address reachable from your device:

```sh
EXPO_PUBLIC_API_URL=http://192.168.1.10:8787 npm start
```

Replace the example with your computer's LAN address. Use a development build or a matching Expo Go client. For a remote device, use an HTTPS development API URL that it can reach. The iOS simulator requires macOS and Xcode. Android emulators need the Android SDK. When running the Expo web development server separately, set `EXPO_PUBLIC_API_URL=http://localhost:8787`.

## Workflows

- Browse and save professionals as a guest. Search by keyword or category, filter by city and its districts or villages, and sort by rating or price.
- View project photos, leave guest ratings or comments, and report inappropriate profiles, projects or reviews.
- After account verification and approval, customers can request the contact details a professional has provided and open a private chat. Both roles receive live message notices and unread counts. Web chat opens in a floating window with minimize, maximize and close controls. Chat includes reporting, blocking and persistent history.
- Customers land on the homepage after sign-in. Both account types can upload, replace or remove their profile photo. Professional photos appear in public listings. A customer's photo stays in their own account.
- Professionals land on their own profile when they sign in. They manage their portfolio, availability, contact details and messages there. A free portfolio has five project slots, with a maximum of five photos per project. The configured packages add two, five or seven slots after confirmation. The current model supports a single active upgrade.
- Administrators receive live alerts for verified registrations. Use **Manage operators** to create operators and assign registration approval and complaint-based blocking separately. Operators open the shared dashboard from **Profile**. The block action is attached to an open complaint and requires a reason. Full administrators manage accounts, registration rejections, and other complaint decisions. Staff with complaints access receive live pop-ups. The audit log links blocks to their complaints.
- Users can delete their account from the account screen. The hosted browser build also provides the `/account-deletion` entry point.

Availability saves as soon as it is selected. Customers can choose Online, Offline or Away. Professionals can also choose Busy. A connected account becomes Away after 15 minutes without activity unless it was set to Offline. Each session expires after two hours of inactivity. A separate device can remain signed in if it is active. Phone forms default to Azerbaijan (+994) and validate the number for the selected country.

Commercial decisions use configurable defaults. Numeric service prices are presented as starting prices in AZN. Package prices are unset by default. The location catalog is a starter dataset. The app preserves the original language of user-written content.

## Checks

```sh
npm run typecheck
npm test
npm run build:web
npm run build:mobile
```

The mobile export checks the production bundles for both platforms. The [release guide](docs/RELEASE.md) describes signed builds and store submission, including the backend, production verification provider, package billing, and policy requirements.
