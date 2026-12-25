# Opervia mobile — React Native and Expo

The native workspace is `apps/mobile`. It targets Android and iOS using Expo SDK 58, supports Expo Go during development, and includes EAS development, preview APK and production store-build profiles. This is a separate React Native interface, not a WebView. Web, desktop and mobile must point to the same ERP server/database to share data.

## Appearance

Settings ? Appearance offers Light, Dark and System with a saved device preference. Colors follow the organization?s Classic, Maritime or Woodland branding. The footer uses labeled icons, and the password eye control toggles visibility. Cards, forms, menus, notifications and status bars follow the chosen mode.

## Included

- Session login, secure session restoration, sign-out, organization/branch switching and permission-gated navigation.
- Dashboard metrics and alerts; stock search by product/SKU and warehouse, lots and expiry, permission-controlled costs.
- Sales invoices and returns with daily, weekly, monthly and custom date filters.
- Cashbook by cash account, day book (posted journal register), profit and loss and the existing operational report catalog.
- CSV sharing using the native share sheet. Operational exports come from the API across all matching rows; financial exports use the complete returned statement. `reports.export` is required.
- Product/variant retail price editing, effective dates, price history and review before saving.
- Create product, brand or category promotions; edit terms and dates, start today, and delete with confirmation. Editing an existing promotion retains its saved membership. Promotions activate automatically during their inclusive date range; there is no invented active flag.

The notification feed checks every two seconds while the app is active, displays new transaction alerts, and refreshes business queries. Other reads refresh every 30 seconds and on returning to the foreground. Background alerts use Expo Push Service when configured. Desktop transactions appear after committing to the same server; offline desktop work appears after synchronization. Mutations use the existing server rules and audit trails. Same-day price changes follow existing effective-date restrictions; the app shows the earliest new price date. Existing posted receipts remain unchanged.

## Run locally on a phone

Use the repository's Node 26 / pnpm 10.34.9 toolchain. On Windows where PowerShell blocks `pnpm.ps1`, use `pnpm.cmd`.

1. Run `pnpm install --frozen-lockfile` from the repository root.
2. Copy `apps/mobile/.env.example` to `apps/mobile/.env`. Set `EXPO_PUBLIC_API_URL` to `http://<computer-LAN-IP>:<API_PORT>/api/v1`. Use the API port in the root `.env` (this workspace currently uses 4000). Do not put database credentials or passwords in any `EXPO_PUBLIC_*` variable.
3. Ensure the normal local PostgreSQL database is running and already migrated. Apply migration `0027_soft_nico_minoru` with `pnpm db:migrate` to the local development database. No separate mobile database is used.
4. Run `pnpm mobile:api` in one terminal. It runs the local API on the LAN without modifying the root `.env`. Stop any existing API on the same port first. This launcher explicitly uses development mode and non-secure local cookies; use it only on a trusted development network.
5. Run `pnpm mobile:start` in a second terminal. Scan Expo's QR code using Expo Go on Android or the iPhone camera. The phone and computer must be on the same Wi-Fi. Allow the API/Metro ports through the local firewall if prompted. A Metro tunnel alone does not make the API reachable.
6. Sign in with an existing ERP user. The app never stores the password.

An Android emulator can reach the host using `http://10.0.2.2:<API_PORT>/api/v1`. An iOS simulator runs on macOS; Windows supports physical iPhone testing with Expo Go and remote iOS builds through EAS. Restart Expo after changing its `.env`.

The app stores the session cookie and biometric/notification preferences in Expo SecureStore, keyed by the API URL. CSRF material and report/query data stay in memory. Native HTTP is centralized in `@erp/api-client`, permits only the configured API origin/path, refuses redirects, and keeps browser authentication protections in place. Logout revokes the server session and clears local credentials. There is no offline business-write queue. Downloads temporarily use the app cache and are deleted after sharing; recipients retain their shared copy.

## Biometrics and transaction notifications

The UI uses the same Opervia logo asset as the web app and reads the current organization's saved logo. Settings offers Face ID or fingerprint sign-in when supported by the device. Enabling it moves the existing session into OS-protected storage with authentication required. Backgrounding locks the app, clears in-memory credentials and queries, and requires unlocking again. Password sign-in remains available if biometrics are cancelled, changed or unavailable. Biometrics never extend the server's two-hour idle or twelve-hour absolute session limits.

