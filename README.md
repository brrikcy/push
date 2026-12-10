# Push

*Daily task tracker.*

A small full-stack app for running a team's daily work log on a calendar, with roles, approvals and shareable read-only dashboards.

- **Backend:** Node.js with its built-in HTTP server. One dependency, `@libsql/client`, to talk to the database.
- **Frontend:** plain JavaScript modules served from `public/`.
- **Data:** libSQL, which is SQLite. By default a local file at `data/app.db` (created on first run, so back it up). On Vercel it is a hosted [Turso](https://turso.tech) database, set with `DATABASE_URL`.

Needs **Node 20 or newer** (built with Node 24). Run `npm install` once first.

## Run it

```powershell
npm install
npm start
```

Open http://127.0.0.1:3000. On the very first run the terminal prints the administrator email and a one-time password. You are asked to choose a new one when you sign in.

To look around with sample data first, in a throwaway database:

```powershell
$env:DB_FILE = "$PWD\data\demo.db"; npm run seed; npm start
```

(All demo accounts use the password `demo-pass-123`. Never seed a database that holds real data. The seed refuses to run if workspaces already exist.)

## Who can do what

| Role | Can do |
| --- | --- |
| **Administrator** | Creates workspaces. Creates project manager and stakeholder accounts (and team members) in a workspace. Can open every project. Resets passwords and deactivates accounts. |
| **Project manager** | Creates projects. Creates team member accounts and adds people to a project. Reviews daily updates (approve, request changes, add remarks). Adds deadlines and ticks them off. Creates, rotates or turns off the project's public link. Archives projects. Sees only the projects they manage. |
| **Team member** | Logs a one-line summary, details and a **required** day tag (by default In office, WFH, On site, Half day or Sick; the admin can change them) for any day on the projects they belong to. They can also mark themselves away on **leave** or a **holiday**, for one day or a range, separately from the day tags and without needing approval. The project manager and teammates see who is away; only the manager sees the note. Sees approved updates from the team plus their own pending or returned ones, with the manager's remarks on their own. |
| **Stakeholder** | Read-only. Sees every project in their workspace, with approved updates, deadlines, and the team record (missed days, leave and holidays). Never sees remarks or leave reasons. |
| **Anyone with a public link** | Read-only calendar for one project: approved one-line summaries, tags and deadlines. Details, remarks and email addresses are not included. |

## The team record

Every working day (Monday to Friday) gets a status for every team member, drawn the same way in the Month, Week and Today views:

| Mark | Meaning |
| --- | --- |
| ✓ Delivered | An update was approved. |
| … In review | An update was submitted and is waiting for the project manager. |
| ! Changes requested | The project manager sent the update back. |
| ✕ Missed | The day passed with no update and no leave. |
| ○ Not logged yet | Today, nothing submitted so far. |
| L / H Leave / Holiday | The person marked themselves away. |

Above the calendar, a **Team record** panel shows each person's consistency (updates out of working days that count), delivered days, current streak, missed days and days away, plus a clickable strip of squares for the month or week.

- **It is permanent on purpose.** A missed day cannot be erased, and leave marked for a day that has passed cannot be cleared. Today's and future leave can be cleared.
- **Late is flagged.** Anything first logged after the day had ended (in the viewer's own time zone) carries a "Logged late" mark, even if it is submitted afterwards.
- **Fair counting.** Pending updates count as delivered, so a slow reviewer never costs anyone points. Leave and holidays are neither credit nor blame and do not break a streak.
- **Where the record starts.** For each person it begins on the day they were added to the project, or their first entry if that is earlier. Nobody is marked for days before they joined. Databases from before this feature start each person at their first entry (or today if there is none).
- **Who sees what.** Project managers and the person themself see exact statuses and leave notes. Teammates and stakeholders see statuses and leave, but a pending or returned update reads as "In review", and they never see leave reasons. The public link shows approved work only, with no record.

## PDF reports

Project managers (and administrators) can download PDF reports from the **Team record** panel on any project:

- **Download team report (PDF):** a summary table for everyone (consistency, delivered, changes requested, missed, late, leave, holidays, streak), a day-by-day grid, lists of missed and late days, and each person's work log.
- **PDF report** under a person's name: that person only, with their totals, the day-by-day strip and a daily log including their details, manager remarks and leave reasons.

Pick the period first: the month or week on screen, the last 30 days or the last 90 days (the API accepts any range up to a year: `GET /api/projects/:id/report?from=&to=&member=`). Reports are made on the server with no extra dependency. They use the built-in PDF fonts, so characters outside Western European alphabets print as `?`. Team members, stakeholders and public links cannot download reports, because they include leave reasons and remarks.

## How approval works

1. A team member submits a day. It is **pending**: only they and the project manager can see it (dashed outline on the calendar).
2. The project manager opens the **Review** tab (or the day itself) and either **approves** it, or **requests changes** with a remark. A remark can also be added on its own.
3. Approved entries show for everyone with access. Returned entries show a "Needs your attention" note to the author, who edits and resubmits.
4. Editing an approved entry sends it back for approval and hides it until then.

## Accounts and passwords

There is no email sending. When an account is created or a password is reset, the creator is shown a one-time temporary password to pass on. The person must choose their own password at first sign-in. Deactivating an account signs the person out immediately.

Lost the administrator password?

```powershell
npm run reset-admin -- you@example.com
```

## Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to let other computers on your network connect |
| `DATABASE_URL` | (unset) | Where the data lives: a hosted database (`libsql://...`) or `file:path/to/app.db`. Required on Vercel |
| `DATABASE_AUTH_TOKEN` | (unset) | Access token for a hosted database |
| `DB_FILE` | `data/app.db` | Local database file, used when `DATABASE_URL` is not set |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | `admin@pmtool.local`, random | Only used on the first run, when no administrator exists |
| `COOKIE_SECURE` | off | Set to `1` when served over HTTPS |
| `TRUST_PROXY` | off | Set to `1` behind a proxy you control so login throttling sees the real client address |

## Deploy on Vercel (free)

Vercel runs the app as serverless functions, which have no disk, so the data lives in a free hosted Turso database instead of a file. The page itself is served as static files and everything under `/api` runs in `api/index.js` (see `vercel.json`).

**1. Create the database (Turso)**

1. Sign up at https://turso.tech and create a database. Choose the location closest to where your Vercel functions run (Vercel's default is Washington DC, `iad1`), since every request makes a few database round trips.
2. Copy its URL (it starts with `libsql://`) and create an access token for it. In the Turso CLI that is:
   ```powershell
   turso db show <name> --url
   turso db tokens create <name>
   ```
3. You do not create any tables. The app creates them on first start.

**2. Put the project on GitHub**

Create a **private** repository and push this folder to it (do not commit the `data/` folder or any `.env` file).

**3. Import it into Vercel**

1. At https://vercel.com choose **Add New > Project** and import the repository.
2. Leave the framework as **Other**. `vercel.json` already sets the build and output settings.
3. Add these environment variables:

   | Name | Value |
   | --- | --- |
   | `DATABASE_URL` | the `libsql://...` URL from Turso |
   | `DATABASE_AUTH_TOKEN` | the Turso token |
   | `ADMIN_EMAIL` | the email you will sign in with |
   | `ADMIN_PASSWORD` | a temporary password for the first sign-in (at least 8 characters) |

4. Deploy, open the address Vercel gives you, and sign in as the administrator. You are asked to choose a new password straight away. After that you can delete `ADMIN_PASSWORD` from Vercel; it is only used while no administrator exists.

Secure cookies and client-address detection are switched on automatically on Vercel. You do not set `COOKIE_SECURE` or `TRUST_PROXY`.

**Lost the administrator password?** Run the reset against the hosted database from your own computer:

```powershell
$env:DATABASE_URL = "libsql://..."; $env:DATABASE_AUTH_TOKEN = "..."; npm run reset-admin -- you@example.com
```

**Good to know**
- Vercel's free Hobby plan is for non-commercial use. Teams and businesses need a paid plan.
- The same Turso database works for local development too: set the two variables in your terminal before `npm start`.
- Turso keeps backups according to its plan. For your own copy, use `turso db shell <name> .dump`.
- A public link is only as private as its URL. Anyone who has it can view that project's dashboard until you turn it off or generate a new one.

## Deploy on Render

`render.yaml` describes the whole service: a Node web service with a 1 GB persistent disk for the local database file, HTTPS cookies on, and a health check. Render's free plan has no disks and would wipe your data on every deploy, so the blueprint uses the **Starter** plan (about $7 a month, plus about $0.25 a month for the disk; check Render's pricing page for current prices).

1. Put the project in a **private** GitHub repository (the `.gitignore` already keeps `data/` and `.env` out):
   ```powershell
   git init -b main
   git add .
   git commit -m "Push"
   git remote add origin https://github.com/<you>/push.git
   git push -u origin main
   ```
2. In the Render dashboard choose **New > Blueprint**, connect that repository, and Render reads `render.yaml`.
3. When asked, set `ADMIN_EMAIL` and `ADMIN_PASSWORD`. They are only used the first time the app starts. You will be made to choose a new password at your first sign-in, so the one in the dashboard stops working.
4. Deploy. Open the `https://...onrender.com` address Render gives you and sign in as the administrator.

Notes:
- Keep it at **one instance**. SQLite is a single file and cannot be shared by two servers.
- Back up `/var/data/app.db` (Render's disk snapshots, or copy it off with the Render shell now and then).
- A public link is only as private as its URL. Anyone who has it can view that project's dashboard until you turn it off or generate a new one.
- To use your own domain, add it under the service's Settings in Render. The app needs no change.

Running somewhere else (a VPS, Railway, Fly.io)? Run `npm start` with `HOST=0.0.0.0`, `COOKIE_SECURE=1`, `TRUST_PROXY=1` (only when a proxy you control sits in front), and `DB_FILE` on a persistent disk.

## Tests

```powershell
npm test
```

The suite starts the server against an in-memory database and walks through every role: account creation, forced password change, approvals and remarks, visibility rules, deadlines, public links (enable, rotate, disable), deactivation, and request hardening.

## Project layout

```
server.js            HTTP server, static files, security headers
api/index.js         Vercel entry point (wraps the same handler)
vercel.json          Vercel routing and security headers
lib/api.js           All API routes and permission rules
lib/auth.js          Password hashing, sessions, login throttling
lib/db.js            Database connection (libSQL) and schema
public/              The web interface (index.html, styles.css, js/)
scripts/             seed-demo.js, reset-admin.js
test/                End-to-end API tests
```
