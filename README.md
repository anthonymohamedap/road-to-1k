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
5. **Authentication** → Settings → Authorized domains → add your Vercel domain (and custom domain).
6. Open the site and sign in. Anyone who types a name that is in `SEEDS` (Anthony, Stevli, Tobi) the first time gets their earlier days imported.

Console labels can shift between Firebase versions; the features you need are email link sign-in, Firestore, and authorized domains.

## Good to know
- Anyone who has the URL can sign in and join the crew. To restrict it, add an email allowlist to the rules, e.g.
  `request.auth.token.email in ['a@x.com', 'b@y.com']` on both `read` and `write`.
- The sign-in link has to be opened on the same device/browser where it was requested, otherwise the page asks for the email once more.
- Data model: `logs/{uid}` → `{ name, days: { "YYYY-MM-DD": [reps, ...] }, plan: { target, from, to, attempt, set, base }, last: { day, t } }`.
