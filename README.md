# Pet Care Passport

A web app that keeps a pet's medications, pill counts and care team in one place, so owners and
sitters stay on the same page during a stay. Owners add pets and medications; sitters log whether
each dose was given, skipped, or couldn't be given, and the pill count goes down automatically.

**Live app:** https://pet-passport-3rbo.onrender.com
(The free hosting plan sleeps when idle, so the first load can take about a minute.)

![Dashboard](docs/screenshots/dashboard-light.jpg)

| Dark theme | Sitting for another owner's pet | Phone |
| --- | --- | --- |
| ![Dark](docs/screenshots/dashboard-dark.jpg) | ![Sitting for](docs/screenshots/sitting-for.jpg) | ![Mobile](docs/screenshots/mobile.jpg) |

## What it does
- **Accounts and roles.** Sign up as an **owner**, a **sitter**, or both, and switch between *My pets* and *Pets I'm sitting for*.
- **Pets and medications.** Owners add pets and medications (dose, schedule, pills per dose, bottle size), edit or delete them, and start a new bottle when it is refilled.
- **Dose log.** Owners and sitters record *Given*, *Skipped* or *Couldn't give*. "Given" subtracts pills inside a database transaction, so two people tapping at once can't miscount. The latest entry can be **undone** (owners any time; sitters for their own entry within an hour), which restores the pills.
- **Care team.** Owners invite sitters with single-use codes that expire after 7 days, and can remove them. Sitters can leave.
- **Low-pill warnings.** Each medication shows about how many days are left (when its schedule says how often, like "twice a day"), and a banner appears when a bottle is a week or less from empty.
- **Dose notes.** An optional note on each entry, like "with food", shown in the history.
- **Change password.** In Settings, with the current password required.
- **First-run guide.** New accounts see a short three-step guide.
- **Feedback button.** Anyone logged in can send feedback, saved for the app's owner to read.
- **Appearance.** Light by default, with Dark and "Match my device" in Settings. Works on phones.
- **Push notifications (optional).** Turn them on per device in Settings. Everyone else on a pet's care team gets a notification when a dose is given, skipped or couldn't be given, and when a bottle is running low or runs out. Works on Android and desktop browsers, and on iPhones once the site is added to the Home Screen. Off until the keys below are set.
- **Email confirmation.** New accounts confirm their email with a single-use, 24-hour link sent through Brevo (Resend is also supported). It is on in the live site and can be switched off with `REQUIRE_EMAIL_VERIFICATION=false`.
  > **Heads up:** the confirmation email is sent from a personal Gmail address, because the project doesn't have its own domain. Some mail providers may put it in **spam, Junk, Promotions or another folder**. If it doesn't show up within a minute or two, check those folders, then use **Resend** on the "check your email" screen. The demo accounts below are already confirmed and don't need email.

## Try it with demo accounts
Run `npm run demo:seed -- --confirm` against a database to create three demo accounts with sample pets,
medications and history. Password for all of them: `PetPassport-demo`

| Account | Role | What to look at |
| --- | --- | --- |
| `demo.avery@example.com` | owner **and** sitter | Owns Biscuit and Mochi, sits for Juniper. Start here. |
| `demo.jordan@example.com` | owner | Owns Juniper |
| `demo.sam@example.com` | sitter | Sits for Biscuit |

Running the command again resets only these three accounts. Without `--confirm` it prints which database it would touch and stops.

## Tech stack
- Backend: Node.js 22 + Express 5
- Frontend: plain HTML, CSS and JavaScript (no build step, fonts self-hosted)
- Database: PostgreSQL on Neon
- Email: Resend or Brevo over HTTPS
- Hosting: Render
- CI: GitHub Actions. Tests run against an in-memory Postgres (PGlite), so they need no secrets.

## Run it locally
1. `npm install`
2. Copy `.env.example` to `.env` and fill it in. Use a **separate Neon branch** for development, not your production data.
3. Load `schema.sql` into that database.
4. `npm start`, then open http://localhost:3000. With no email provider, any confirmation link is printed in the terminal.
5. `npm test`

## Environment variables
| Name | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Neon connection string (pooled host, `sslmode=require`) |
| `JWT_SECRET` | yes | Random string of 32+ characters. The server refuses to start without it |
| `APP_URL` | in production | Your public `https://` address, used in emailed links |
| `NODE_ENV` | in production | `production` |
| `REQUIRE_EMAIL_VERIFICATION` | no | `false` skips email confirmation (new accounts are confirmed automatically and no email is sent). Anything else keeps it on. People who joined while it was off stay confirmed |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | for push notifications | Make the pair with `npm run vapid`. `VAPID_SUBJECT` is `mailto:` plus your email address. Without the keys, notifications are switched off and the Settings option is hidden |
| `FEEDBACK_FORM_URL` | no | An `https://` link to a longer survey (for example a Google Form). When set, the Send feedback window shows a "Take the 2-minute survey" link |
| `RESEND_API_KEY` or `BREVO_API_KEY` | when confirmation is on | Email provider key |
| `MAIL_FROM_EMAIL` | with Brevo, or Resend with your own domain | Sender address |
| `MAIL_FROM_NAME` | no | Defaults to "Pet Care Passport" |

## Reading feedback
Feedback is stored in the `feedback` table. In the Neon SQL Editor:

```sql
SELECT f.created_at, f.kind, u.display_name, u.email, f.message
FROM feedback f LEFT JOIN users u ON u.id = f.user_id
ORDER BY f.created_at DESC;
```

## Project layout
- `server/` Express app (`app.js`), routes, auth, mail, security helpers, demo data
- `public/` the website (`index.html`, `styles.css`, `app.js`, `theme.js`, `refill.js` shared with the server, `sw.js` shows notifications, `manifest.webmanifest`, `icons/`, `fonts/`)
- `schema.sql` schema for a **new** database
- `migrations/` one-off upgrade scripts for an **existing** database. Run them in the Neon SQL Editor, in date order, before deploying the matching code
- `scripts/seed-demo.js` demo data (`npm run demo:seed`)
- `scripts/reset-password.js` sets a new password for a locked-out account (`npm run reset-password`)
- `test/` automated tests (`npm test`)

## Security notes
- Passwords are hashed with bcrypt; sessions use an httpOnly cookie; login errors don't reveal whether an email exists.
- Every pet-related request checks the person's role for that pet on the server. A role chosen at sign-up is only a preference. Strangers get "not found", so they can't tell a pet exists.
- Login, sign-up, confirmation, invite codes and feedback are rate limited; cross-site writes are blocked; request sizes are capped.
- A strict Content-Security-Policy is sent with every page, and nothing is loaded from third parties.
- Accessibility: the pages were checked with an automated tool (axe) in light and dark themes with no remaining issues, and dialogs can be used by keyboard.
- Medication data is sensitive. This is an early preview and not medical advice.

## Known limitations
- Confirmation emails come from a Gmail address (no custom domain yet), so they can be filtered to spam or another folder. Sending from your own domain with SPF/DKIM set up in Brevo or Resend would fix this.
- No "forgot password" email yet (it needs email set up first). Logged-in people can change their password in Settings. In the meantime the owner of the app can reset an account with `npm run reset-password -- someone@example.com --confirm`, which prints a new password. Without `--confirm` it only checks that the account exists.
- Dose schedules are free text, so there are no reminders, "next dose due" or "missed dose" notifications yet. Those need real dose times and a scheduler.
- Notifications show the pet and medication names on the lock screen. Anyone who doesn't want that can leave them off.
- Undoing an entry deletes it (there is no audit trail of undone entries).
- Pet photos, species and vet details are not stored yet.
