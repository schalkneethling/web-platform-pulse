# Web Platform Pulse

A daily digest of what changed across the web platform — Baseline transitions,
browser support changes, browser releases on every channel, standards signals,
and first-party commentary — delivered by email and rendered in a small reader
app.

## What it watches

| Source                                                                 | What it observes                                                                                       |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [web-features](https://github.com/web-platform-dx/web-features)        | Features reaching Baseline (newly/widely available) and per-browser support changes                    |
| Chromium Dash                                                          | Chrome releases: Stable, Beta, Dev, Canary                                                             |
| Mozilla product-details                                                | Firefox releases: stable, Beta, Nightly                                                                |
| Apple developer releases RSS                                           | Safari releases: stable, beta, Technology Preview                                                      |
| nodejs.org dist index, GitHub releases                                 | Runtime releases: Node.js (Current and LTS), Deno, Bun                                                 |
| Mozilla & WebKit standards-positions                                   | Vendor positions on proposals: taken, revised, or first published                                      |
| [Chrome Platform Status](https://chromestatus.com)                     | Chrome feature status: shipped, origin trial, behind a flag, deprecated, removed                       |
| [w3c/browser-specs](https://github.com/w3c/browser-specs) + api.w3.org | W3C spec lifecycle transitions (FPWD, CR, Recommendation, …) with editor and working-group attribution |
| [w3ctag/design-reviews](https://github.com/w3ctag/design-reviews)      | TAG design reviews opening and closing, with the `Resolution:` verdict (satisfied, unsatisfied, …)     |
| WebKit, Igalia, Mozilla Hacks, W3C, and WHATWG blogs                   | First-party commentary, rendered as the digest's own "Voices" section                                  |

## How it works

One idempotent pipeline run does everything:

```
adapters ──▶ candidate events ──▶ correlation & de-duplication ──▶ digest assembly ──▶ delivery
(diff feeds     (what changed,       (one real-world change =        (grouped by theme,     (email; the
 against a       with provenance      one change_event row;           ranked by             persisted digest
 saved cursor)   links)               re-runs write nothing)          significance)          is the reader's)
```

- **Adapters** fetch a source's published artifact, diff it against a cursor
  saved from the previous run, and emit candidate events. A failing source is
  skipped and retried from its cursor next run; it never blocks the others.
- **Correlation** turns observations into canonical `change_event` rows: a
  candidate matching an existing event by correlation key attaches its
  provenance instead of creating a duplicate.
- **Significance** is a transparent heuristic in one pure function
  (`src/core/significance.ts`): Baseline widely available scores highest;
  pre-release browser churn (Canary, Nightly) scores lowest.
- **Delivery** is channel-based and exactly-once per digest per channel — a
  partial unique index makes "sent once" a database guarantee, so re-runs only
  resend what failed.

Every digest item links back to the sources that observed it.

## Getting started

Requirements: the [Vite+](https://viteplus.dev) toolchain the project is built
on, and Docker (for the local database and mail catcher). Vite+ downloads
Node.js and [pnpm](https://pnpm.io) at the versions pinned in `package.json`, so
you do not need to install either yourself. pnpm's settings are in
`pnpm-workspace.yaml`.

Node.js runs the pipeline and the scripts in `scripts/` as TypeScript, by
[stripping the types](https://nodejs.org/docs/latest-v24.x/api/typescript.html#type-stripping).
That works only for syntax that can be erased, so `tsconfig.json` sets
`erasableSyntaxOnly` and `vp check` rejects enums, namespaces and parameter
properties. Imports need their `.ts` extension.

```sh
vp install                 # install dependencies
vp run db:up               # disposable Postgres in Docker, migrations applied
APP_ENV=test vp run pulse -- --data tests/fixtures/web-features/old.json   # seed the cursor
APP_ENV=test vp run pulse -- --data tests/fixtures/web-features/new.json   # emit a digest
vp run dev:reader          # reader at http://localhost:5173
```

Configuration comes from [Varlock](https://varlock.dev): `.env.schema` names
every variable, and each value is a reference into the 1Password item
`web-platform-pulse` in the `dev` vault, one field per variable. There are no
`.env` files to fill in. `APP_ENV=test` swaps the whole item for the
committed `.env.test` -- the local Docker services and placeholders -- which
is what the commands above, `vp test`, Playwright, and CI run under. Anything
else (`vp run pulse` against live sources, `vp dev`) resolves through the
[1Password CLI](https://developer.1password.com/docs/cli/) and the desktop
app's CLI integration, so both need to be installed and enabled.

The reader reads through PostgREST with an anon key rather than through the
dev server, so `vp run dev:reader` is the entry point: it brings up a local
PostgREST over the same Postgres and passes `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` to `vp dev`. Plain `vp dev` still serves the app,
but without those two the page can only render its error state.

The pipeline CLI (`vp run pulse`) pulls live data when run without flags.
Useful flags and environment variables:

| Flag / env                           | Purpose                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `--data <path>`                      | Web-features fixture instead of the live artifact                                       |
| `--releases <path>`                  | Browser-release fixture instead of the live feeds                                       |
| `--runtimes <path>`                  | Runtime-release fixture instead of the live feeds                                       |
| `--positions <path>`                 | Standards-positions fixture instead of the live feeds                                   |
| `--chrome <path>`                    | Chrome Platform Status fixture instead of the live feed                                 |
| `--specs <path>`                     | W3C spec-transition fixture instead of the live feeds                                   |
| `--tag-reviews <path>`               | TAG design-review fixture instead of the live issues API                                |
| `--voices <path>`                    | Voices fixture instead of the live blog feeds                                           |
| `--email` / `PULSE_SUBSCRIBER_EMAIL` | The operator's address; changing it re-points the reader and clears the `operator link` |
| `--smtp` / `PULSE_SMTP_URL`          | SMTP transport; omit it and email is skipped                                            |
| `PULSE_EMAIL_FROM`                   | Sender address                                                                          |
| `PULSE_PUBLIC_URL`                   | The reader's origin; confirm and unsubscribe links use it                               |
| `DATABASE_URL`                       | Postgres connection (defaults to the local Docker instance)                             |

Every variable in the table is an item in `.env.schema`; setting it in the
shell overrides what Varlock resolves.

`vp run pulse confirmations` sends only the pending signup confirmation
emails and exits. A plain `vp run pulse` sends them too, after the pipeline.

## Subscribers

There are two kinds of subscriber. The **operator** is the address in
`PULSE_SUBSCRIBER_EMAIL`: the pipeline creates it, confirms it without an
email round trip, and marks it with `subscriber.is_operator`. Its digest is
unfiltered, and it is the one the public reader shows. Signing in to curate is
a separate step: `vp run pulse operator link <auth-user-id>` records which
Supabase Auth user is the operator (see "Curating at `/curate`").

Everyone else signs up through the form in the reader and goes through double
opt-in:

```
reader form ──► request_subscription()      unconfirmed row
                        │
pulse confirmations ──► email with /confirm?token=…
                        │
/confirm page, button ──► confirm_subscription()   confirmed_at set
                        │
daily pulse run ──► their own filtered digest, by email only
                        │
/unsubscribe page, button ──► unsubscribe()        unsubscribed_at set
```

The three functions are `security definer` SQL functions (migrations 5 and 6)
that the browser calls through PostgREST as the `anon` role, because that
role has no access to the `subscriber` table itself. A new subscriber's first
digest covers only what was observed after they confirmed; they are never
sent the backlog.

The form is public, so the database and the sender bound what it can cost:
one confirmation email per address per day and three in total, twenty per
run, two hundred per day, and a signup nobody confirms is deleted after seven
days. A digest that fails to deliver is retried on five runs and then left.

## The weekly issue

The daily digest is the operator's monitoring tool. The weekly issue is one
short email, sent once per issue. It names up to five highlights and links to
the full issue, which the operator reads and rates on its own page (see "The
issue page at `/issues/<number>`"). Until that page is readable by subscribers,
the email goes to the operator only (see "The issue email"). An AI agent now
curates and publishes the issue from a local session; the pipeline below is what
it runs, and `/curate` remains for editing a draft by hand:

```
issue open     Sunday 06:00 UTC (issue.yml) or by hand: a draft, pre-filled with
     │         the week's twelve top-ranked events
/curate        in the reader, optional manual edits: title, intro, which events, their section, a note on each
     │
issue preview  the draft mailed to the operator, subject marked [Preview], linking to /curate
     │
issue publish  status becomes published, the operator is mailed once (ISSUE_AUDIENCE),
     │         the email links to /issues/<number>
     │
issue retry    any send that failed is sent again, for every published issue
```

The commands are `vp run pulse issue open`, `issue preview`, `issue publish`,
`issue retry` and `issue discard`. `open` needs only the database; if a draft
already exists it changes nothing. `discard` also needs only the database. It
deletes the open draft and its items so a stale draft can be replaced by a
fresh `open`, which then reuses the draft's number and computes its window from
the last issue that remains. It deletes only a draft, never a published issue,
and with no draft open it says so and exits 0. `preview` needs `PULSE_SMTP_URL`,
`PULSE_PUBLIC_URL` and the operator's address (`PULSE_SUBSCRIBER_EMAIL` or
`--email`), and writes nothing.

`publish` needs the first two settings and a draft. It refuses, and leaves the
draft a draft, unless the draft has a title and at least one included item or an
intro. `issue open` pre-fills a draft with a blank title, so a draft nobody has
edited can never be published by mistake. With no draft it exits 1 and points at
`issue retry`. After publishing it sends every email still owed for every
published issue, oldest issue first.

`retry` needs the same settings and publishes nothing, so it is safe to run
while next week's draft is open. It sends the emails that failed, for the newest
issue or an older one. Neither command sends anything twice: a subscriber with a
`sent` row is never selected again, and a subscriber is retried until five sends
have failed. A run that has a failed send exits 1, and so does a run that finds
a subscriber who has used all five attempts: it names the issue, how many
subscribers and their ids, because nothing will retry them and a clean exit
would hide that.

Only one `publish` or `retry` runs at a time. Each takes a Postgres advisory
lock for the whole run, and a run that cannot get it prints that another is
already running, sends nothing and exits 1. The lock lives as long as one
database connection, so `DATABASE_URL` must be a direct connection or Supabase's
Session pooler, not the Transaction pooler.

`.github/workflows/issue.yml` runs `open` every Sunday at 06:00 UTC, which sends
no mail, and lets you run `open`, `preview`, `publish`, `retry` or `discard` from
the Actions tab. Publishing is never scheduled: it runs only when someone starts it, whether the
agent from a local session or a person from the Actions tab.

### Curating at `/curate`

The agent now writes the issue, so this page is no longer the normal way to make
one. It still exists and still works: use it to edit a draft by hand, for
example to fix a title or a note before `issue publish`. What follows describes
the page as it stands.

Open `/curate` on the reader and press "Sign in with Google". The reader asks
the database whether that account is the operator. The database answers by the
account's Supabase Auth user id, the `sub` claim of its token, and by nothing
else in the token: `subscriber.auth_user_id` holds the operator's id, and
`is_operator_request()` (migration 10) is true only for a token whose `sub`
equals it. The email address and the list of linked providers are not read,
because the owner of an account can change its address and the list names every
provider linked to the account, not the one used to sign in. Any other account
sees "This account is not the operator" and can read and write nothing,
whatever the browser does, because the check lives in the database and not in
the page.

That page also shows the signed-in account's user id, and nothing else about
the account, so the operator can link it (see the one-time setup below). Until
`operator link` has run, nobody is the operator in the browser. If the operator
address changes, the pipeline moves the operator flag and the link is cleared
with it, so the new operator is unlinked until `operator link` runs again.

The page lists the draft's window, included events first, with its dates in
UTC, the way the digest email writes them. Each event has an Include checkbox
and, once included, a section and a note. Changes save as you make them: the
checkbox and the section on change, the note, title and intro when the field
loses focus and its text has changed. Each save sends only the field that
changed, so a page left open in another tab cannot overwrite the field next to
it with a stale value. Each item says "Saved." or why it was not saved: a failed
note or heading keeps what you typed, and a failed include or exclude puts the
checkbox back and says so. While any field has text that is not saved, or a
save in flight, the browser asks before you close or leave the page. The page
shows the first 50 events that are not in the issue and a "Show 50 more"
button for the rest.

The public pages (`/`, `/confirm`, `/unsubscribe`) use a separate Supabase
client that never holds a session, so they send the anon key and look the same
to everyone, including an operator who is signed in. Only `/curate` keeps a
session.

Locally there is no Supabase Auth server (only Postgres and PostgREST), so the
sign-in button works only against a real Supabase project. The browser tests
sign in by storing a session minted with the local secret.

### The issue email

The email is a notification, not the issue. Until the issue page is readable by
subscribers it goes to the operator only: its "Read the full issue" link opens
`/issues/<number>`, which only the operator can open, so mailing anyone else
would send a link that fails. `ISSUE_AUDIENCE` in `src/core/issue.ts` holds this
rule, and it changes to `"subscribers"` in the same commit that opens the page to
them. While it is `"operator"`, `publish` prints how many confirmed subscribers
were left out (a count, never addresses), and `retry` and the report of
subscribers who ran out of attempts ignore them too. The email carries the issue's title, the
intro when there is one, a "Highlights" list of at most five item titles, one
sentence saying how many more items the full issue has when there are more, and
a prominent "Read the full issue" link to `<PULSE_PUBLIC_URL>/issues/<number>`.
The highlights are the lead section's items first, in position order, then the
other included items in section and position order. A title links to its source
only when that source is an http or https URL. The unsubscribe link and the
`List-Unsubscribe` header are unchanged, and the plain-text body carries the
same content.

The preview has the same shape, the `[Preview]` marking in the subject and the
text body, and the banner when no included item has a note. Its link is labelled
"Open the draft to review it" and goes to `/curate`, because a draft has no
issue page.

### The issue page at `/issues/<number>`

The operator reads a published issue here and votes on every item. The page uses
the same client and the same sign-in as `/curate`, so the public pages still
never send a session token. A path that is not `/issues/<digits>` shows "Not
found" and reads nothing. Signed out, the page offers "Sign in with Google" and
shows no issue data. The Supabase redirect allow-list holds only `/curate`, so
sign-in still returns there: the page leaves its path in `sessionStorage`, and
`/curate` sends the browser back to it once it finds a session. `/curate` uses
the remembered path only when it matches `/issues/<digits>` exactly, and clears
it either way, so it cannot become an open redirect.

The page holds no access rule. For an account that is not the operator, a draft,
or a number that does not exist, the database returns nothing, and the page says
so: "This account is not the operator", or "Issue N was not found, or it has not
been published yet".

For a published issue the page shows the number, title, intro and window (in
UTC), then the included items grouped by section in the email's order, each with
its source name, its note when it has one, and two toggle buttons, "Useful" and
"Not useful". Pressing the pressed button withdraws the vote. "Not useful" reveals
an optional reason (the item should not have been included, or the write-up was
not useful) and an optional comment. The vote saves at once; the reason and the
comment save when they change or lose focus, with the same "Saved." line and
leave-page warning as `/curate`. "Useful" drops a stored reason and comment.
Below the items, "Not included this week" lists the window's other events, most
significant first, 50 at a time, each with a "Should have been included" button
and an optional comment. A line above the items counts the items rated so far.
Nothing re-sorts or takes focus while the operator is on the page.

### Feedback on published issues

Migration 12 stores the operator's review of each published issue, for the agent
that curates the next one. `issue_feedback` holds at most one verdict per issue
and event: `up` or `down` on an included item, or `missed` on an event the
curator left out that was first observed in the issue's window. Only a `down`
may carry a reason (`item`: it should not have been in the issue, `writeup`:
the write-up was poor), and a comment is optional. `issue_item.rationale` records
why the curator picked an item. It is written with the database connection
(`setItemRationale`, a draft only) and no API role can call the function behind
it.

The operator reads the table through PostgREST and writes it only through
`issue_set_feedback` and `issue_clear_feedback`, which refuse a draft issue and
anyone but the operator. `anon` holds no privilege on the table, and
`authenticated` holds `SELECT` behind the operator policy and nothing else.
The issue page above is the browser side of this. `vp run pulse issue feedback` prints the feedback of every published issue,
newest first, one block per issue, with each item's rationale and note beside
the vote. The agent reads it before it curates, then selects and writes by the
rules in [`curation/rubric.md`](curation/rubric.md), which is the first file to
read before building an issue. Each vote that changes a rule is logged there.

### One-time production setup

1. In the Supabase dashboard, enable the Google provider under Authentication
   and give it a Google OAuth client. Google's authorised redirect URI is the
   project's `https://<project-ref>.supabase.co/auth/v1/callback`.
2. Under Authentication, URL Configuration, add the reader's origin and its
   `/curate` page (`https://<reader origin>/curate`) to the allowed redirect
   URLs. Without this, Supabase sends the operator back to the Site URL.
3. Apply migrations 9 to 12 in the SQL editor, in order, before merging the
   code that uses them, as with every migration.
4. Run the pipeline once so the operator exists (`vp run pulse`, with
   `PULSE_SUBSCRIBER_EMAIL` set to the operator's address).
5. Sign in once at `/curate` with the operator's Google account. The page says
   the account is not the operator yet and shows its user id.
6. Copy that id and run
   `vp run pulse operator link <auth-user-id>`. Reload `/curate`: the draft is
   there. `vp run pulse operator unlink` undoes it.
7. Turn off email-and-password sign-ups under Authentication. This is defence in
   depth and not what the check relies on, which is the auth user id: with
   password sign-ups off, there is no second account to look after, and no
   account registered with the operator's address that Supabase could later link
   to the operator's Google identity.

## Testing

```sh
vp check          # format, lint, type check
vp test           # unit + integration (starts Postgres and Mailpit in Docker)
vp run test:e2e   # Playwright against the seeded reader
```

Integration tests deliver real email into [Mailpit](https://mailpit.axllent.org)
(`smtp://localhost:54330`, UI on `http://localhost:54331`) and assert on its API.

The e2e run adds a PostgREST container (`http://localhost:54332`) so the
browser exercises the same client, the same anon role and the same
row-level-security policies the deployed reader will. It also starts Mailpit,
because the curation spec previews and publishes an issue through the real
mail sender. That spec and the PostgREST curation spec share the single draft
the database allows, so `playwright.config.ts` runs them one after the other.

## Deployment (prototype)

The prototype runs on free tiers end to end — see `NEXT_STEPS.md` for the full
walkthrough and what comes next.

- **Supabase** hosts Postgres; apply `supabase/migrations/` in the SQL editor.
- **Resend** provides SMTP: `smtps://resend:API_KEY@smtp.resend.com:465` (the
  `smtps://` scheme matters — port 465 expects TLS from the first byte).
- **GitHub Actions** (`.github/workflows/pulse.yml`) runs the pipeline daily at
  07:00 UTC, with `workflow_dispatch` for manual runs. A second workflow
  (`confirmations.yml`) sends pending signup confirmations every 15 minutes.
- **Cloudflare Workers** hosts the reader as static assets (`wrangler.jsonc`),
  deployed by `.github/workflows/deploy.yml` on every push to `main`.

1Password is used on the development machine only. The workflows read
GitHub's own repository secrets -- `DATABASE_URL`, `PULSE_SMTP_URL`,
`PULSE_PUBLIC_URL`, `PULSE_SUBSCRIBER_EMAIL`, `PULSE_EMAIL_FROM`, `VITE_SUPABASE_URL`,
`VITE_SUPABASE_ANON_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` --
and one command copies them there from the `web-platform-pulse` item:

```sh
vp run secrets:push --dry-run   # list what would be pushed
vp run secrets:push             # resolve from 1Password, push with `gh secret set`
```

Rotating a value means editing the item and running that command again. No
1Password credential lives outside the laptop, so there is no service account.

The two `VITE_` values are compiled into the bundle and are public by design:
the anon key selects a Postgres role, and `supabase/migrations/` is what
decides what that role may read. The Cloudflare API token needs only the
"Edit Cloudflare Workers" permission.

The reader shows the operator's most recent digest to anyone who visits, and
only that one: migration 7 restricts the `anon` role to the operator's digest
rows, so another subscriber's filtered digest is not readable through the
public key.

Apply every migration before the code that depends on it is merged. The
pipeline reads columns that migrations 5 to 8 add, so a deploy ahead of the
SQL editor fails the daily run.

## Project layout

```
src/
  adapters/        one module per source: fetch + parse into candidate events
  core/            pure domain logic: event types, diffs, significance, digest order
  store/           PostgreSQL persistence: ingest, digest assembly, delivery records
  delivery/        channels (email) and transports (SMTP)
  cli/             the pipeline and its prototype trigger
  reader/          React app: the latest digest, signup, the operator's /curate page and the issue page
supabase/          migrations (Supabase-compatible SQL)
tests/             integration tests and shared fixtures
e2e/               Playwright tests against the seeded reader
```

## License

[MIT](LICENSE)
