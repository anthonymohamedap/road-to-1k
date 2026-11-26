# Road to 1000 HSPU

Static site (one HTML file) + Firebase for login and data. No build step.

## Files
- `index.html` – the tracker
- `firebase-config.js` – your Firebase web config + one-time import of earlier days per name
- `firestore.rules` – security rules: signed-in users read everything, each person writes only their own document

## Setup
1. Create a Firebase project and add a **Web app**. Copy its config into `firebase-config.js`.
2. **Authentication** → Sign-in method → enable **Email/Password** and switch on **Email link (passwordless sign-in)**.
3. **Firestore Database** → create a database (production mode) → Rules → paste `firestore.rules` → Publish.
4. Deploy this folder to Vercel (`vercel --prod`, or import the repo). No framework, no build command.
5. **Authentication** → Settings → Authorized domains → add the exact host used to open the tracker. For the current production site, add `road-to-1k-omega.vercel.app` in the [Firebase project settings](https://console.firebase.google.com/project/road-to-1000-d2c10/authentication/settings). Add a custom or preview hostname separately if it should support sign-in.
6. Open the site and sign in. A new profile named Anthony, Stevli, or Tobi can import the matching history from `SEEDS`.

Console labels can shift between Firebase versions; the features you need are email link sign-in, Firestore, and authorized domains.

## Good to know
- Anyone who has the URL can sign in and join the crew. To restrict it, add an email allowlist to the rules, e.g.
  `request.auth.token.email in ['a@x.com', 'b@y.com']` on both `read` and `write`.
- Open the sign-in link from your inbox. If you switch devices or browsers, confirm the email address that received the link. The resend button waits 45 seconds after a successful request. Firebase also enforces its own [project email limits](https://firebase.google.com/docs/auth/limits).
- Set changes are saved in Firestore transactions. Signing out normally waits for pending saves. If an account switch interrupts a save, sign back in to the same account in the same tab to resume it. Keep the tab open while changes are pending.
- Data model: `logs/{uid}` → `{ name, days: { "YYYY-MM-DD": [reps, ...] }, plan: { target, from, to, attempt, set, base }, last: { day, t } }`.

## Import history into an existing profile

1. In Firebase **Authentication → Users**, find the person's login email and copy their UID.
2. Open `logs/{uid}` in Firestore and find the matching seed in `firebase-config.js`.
3. Add the missing dates to the document's `days` map as arrays of rep counts. If a date already exists, compare the two lists before adding missing sets so existing sets and intentional duplicate rep counts are preserved.

The automatic import only runs during profile setup and matches by display name. Use the UID for an existing account or whenever two people might use the same name.

## Tests

Run `node --test tests/tracker.test.cjs` with Node.js. The suite runs the browser script with local Firebase mocks.