The Notifications tab offers Today, This week, This month and custom dates, plus pagination. History is read from committed audit events with organization, branch and per-module permission filtering (organization-wide events remain visible in a selected branch); it never exposes raw audit payloads. Supported events include sales/returns/voids, purchasing, inventory, cash/bank, journals, payroll, price changes and promotions. Draft edits and login events do not generate transaction alerts.

For background push:

1. Link the app to an owned EAS project and set `EXPO_PUBLIC_EAS_PROJECT_ID` in the mobile environment.
2. Configure Android FCM v1 and Apple APNs credentials for that project, then build and install the development client.
3. Set `MOBILE_PUSH_ENABLED=true` on the API. If enhanced Expo push security is enabled, set server-only `EXPO_ACCESS_TOKEN` too. Never put that token in an EXPO_PUBLIC variable.
4. Sign in and enable Transaction alerts in Settings. The app requests OS permission and registers this phone against the authenticated session. The preference is restored for that user on subsequent logins and workspace changes.

The worker polls every two seconds, submits generic lock-screen messages, serializes duplicate submissions per device and retries failed submissions after a minute. Expo tickets are persisted; receipts are checked after fifteen minutes. Unregistered devices are removed, and failed/unknown receipts produce a sanitized operational warning. Expo acceptance is not proof of device delivery. Full transaction history remains available even if push is delayed or denied. Revoked, expired or unauthorized sessions do not receive new submissions. An alert already handed to the provider cannot be recalled.

Expo Go supports the ordinary screens and foreground notification feed. Face ID and remote push require a development build; settings shows an unavailable message when those features cannot run. Use real Android and iPhone devices to verify biometric cancellation, password fallback, background lock, push permission refusal, tap-to-open, logout and branch isolation. See [Expo biometric limitations](https://docs.expo.dev/versions/latest/sdk/local-authentication/) and [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/).

## Builds and store delivery

`pnpm mobile:build` generates Android and iOS JavaScript/Hermes bundles; it does not create a signed app package. Use EAS for APK/AAB/IPA builds:

```sh
cd apps/mobile
npx eas-cli login
npx eas-cli init
npx eas-cli build --profile preview --platform android
npx eas-cli build --profile production --platform all
```

For a native development client use `eas build --profile development --platform android` (or `ios`), install the result, then `pnpm start:dev-client`. The default start command explicitly selects Expo Go. Expo Go requires no EAS account.

Before production builds, configure EAS environment variables `EXPO_PUBLIC_API_URL` with the deployed HTTPS API, `MOBILE_ANDROID_PACKAGE` and `MOBILE_IOS_BUNDLE_ID` with identifiers owned by the publisher. The config rejects production builds without them. Configure production API cookies/TLS normally. Set `EXPO_PUBLIC_EAS_PROJECT_ID` to the project ID from `eas init`; identifiers and signing credentials are deliberately not invented.

Store publication still needs the owner's Expo/Google Play/Apple developer accounts, signing, final icons/screenshots and privacy/support URLs, device acceptance and review of current store requirements. No build upload, store submission, deployment or release approval is performed by this change. Financial policies continue to require the repository's owner/accountant production signoff.

## Verification

```sh
pnpm --filter @erp/mobile typecheck
pnpm --filter @erp/mobile lint
pnpm --filter @erp/mobile test
pnpm --filter @erp/api-client test
pnpm --filter @erp/mobile exec expo install --check
pnpm mobile:build
pnpm --filter @erp/web exec playwright test e2e/mobile-api.spec.ts
pnpm contracts:check
pnpm test:architecture
```

The Playwright scenario uses the repository's disposable `erp_e2e` database and a real API. It exercises the native transport with generated functions and checks a separate browser sees the price/promotion changes. It is not an on-device native UI test. Actual results and outstanding checks are recorded in `IMPLEMENTATION_STATUS.md`.

Device acceptance must cover Android and iPhone login/relaunch/logout, organization isolation, background/foreground refresh, lost connectivity, date ranges, CSV sharing, decimal keyboard, pricing, promotion conflict errors and screen-reader/touch navigation. Expo Go, secure storage and the native share sheet cannot be certified by a Node test or bundle export.

References: [Expo monorepos](https://docs.expo.dev/guides/monorepos/), [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/), [Expo SDK](https://docs.expo.dev/versions/latest/).
