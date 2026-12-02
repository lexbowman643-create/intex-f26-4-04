# SRCA Field for Android (Trusted Web Activity)

The Android app is the existing field app (`https://staff.4-04.is404.net/app/`)
opened full-screen by Chrome, packaged with Google's Bubblewrap tool. There is
no second codebase: clock-in, offline reports, photos, sync and sign-in are the
same web app, and every deploy updates the Android app at once.

- Always point it at `https://staff.4-04.is404.net`, never the
  `*.elasticbeanstalk.com` address: the server only answers its own hostnames
  (421 otherwise) and the HTTPS certificate only covers them.
- Package name: `org.srca.field`. Don't change it after the first install or
  release; Android treats a new name as a different app.

## Digital Asset Links (server side)

Android hides Chrome's address bar only if the staff site vouches for the app at
`https://staff.4-04.is404.net/.well-known/assetlinks.json` (`lib/assetlinks.js`).
It's built from two Beanstalk environment properties:

| Property | Value |
| --- | --- |
| `ANDROID_APP_PACKAGE` | `org.srca.field` |
| `ANDROID_APP_SHA256` | the signing key's SHA-256 fingerprint (`AB:CD:…`, 32 pairs). Comma-separate several, e.g. add Google Play's app-signing key if the app is published there. |

Without them the file is a 404 and the app still works, with an address bar.
The public host never serves the file.

## Building (WSL)

Bubblewrap needs Node, a Java 17 JDK and the Android SDK. On first run it offers
to download the JDK and SDK into `~/.bubblewrap`; say yes.

```bash
npm install -g @bubblewrap/cli
mkdir -p ~/intex-f26-4-04/android && cd ~/intex-f26-4-04/android
bubblewrap init --manifest https://staff.4-04.is404.net/app/manifest.webmanifest
bubblewrap build
```

`init` asks questions; answers that matter:

- Domain `staff.4-04.is404.net`, URL path `/app/`
- Application ID (package) `org.srca.field`, name `SRCA Field`
- Signing key: let it create `android.keystore`. **This key is the app's
  identity.** Keep the file and both passwords somewhere safe outside the repo
  (they are git-ignored). If it's lost, installed copies can't be updated.

`build` produces `app-release-signed.apk` (to install directly) and
`app-release-bundle.aab` (for the Play Console).

Get the fingerprint for `ANDROID_APP_SHA256`:

```bash
keytool -list -v -keystore android.keystore -alias android | grep SHA256
```

## Installing on a phone

Copy the APK to Windows (`cp app-release-signed.apk /mnt/c/Users/<you>/Downloads/`),
move it to the phone, open it and allow "install unknown apps" for that file app.
The phone needs Chrome (or another browser that supports Trusted Web Activities).

Check: the app opens with no address bar (if one shows, the asset-links
properties or fingerprint are wrong), sign-in and MFA work, clock in and save a
report in airplane mode, then sync when back online.

Phones that used the old field app on the public host must migrate their unsent
work first (see `docs/hostname-separation.md`, "Field device migration").

## Updating

Web changes need nothing: the app loads the live site. Rebuild only to change the
name, icon, colors or start address: bump `appVersionCode` in
`twa-manifest.json`, then `bubblewrap update && bubblewrap build`, signing with
the same key.
