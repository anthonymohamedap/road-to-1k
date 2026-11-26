# Road to 1000 HSPU

Installable web app with Firebase for login and data. No build step.

## Files
- `index.html` – the tracker
- `firebase-config.js` – your Firebase web config + one-time import of earlier days per name
- `firestore.rules` – security rules: signed-in users read everything, each person writes only their own document
- `manifest.webmanifest`, `service-worker.js`, `pwa.js`, `icons/` – app installation and offline app shell
- `tracker-outbox.js` – local profile cache and pending sets in IndexedDB
- `tracker-progress.js`, `tracker-progress.css` – training calendar, weekly totals and pace targets

## Setup
1. Create a Firebase project and add a **Web app**. Copy its config into `firebase-config.js`.
2. **Authentication** → Sign-in method → enable **Google** and select the project support email. Enable **Email/Password** with **Email link (passwordless sign-in)** for the fallback.
3. **Firestore Database** → create a database (production mode) → Rules → paste `firestore.rules` → Publish.
4. Deploy this folder to Vercel (`vercel --prod`, or import the repo). No framework, no build command.
5. In [Firebase Authentication Settings](https://console.firebase.google.com/project/road-to-1000-d2c10/authentication/settings), select **Link accounts that use the same email** under **User account linking**. Under **Authorized domains**, add the exact site host. For the production site, use `road-to-1k-omega.vercel.app`; add any custom or preview host that should support sign-in.
6. Open the site and sign in. A new profile named Anthony, Stevli, or Tobi can import the matching history from `SEEDS`.

Console labels can shift between Firebase versions; the features you need are Google sign-in, email link sign-in, Firestore, and authorized domains.

## Good to know
- Anyone who has the URL can sign in and join the crew. To restrict it, add an email allowlist to the rules, e.g.
  `request.auth.token.email in ['a@x.com', 'b@y.com']` on both `read` and `write`.
- Use **Sign in with Google** with the same email as your existing logbook. If Firebase asks you to use your old sign-in method, use the email link once and select **Connect Google** inside the tracker. Linking adds a sign-in method to the existing Firebase account and keeps the same logbook.
- For the email fallback, open the link from your inbox. If you switch devices or browsers, confirm the email address that received it. The resend button waits 45 seconds after a successful request. Firebase also enforces its own [project email limits](https://firebase.google.com/docs/auth/limits).
- Use **Install app** if your browser offers it. On iPhone, open the tracker in Safari and use **Share → Add to Home Screen**. If an email link opens in Safari instead of the installed app, copy the unredeemed link and use **Open an email link here** in the installed app.
- Open your tracker while online at least once to make the app and your training history available offline. New sets are queued on your device per account and synced while the tracker is open and connected. Training plan edits and undo require a connection.
- Each device records its last synced queue sequence in `setSync`, so the same queued set can be retried without writing it twice. The `logs/{uid}` fields `name`, `days`, `plan` and `last` keep their existing structure.

## Import history into an existing profile

1. In Firebase **Authentication → Users**, find the person's login email and copy their UID.
2. Open `logs/{uid}` in Firestore and find the matching seed in `firebase-config.js`.
3. Add the missing dates to the document's `days` map as arrays of rep counts. If a date already exists, compare the two lists before adding missing sets so existing sets and intentional duplicate rep counts are preserved.

The automatic import only runs during profile setup and matches by display name. Use the UID for an existing account or whenever two people might use the same name.

## Tests

Run `node --test` with Node.js. The suite runs the browser script with local Firebase and offline storage mocks. Serve the repository over HTTP on localhost to check installation and offline launch in a browser.
