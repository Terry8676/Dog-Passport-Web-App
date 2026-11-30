# Dog Care Passport

A web app that helps dog owners and sitters stay aligned during a stay. Owners add a dog's
medications and pill counts; sitters log whether each dose was given, skipped, or couldn't be given.

**Live app:** https://pet-passport-3rbo.onrender.com
(The free hosting plan sleeps when idle, so the first load can take about a minute.)

## Features
- Accounts with **email verification** (single-use, 24-hour links)
- Choose your role: **owner**, **sitter**, or both, and switch between *My dogs* and *Sitting for*
- Owners add dogs, medications and pill counts, and invite sitters with one-time codes
- Sitters see everything and log doses; only owners can change medications, counts and the care team
- Light theme by default, with Dark and "Match my device" in Settings

## Tech stack
- Backend: Node.js + Express
- Frontend: plain HTML, CSS and JavaScript (no build step, fonts self-hosted)
- Database: PostgreSQL on Neon
- Email: Resend or Brevo over HTTPS
- Hosting: Render
- CI: GitHub Actions (tests run against an in-memory Postgres)

## Run it locally
1. `npm install`
2. Copy `.env.example` to `.env` and fill it in (see below). Use a **separate Neon branch** for development, not your production data.
3. Load `schema.sql` into that database.
4. `npm start`, then open http://localhost:3000. With no email provider configured, the confirmation link is printed in the terminal.
5. `npm test`

## Environment variables
| Name | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Neon connection string (use the pooled host, `sslmode=require`) |
| `JWT_SECRET` | yes | Random string, 32+ characters. The server refuses to start without it |
| `APP_URL` | in production | Your public `https://` address. Used in emailed links |
| `NODE_ENV` | in production | Set to `production` |
| `RESEND_API_KEY` or `BREVO_API_KEY` | in production, when confirmation is on | Email provider key |
| `MAIL_FROM_EMAIL` | with Brevo, or Resend with your own domain | Verified sender address |
| `MAIL_FROM_NAME` | no | Defaults to "Dog Care Passport" |
| `REQUIRE_EMAIL_VERIFICATION` | no | Set to `false` to skip email confirmation (new accounts are confirmed automatically and no email is sent). Anything else keeps it on. People who joined while it was off stay confirmed |

## Project layout
- `server/` Express app (`app.js`), routes, auth, mail, security helpers
- `public/` the website (`index.html`, `styles.css`, `app.js`, `theme.js`, `fonts/`)
- `schema.sql` schema for a new database
- `migrations/` one-off upgrade scripts for an existing database (run in the Neon SQL Editor)
- `test/` automated tests

## Security notes
Passwords are hashed with bcrypt; sessions use an httpOnly cookie; every dog-related request checks
the person's role for that dog on the server; login, sign-up and verification are rate limited;
and a strict Content-Security-Policy is sent with every page.
