# Push

*Daily task tracker.*

A small full-stack app for running a team's daily work log on a calendar, with roles, approvals and shareable read-only dashboards.

- **Backend:** Node.js (built-in HTTP server and `node:sqlite`). No npm packages to install.
- **Frontend:** plain JavaScript modules served from `public/`.
- **Data:** one SQLite file at `data/app.db` (created on first run). Back that file up.

Needs **Node 22.5 or newer** (built with Node 24).

## Run it

```powershell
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
| **Team member** | Logs a one-line summary, details and a **required** day tag (In office, WFH, On site, Half day, Leave, Sick or Holiday) for any day on the projects they belong to. Sees approved updates from the team plus their own pending or returned ones, with the manager's remarks on their own. |
| **Stakeholder** | Read-only. Sees every project in their workspace, with approved updates and deadlines. Never sees remarks. |
| **Anyone with a public link** | Read-only calendar for one project: approved one-line summaries, tags and deadlines. Details, remarks and email addresses are not included. |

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
| `DB_FILE` | `data/app.db` | SQLite database path |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | `admin@pmtool.local`, random | Only used on the first run, when no administrator exists |
| `COOKIE_SECURE` | off | Set to `1` when served over HTTPS |
| `TRUST_PROXY` | off | Set to `1` behind a proxy you control so login throttling sees the real client address |

## Deploy on Render

`render.yaml` describes the whole service: a Node web service with a 1 GB persistent disk for the database, HTTPS cookies on, and a health check. Render's free plan has no disks and would wipe your data on every deploy, so the blueprint uses the **Starter** plan (about $7 a month, plus about $0.25 a month for the disk; check Render's pricing page for current prices).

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

The suite starts the server in memory and walks through every role: account creation, forced password change, approvals and remarks, visibility rules, deadlines, public links (enable, rotate, disable), deactivation, and request hardening.

## Project layout

```
server.js            HTTP server, static files, security headers
lib/api.js           All API routes and permission rules
lib/auth.js          Password hashing, sessions, login throttling
lib/db.js            SQLite schema
public/              The web interface (index.html, styles.css, js/)
scripts/             seed-demo.js, reset-admin.js
test/                End-to-end API tests
```
