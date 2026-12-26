# ACS mobile apps

The iOS and Android projects share the web interface in ../public. The provisional app identifier is `app.atlcs.students`. No signing credentials are included. The native shell targets the live https://atlcs.app service. Use test accounts only. Browser tests intercept all network requests and use fixtures.

Run from this directory with Node 24+ and local Google Chrome.

```sh
npm ci
npm test
npm run sync
npm run ios
npm run android
```

Run the last two commands separately on a Mac with full Xcode and Android Studio respectively. Android needs SDK 37 and a compatible JDK. Repeat sync after changing public files. The sync command stages the current working copy, including uncommitted edits. Review it before distributing any build.

The mobile build replaces browser startup and shell updates in the generated copy. Protected content stays on the Worker. The fetch adapter uses CapacitorHttp for API and protected file requests. The web release is independent.

## Offline reading and singing

After sign-in the app saves the Recovery Version and syncs Songbase in the
background. In Read → Bible settings choose a translation and use Download or
Resume. Each book is checked against the build digest before its saved copy is
replaced. Sing shows the saved song count and offers a refresh. The snapshot
contains Songbase lyrics and indexes. Personal practice recordings and community
attachments have their own storage rules.

Both platforms use account-scoped IndexedDB in the app WebView. The app requests
persistent storage where supported. The OS can still reclaim data. Access follows
the existing 24-hour offline profile window. Sign-out clears that account's
library. Reconnect and sign in to download it again. No protected books or song
catalogs are distributed in the app package.

## Release preparation

See [Release checklist and store copy](RELEASE.md). The native builds use the ACS artwork in assets/logo.png. The icon and launch resources were generated with @capacitor/assets using #252525 as the background. The mobile shell maps shared links to https://atlcs.app, routes protected DOM resources through CapacitorHttp, and stores iOS API snapshots and fallback recording bodies in IndexedDB. Sign-out purges account snapshots separately from explicit recording downloads.

## Verification

Run `npx playwright-core install webkit` once, then `npm run test:webkit` for the WebKit version of the fixture tests. These tests do not load Capacitor or exercise native cookies.

After syncing, use Android SDK Platform 37.0 and Build Tools 36.0.0 with JDK 21. From `mobile/android`, run `./gradlew assembleDebug testDebugUnitTest`. With a device or emulator connected, run `./gradlew connectedDebugAndroidTest` to inspect the actual installed assets.

For iOS, install the iOS platform and a simulator runtime in Xcode, then run the App scheme on a simulator. Verify the native cookie and media flows separately from browser fixtures.

### Account lifecycle tests on simulators

Start a simulator or emulator first. From this directory, run one at a time.
Use the UUID or serial from the listing in place of the examples.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcrun simctl list devices booted
npm run test:session -- ios 87670588-6C9F-4AED-BDB8-D023FCF3E018

export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
adb devices
npm run test:session -- android emulator-5580
```

Each run syncs the ordinary projects and makes a temporary debug copy with a
unique application ID. It creates a disposable SQLite preview and a synthetic
account. Only the temporary Android manifest permits plain HTTP for the loopback
test. The test submits the account forms programmatically and checks the live
profile, protected book list and local profile state. It saves all 66 books of the Recovery Version
and KJV and a synthetic Songbase entry. A cold start with fetch blocked verifies
all 132 books, saved counts, lyrics, search and the reader and song views. The
next online launch checks the main tabs and verifies sign-out clears storage.
It uninstalls the temporary package and deletes the preview database on exit.

This verifies local HTTP behavior. Production HTTPS cookies, device keyboards,
real user gestures, full catalog performance and airplane mode on physical phones require separate checks.

## Native push release checks

Run `npm run check:push` from mobile. Keep signing files and service credentials outside Git. The bundle ID, package, APNs topic and Firebase client must match `app.atlcs.students`.

- Select the Apple development team in Xcode and provision Push Notifications for this App ID. Check the signed aps-environment entitlement against the bridge before testing. Debug uses the sandbox and distribution expects production.
- Place the matching Firebase Android client file in `android/app/google-services.json`. Enable FCM HTTP v1 for the project.
- Store JSON in the Worker secrets manager. ACS_APNS needs teamId, keyId and privateKey (PEM). ACS_FCM needs project_id, client_email and private_key (PEM) from a service account authorized to send messages to this project. Never paste credentials in chat.
- Apply migration 0210 with the release. Run `npm run sync` and build signed apps. Verify registration, the test alert, background and cold-start notification taps, unread badges, revocation, and account switching on physical devices. Test a distribution-signed iOS build as well as Debug.
- Run `node tests/message-notes.mjs` for the recording notes browser fixtures.
