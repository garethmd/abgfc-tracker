# ABGFC Blues — team stats

> Condensed notes. The full developer documentation is in [`docs/`](docs/README.md) —
> keep both in step when behaviour changes.

Stats app for Aldershot Boys & Girls FC (started with the U10 Blues; now built for
the whole age group - Blues, Blacks, Reds, Whites - and future seasons). Coaches enter
results on a phone at the side of the pitch; the app derives everything else (record,
form, leaderboards, awards).

**Team-first for writing, open for reading.** A coach enters results only for their own
team. *Seeing* is open: the head coach decided in Oct 2026 that every coach and parent
may view every team in the age group, so the old "no switcher, no other teams' children"
isolation is gone. An age-group coach (Stuart) coaches every team in the cohort; a club
admin manages coaches.

**Parents.** A parent is an ordinary account holding the same multi-team role as the
age-group coach - `viewer` at cohort scope - plus a `player_guardians` link saying whose
parent they are. **The account exists exactly as long as it has a child linked**: remove
their last child and the account goes (no close, no reopen, no dormant state), while
`parent_access_log` keeps the append-only record of who could see whom.
They are invited by email or a WhatsApp link and **choose a password** when they accept.
Email is used only to *recover* one (`POST /auth/forgot-password` -> `/reset/<token>`),
which is what NIST SP 800-63B-4 permits - using an emailed link as the routine
authenticator is what it forbids. A **passkey is an optional extra** on top
(`services/passkeys.py`), offered **only in Settings -> Signing in** today, never
required: registration depends on the device and fails outright in some in-app browsers,
so it can't be the only way in. Nothing offers one during onboarding, which is the known
hole in the flow (`docs/12-roadmap.md`). Parents invited before passwords existed are
asked to choose one: "Forgotten your password?" emails them a choose-a-password link (never
the old sign-in-only link, which left them stuck at the next session expiry), and a
signed-in one gets a once-per-visit prompt. Coaches
invite their own team's parents; removing an account is immediate. Sessions last 30 days
from the last sign-in (NIST AAL1's overall timeout) and activity does **not** extend them;
only reauthentication resets the clock.
Password policy is **Cyber Essentials v3.3**, not NIST: 8 characters minimum, no maximum,
no composition rules, no expiry, and brute force **throttled rather than locked**
(`core/ratelimit.py`: 10 attempts per 5 minutes per account and per IP, cleared by a
correct password) - a locked-out coach at kick-off is worse than a slow one. CE allows the
8-character minimum only alongside automatic blocking of common passwords, and **that deny
list is not built yet**: it's the first item on the roadmap. Don't raise the minimum to 15
instead - that's the US federal standard, and it's what gets a password written into the
WhatsApp group. See `docs/13-parents.md`.

**Children's data.** Everything sits behind a login and every query is scoped by the
caller's roles (`services/access.py`); media (when added) is served through the API
from a private volume, never a public bucket. No league tables — the FA doesn't allow
them at U10, so the app only ever reports our own teams' records.

## Running it

```bash
make install        # uv sync + npm install
make seed           # migrate, coach login, and the real 2026/27 season from the sheet
make seed-demo      # or: reset and load the fictional demo season the tests use
make dev            # API on :8000, Next on :3000 (both hot reload)
```

Login is `coach` / `changeme` - the club admin (override with `ABGFC_COACH_PASSWORD`, see
`.env.example`). Add coaches at `/admin`: team scope for a team coach, cohort scope for an
age-group coach.
Other targets: `make test`, `make lint`, `make api-client`, `make check-api`, `make up` (docker compose).

If port 3000 is busy, `npm run dev -- -p 3001` works; the API is reached through Next
rewrites (`/api/*` → `BACKEND_URL`), so the frontend port doesn't matter.

## Layout

```
backend/   FastAPI + SQLAlchemy 2 + Alembic, managed by uv (Python 3.13)
  app/models/         ORM. One module per aggregate; enums in enums.py; club.py = cohorts/teams
  app/schemas/        Pydantic v2 request/response models
  app/repositories/   All queries. Nothing else touches the session
  app/services/       Business rules; access.py (who sees what), stats.py (pure functions),
                      club.py (cohorts, teams, season roll-over), users.py, bootstrap.py (seeds)
  app/api/routers/    Thin routes: parse → service → schema
  alembic/versions/   Migrations (batch mode on, SQLite can't ALTER)
  scripts/            seed.py, export_openapi.py
  tests/              pytest; conftest builds an in-memory DB per test
frontend/  Next.js 16 App Router + TypeScript + Tailwind 4 + shadcn (radix)
  app/(app)/          Authenticated. layout loads /auth/me -> MeProvider; page.tsx routes
    [team]/           Everything a coach uses: dashboard, fixtures (+ [id]/live, [id]/selection), players, opposition, settings
    cohorts/[id]/     Age-group overview (Stuart): team records + player game time + moves
    admin/            Coaches (users/roles/password reset), age groups & teams
    teams/            Picker for people with several teams
  app/login/
  components/features/<area>/   Feature components; components/ui/ is shadcn
  lib/api/            openapi.json → schema.d.ts (generated) → client.ts ($api hooks)
  lib/me-context.tsx            Signed-in user + what they can reach; homeFor() picks the landing page
  lib/team-context.tsx          Current team + selected team-season; sets the team's accent colour
  proxy.ts            Cookie-presence redirect to /login (Next 16's middleware)
data/      SQLite file + media (gitignored; docker volume in compose)
```

## Data model — the important part

Derived numbers are the point of the app, so the schema is built around **events**,
not spreadsheet columns. Full DDL is in `backend/alembic/versions/`; rationale here.

| Table | Purpose / decision |
|---|---|
| `cohorts` | An age group independent of season ("Born 2016/17", `birth_year_start`). U10 this year, U11 next: `Cohort.age_group_for(season)`. Teams and players belong to a cohort; so does the age-group coach's role. |
| `club_teams` | Our teams (Blues/Blacks/Reds/Whites) - `cohort_id`, `slug` (URL: `/blues`), `colour` (accent), `home_ground` (Aldershot Park). Not to be confused with `teams` (opposition). |
| `seasons` | Club-wide: "2026/27" + dates. Nothing hangs off it directly any more. |
| `team_seasons` | A club team in a season: `age_group`, `format`, `match_minutes`, `arrival_lead_minutes` (parents' "arrive at" = kick-off minus this, default 30), `is_current` (one per team). **This is what squads, fixtures, awards and stats hang off**, and what a coach is looking at. Roll-over (`TeamSeasonService.start`) creates it, derives the age group, and can copy the squad forward. |
| `players` | A person in a cohort (`cohort_id`), not a squad slot. Names only - **no date of birth**: it was collected, never read, and dropped as pointless children's PII (see `docs/08-security.md`; don't re-add it). Never hard-deleted — set `left_date`. Stats survive a player leaving or moving because appearances/events reference the player, not the squad row. |
| `squad_members` | Player ↔ team-season, with `squad_number`, `primary_position_id`, `left_at`. Moving a child between teams mid-season = `left_at` here and a new row on the other team (`POST /players/{id}/move`, cohort coaches). |
| `users` / `user_roles` | Login + roles at a scope: `club` (scope_id NULL), `cohort`, or `team`. Roles: viewer < coach < admin. Widen upwards - a cohort coach is a coach on every team in the cohort. Resolved per request into `Access` (`services/access.py`). Admins manage users only within scopes they administer. |
| `positions` | Lookup (GK/DEF/MID/FWD + `category`). Finer positions later = rows sharing a category. |
| `competitions` | Global lookup with `type` (league/cup/friendly/tournament). "League-only" stats filter on the type, so a second league competition needs no code. |
| `teams` | Opposition. We are not a row; fixtures are always us-vs-them. `home_ground` is where they play; **copied** onto an away fixture's `venue_notes` at creation (`default_ground()`), never looked up later, so changing it never moves a fixture already arranged and a one-off venue is just the fixture's own value. **Head-to-head**: `GET /teams/{id}/head-to-head?club_team_id=` returns our record, form, results, upcoming and postponed fixtures against them across seasons, scoped to the teams the caller can see (`FixtureRepository.list_v_opposition`). UI: **Opposition is a main nav item** (`/[team]/opposition`) - the list, where coaches also add, rename, merge and delete, plus `/[team]/opposition/[id]` for the head-to-head; also linked from the fixture page. Multi-team users get a "this team / all ABGFC" toggle. |
| `fixtures` | Keyed by `team_season_id`. `POST /fixtures/{id}/postpone` calls a match off: status `postponed`, **date unchanged** (the record that a match was due that day is the point), reason appended to notes, counts towards nothing. There is deliberately **no reschedule** - the league doesn't move a postponed fixture; a replayed tie is a new fixture. `status` includes `live` (being recorded from the pitch; only `played` counts for stats). `our_score`/`their_score` are **stored** as well as derivable — at pitchside you know the score before the scorers. `stats.score_warnings()` reports mismatches instead of blocking. A derby (Blues v Blacks) is two rows, one per team; `teams.club_team_id` links the opposition row to our own team. |
| `appearances` | One row per player per fixture (`started`, `position_id`, `shirt_number`, `captain`). Unique (fixture, player). This is what the app writes today. **No squad row is required**: a child guesting for another team in the age group (Noah, a Blues player, turning out for the Blacks) is just an appearance on that team's fixture, so their goals count for the team that fielded them and still show on their own page. `is_guest` is derived (not in this team season's squad), guests keep their own squad number, and the result/live flows refuse a player from a different age group. A player's page shows the season across **all** teams in the age group (`GET /players/{id}/season-stats?season_id=` -> `{totals, teams}`) with a per-team breakdown, so one child reads as one footballer. See `docs/11-features.md`. |
| `player_stints` | Rolling-sub detail: `(appearance_id, on_minute, off_minute NULL=to the end, position_id)`. Hangs off the appearance so a stint can't exist for someone who didn't play. `stats.minutes_for_appearance()` already computes minutes; nothing writes stints yet. |
| `match_events` | `goal` / `assist` / `own_goal` / `opp_own_goal` with `player_id` (NULL only for `opp_own_goal`), `minute`, `sequence`. **An assist is its own row pointing at its goal via `related_event_id`.** Goals and assists are `COUNT(*)`s. A goal is therefore an addressable thing a YouTube clip can attach to. |
| `award_types` / `awards` | Two club-wide rows today (`coaches_potm`, `parents_potm`, `club_team_id NULL`). A team's own award ("Blues most improved") is a row with `club_team_id` set - only that team sees it. `scope` (match/month/season) + nullable `fixture_id` + `period_label` cover "goal of the month". Awards are keyed by `team_season_id`. Joint winners allowed. |
| `fixture_selections` / `fixture_unavailable_players` | **Availability** for an upcoming fixture (`services/selections.py`): one header per fixture (`coaching`, `notes`, cascades) + one `fixture_unavailable_players` row per player marked **out** - everyone else in the squad is available, computed at read time (no status, no reason). Knowing who *can* play is not a record of who *did* - `appearances` are only written by the result flows and stats never read this. **Guests** (a child from another team in the age group playing for us this week) are named in `fixture_selection_guests`, so available = (squad + guests) - unavailable. `PUT /fixtures/{id}/selection` takes `unavailable_player_ids` + `guest_player_ids` (+ coaching, notes; replaced whole; 409 once played); `GET` returns `available`/`unavailable` (each with `is_guest`) + `arrival_at`. `GET …/selection/message?date_line=` renders the parents' message in the club's house style listing the available players (`services/messages.py`, pure functions, exact text under test; the frontend never holds the template); the sheet hands it to WhatsApp via `wa.me/?text=` (no group deep-link exists, the coach picks the group) or copies it. `FixtureRead.availability` carries the `{available, unavailable}` headline on the fixtures list so every upcoming row (not only the next) offers Availability/Message. The screen also edits the fixture's **kick-off time** (`PATCH /fixtures/{id}` on save, before the selection write) - FA-imported times are placeholders and the real one lands the week before, when the coach is here anyway. Result entry, the live line-up and the matchday PDF use it as a default - and carry the named guests through, so nobody is added twice. |
| `match_notes` | Free-text match reports on a fixture - typically WhatsApp messages pasted in after the game. Several per fixture; `author`/`sent_at` describe the original message, `created_by` the coach who pasted it. Read with the fixture's access, write needs coach. `GET/POST /fixtures/{id}/notes`, `PATCH/DELETE …/notes/{note_id}`. Shown as "Match report" on a played fixture's page. (The fixture's own `notes` column is one-line admin: pitch, kit.) |
| `passkeys` / `webauthn_challenges` | A parent's **optional** WebAuthn credentials (`services/passkeys.py`): public key only, bound to `settings.rp_id`, user verification required, several per user encouraged. The password is the baseline every device can manage; a passkey is the better option for devices that can. `users.webauthn_handle` is the random id the authenticator sees (never the email); `users.allow_email_signin` is vestigial - passwords removed the gate it controlled. Challenges are server-side, bound to purpose and account, consumed once - a registration challenge can never be spent on an authentication. `POST /auth/passkeys/options|signin/options`, `POST /auth/passkeys`, `GET/DELETE /auth/passkeys[/{id}]`, `POST /auth/passkeys/signin`. Tested against a software authenticator (`tests/test_passkeys.py`), including a credential minted for another origin and a replayed assertion. |
| `media` / `media_links` | `media(kind: youtube/photo/file, url | storage_key, …)`. `media_links` has **three nullable FKs** (`fixture_id`, `player_id`, `match_event_id`) with a CHECK that exactly one is set — real FKs and cascades, unlike `target_type/target_id`. **In use for player profile photos** (a `photo` media row + a link with `role='profile_photo'`, `services/media.py`) **and fixture video** (a `youtube` row + a link with `fixture_id`, `role='match_video'`, `services/fixture_media.py`: `GET/POST /fixtures/{id}/media`, `PATCH/DELETE …/media/{media_id}`; any YouTube link shape is parsed to the 11-char id, the card only mounts the `youtube-nocookie` iframe when tapped, and `FixtureService.delete` clears the media rows the cascade would orphan). Files live under `settings.media_dir` (`/data/media` in production, mode 600), never a public bucket; uploads are re-encoded with EXIF/GPS stripped into `-full.jpg` (1200px) and `-thumb.jpg` (256px square). Served only via `GET /players/{id}/photo?size=` with the player's access rules; `PlayerRead.photo_key` is a random token that changes per upload for cache-busting (media ids get reused by SQLite). Fixture and goal-clip media reuse the same table; only the routes are missing. |

| `grounds` | Geocoding cache for the little map on a fixture (`services/grounds.py`): one row per normalised ground name with `lat`/`lon` from **OpenStreetMap** Nominatim (no API key, no billing, no third-party trackers - unlike Google's Embed API). Misses are cached too, so an unplaceable name isn't retried on every page view, and a geocoder being down just means no map. `GET /grounds/lookup?q=`. |

Conventions: integer PKs, `created_at`/`updated_at` on mutable tables, enums as
`String` + `CHECK` (values in `models/enums.py`, mirrored by Pydantic), FK
enforcement via `PRAGMA foreign_keys=ON` on every connection (`db/session.py`),
deterministic constraint names (`db/base.py`).

### Access rules (services/access.py)

- Team-scoped data (team-season, squad, fixtures, stats): role on that team ≥ viewer to read,
  ≥ coach to write. Role on a team = max(club role, cohort role, direct team role).
- Players: anyone in the cohort can see names (so squads can pull from the cohort pool);
  editing needs coach+ on the cohort or on a team whose squad the player is in.
- Cohort overview and player moves between teams: cohort-level coach+.
- Users: an admin sees/creates users only within scopes they administer; the last club
  admin can't demote themselves.
- Club-wide lookups (opposition `teams`, `competitions`) are not team-scoped, so they get
  no check for free: every write calls `access.require_any_coach()` - any coach may maintain
  them (they create an opposition when adding a fixture), a viewer may not. Award types are
  stricter: club-wide ones need a club admin.
- The frontend hides what you can't do (`canEdit`, `isAdminSomewhere`), but the API is
  the enforcement point - every test in `tests/test_access.py` hits the API directly.

### How the four future features land

1. **Player cards** — photos done; `squad_members` per team-season +
   `GET /players/{id}/stats?team_season_id=` + `GET /players/{id}/memberships` (history).
2. **Media** — profile photos are done (see `media` above); fixture photos and goal
   clips reuse `services/media.py` with `media_links.fixture_id` / `match_event_id`.
3. **Positions per appearance** — `appearances.position_id` exists; expose it in the
   entry flow (currently sent as `null`).
4. **Time on pitch** — write `player_stints`; `PlayerStatsRow.minutes` already flips from
   `None` to a number once every appearance has stints.

## Stats

`backend/app/services/stats.py` is pure functions over loaded rows (`team_record`,
`form`, `player_rows`, `highlights`, `minutes_for_appearance`, `score_warnings`) plus
`StatsService` that loads via repositories. `tests/test_stats.py` asserts hand-checked
totals for the demo season in `services/bootstrap.py` — the docstring there is the
answer key. If you change aggregation, change both.

Rules worth knowing: `player_rows` starts from the squad and adds anyone else with an
appearance - that is how a guest appears, flagged `is_guest` and keeping their own number;
only `status='played'` fixtures with both scores count; form is
the last five played, chronological; leaderboard sorts goals → assists → apps → name;
highlight tiles list every tied name and show `—` at zero; league-only filters
`competition.type == 'league'`; minutes are `None` until every appearance has stints.

## API

`/api/v1`, all routes need the session cookie except `POST /auth/login`. Docs at
`/api/docs`. `GET /auth/me` returns the user plus every team/cohort they can reach
(with their role and the team's current team-season) - the client routes off it.
Team-scoped resources live under `/team-seasons/{id}/...` (squad, stats); fixtures take
`?team_season_id=`; the age-group view is `GET /cohorts/{id}/overview?season_id=`.
The one that matters: **`PUT /fixtures/{id}/result`** takes the whole
result (score, appearances, goals+assists, awards) in one transactional write and marks
the fixture played — that's the under-a-minute flow, and it's idempotent so it can be
queued offline later. **Live entry** (`/fixtures/{id}/live/start|squad|goals|against|finish`,
`services/live.py`) writes the same result one tap at a time while `status=live`; `finish`
makes it `played` and the UI hands over to the entry screen for awards. `PUT /result` is
409 while live, so a fixture is only ever on one path. Errors are `{"detail": "..."}` with
404/409/422/401.

Times are naive UK wall-clock (`kickoff_at`, `sent_at`): forms send the `datetime-local`
value as typed, never `toISOString()`; `services/messages.arrival_time` goes through
Europe/London for the arithmetic.

Frontend types are generated: `make api-client` (exports `openapi.json` without a
running server, then `openapi-typescript`). CI should run `make check-api`.
`lib/api/client.ts` wraps `openapi-fetch` + `openapi-react-query`; query keys are
`["get", "/api/v1/…"]` so `invalidateQueries({ queryKey: ["get", "/api/v1/fixtures"] })`
covers every fixture query.

## Reports

`backend/app/services/reports.py` renders the **matchday sheet**: one A4 page for the
next (or a given) fixture - fixture details and previous meetings, season record,
last match with scorers and both POTMs, the squad with appearances-out-of-played
(fewest shaded, the fairness nudge), an "available" tick box per player (pre-filled from
availability when recorded: ticked = available, crossed = not) and a ruled plan box.
`GET /team-seasons/{id}/reports/matchday.pdf?fixture_id=`; coaches only, since it
names children. Pure Python (fpdf2, core Helvetica, so stick to Latin-1 text); the
crest is `app/assets/crest.png`. Tests extract the text with pypdf and assert on it -
no golden files. The UI links to it from the Fixtures "Next up" card and a fixture's
page; same-origin, so it's a plain `<a download>`.

## Deploying (DigitalOcean droplet)

Production is one $6 droplet in London (`abgfc`, 1GB, Ubuntu 24.04), running
`docker-compose.prod.yml`: Caddy (automatic Let's Encrypt) → Next → API. **The API has
no public port**; Next proxies `/api/*` to it over the compose network. SQLite and
media live on the droplet at `/data`. Images are built by `.github/workflows/images.yml`
on every push to `main` and pushed to GHCR (`ghcr.io/garethmd/abgfc-tracker-{api,web}`,
tagged `latest` + commit SHA) - the 1GB box runs the app but can't build it.

- **First time**: `doctl auth init`; register a key with `doctl compute ssh-key create`;
  `SSH_KEY_ID=… make droplet` (uses `deploy/cloud-init.yaml`: key-only SSH for the
  `deploy` user, ufw 22/80/443, unattended upgrades, fail2ban, Docker, 2GB swap, repo at
  `/opt/abgfc`). Then write `/opt/abgfc/.env` (mode 600) from `.env.production.example`
  and run `make deploy`.
- **Secrets** live only in `/opt/abgfc/.env` on the box. `ABGFC_ENV=production` makes the
  API refuse the dev secret key / coach password, hides `/api/docs`, and sets `Secure`
  cookies. Locally, the gitignored `.env.production` holds `DEPLOY_HOST=deploy@<ip>` and
  the initial admin password.
- **Deploy**: **`main` auto-deploys.** `.github/workflows/ci.yml` runs lint/typecheck/tests/
  `check-api` on every PR and push; on `main` it then builds the images, pushes them to
  GHCR, SSHes to the droplet (secrets `DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`,
  `SITE_ADDRESS`), pulls, swaps containers and checks `/api/health` through Caddy. Pull
  happens before swap, so a failed pull leaves the old version running; deploys are
  serialised by a concurrency group. `make deploy` does the same by hand; `make prod-logs`,
  `make prod-shell`. **Roll back**: set `IMAGE_TAG=<commit sha>` in the box's `.env` and
  run `make deploy` (every main commit's images are tagged with its SHA), or restore a
  backup. Branch protection requires the checks on PRs; admins can still push to `main`.
- **Backups**: DigitalOcean weekly droplet backups are on (Sun 04:00 UTC, 28-day
  retention, whole disk incl. media; restore = replace the droplet). Plus, free:
  `deploy/backup.sh` runs nightly at 02:00 via the
  deploy user's crontab (installed by `make deploy`), using SQLite's online backup +
  integrity check into `/data/backups`, keeping 14 days; `/data/backups/backup.log` says
  whether it ran - **look at it after a deploy** (it failed silently for a week in Sept
  2026 when the DB became root-owned; the script now reads it with `sudo -n`). `make backup` takes a fresh copy and pulls it to the gitignored
  `data/backups/` on your Mac - do this now and then, it's the off-box copy.
  `make restore FILE=data/backups/abgfc-….db` stops the API, keeps the current DB as
  `pre-restore-…`, swaps the file in and waits for health. If a coach thinks they've
  broken something: stop entering results and tell Gareth; the nightly copy is at most
  a day old.
- **Domain**: `https://abgfc.neuralaspect.com` (A record `abgfc` → the droplet IP at IONOS,
  where neuralaspect.com's DNS lives). Caddy issues and renews the certificate itself;
  nothing to do at renewal time. The pre-domain `<ip>.sslip.io` address 301-redirects
  to it (`LEGACY_ADDRESS` in the box's `.env`). If the droplet IP ever changes: update the
  A record, `DEPLOY_HOST`/`DEPLOY_KNOWN_HOSTS` secrets, and `.env.production`.

`backend/app/services/exports.py` builds the **season spreadsheet** (`GET
/team-seasons/{id}/reports/season.xlsx`, coaches only): the five tabs of the coaches'
original Google Sheet - Summary, Fixtures, Match Stats, Appearances, Squad - with the
same headers, colours, validations and conditional formats. Records, squad totals and
lookups are **live formulas** (Excel-2007-era functions only, so they evaluate in Excel,
Numbers, Google Sheets and LibreOffice); the text the original computed with Google-only
functions (scorers, last 5, highlight names) is written by the app with a cell comment
saying so. `tests/test_exports.py` recalculates the file in LibreOffice when it's installed
(`brew install --cask libreoffice`) and asserts the Summary equals the stats service -
run it after touching a formula. Buttons: dashboard header and Settings → Seasons.

## Frontend notes

- Mobile-first: bottom nav, 44px+ targets, sticky save button above the nav,
  bottom sheets for pick-lists. Desktop gets a sidebar at `md`. Confirm with the shadcn
  `Dialog`, never `confirm()` (dead inside the desktop app's web view).
- Dark mode via `next-themes` (class strategy); one accent (`--primary`, club blue)
  used for CTAs and active states only.
- Auth: `proxy.ts` only checks the cookie exists; the API validates it, and
  `client.ts` hard-redirects to `/login` on any 401. Sign-in and sign-out are full
  reloads so no query cache survives a user switch on a shared phone.
- URLs carry the team (`/blues/fixtures`). `(app)/page.tsx` sends a single-team coach
  straight to their team; the team switcher only appears when there is somewhere else
  to go. Selected season per team lives in localStorage (`team-context.tsx`).
- The team's `colour` becomes `--primary` inside `TeamProvider` (`.team-accent` in
  globals.css lifts it in dark mode).
- Next 16: `params` are Promises (`use(params)`), `LayoutProps`/`PageProps` are generated
  by `next typegen`, read `frontend/node_modules/next/dist/docs` before assuming APIs.
- Offline/optimistic writes are not built yet; TanStack Query is the seam
  (persist the mutation cache + `onMutate` on the result submit).

## Importing fixtures from FA Full-Time

The FA site blocks automated fetching (Cloudflare challenges even headless browsers; no
feed; the ECAL calendar widget is disabled for this league), so import is **paste-based**:
`/[team]/fixtures/import`. The page captures the clipboard's HTML on paste (it keeps the
`displayFixture.html?id=` links → `fixtures.external_id`) and falls back to the tab-
separated text. `services/imports.py`: `parse_fa_fixtures` → `FixtureImportService.preview`
classifies each row - `existing` (same team season + same date, or same FA id; only
blanks are filled), `create`, `conflict` (same date, different opponent), `skip` (another
team's row) - with opposition/competition suggestions from `similarity()` (normalised
names, token containment, Jaccard; abbreviations like "CPR" need a human). Nothing is
written until `apply` with the coach's per-row decisions. Kick-off times are taken as
listed (08:00 is often the FA's placeholder). New opposition names have the age token
stripped. `POST /teams/{id}/merge` folds duplicate opposition rows (fixtures re-pointed);
UI in Opposition → the pencil on a row.

## Out of scope (deliberately)

CSV import from the sheet, **file** uploads on a fixture (YouTube links are in - see
`services/fixture_media.py`), league tables, scraping FA Full-Time. Captain is recorded as a
team award (the Blues' "Captain"), not `appearances.captain` - see the roadmap before
writing that column from any path.
