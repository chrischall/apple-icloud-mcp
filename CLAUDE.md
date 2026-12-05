# apple-icloud-mcp — Apple services from any OS

Node/TypeScript stdio MCP server that reaches Apple's web services from any OS: Apple Music (official API +
opt-in web-player API), iCloud Calendar (CalDAV), Contacts (CardDAV) and Mail (IMAP/SMTP), Apple Maps Server
API, WeatherKit REST, and iTunes Search/charts. 59 tools, all prefixed `apple_`. Built to be hosted on
mcp-host (Linux, gVisor, egress through an HTTPS proxy, scale-to-zero) as well as run locally. Published as
`apple-icloud-mcp` (unscoped; bin of the same name). Unofficial — not affiliated with Apple, and every description
says so. Before its first release it was `aws-mcp` ("Apple Web Services"), renamed because that reads as Amazon Web
Services: never shorten the name to "AWS", and **never use an `AWS_` env prefix** — that namespace is the Amazon
SDK's (a packaging test enforces it).

## Commands

```bash
npm run build          # tsc → dist/, then mcp-utils-bundle → dist/bundle.js (the .mcpb entry). --no-zod-alias:
                       # the zod/v4 CJS alias would add a second ~1 MB zod copy for no behaviour change
npm test               # tsc typecheck (tsconfig.test.json: src + tests + scripts) + vitest run
npm run test:coverage  # what CI runs: 100% lines/branches/functions/statements on src/** (excl. src/index.ts)
npm run dev            # node --env-file=.env dist/index.js
npm run notices        # regenerate THIRD_PARTY_NOTICES.md (the bundle script does this too)
npm run skills:check   # the generated fleet sections in skills/*/SKILL.md are current (--write after npm run build)
npx apple-icloud-mcp music-auth   # one-time MusicKit sign-in that prints APPLE_MUSIC_USER_TOKEN
npx apple-icloud-mcp music-auth --print-developer-token --days 7   # hand out a dev token, never the .p8
npx apple-icloud-mcp doctor [service…] [--json]   # apple_healthcheck from a terminal; exit 0 ok / 1 failing / 2 usage
```

## Architecture

```
src/
  index.ts          entry: .env, `music-auth` / `doctor` CLI dispatch, runMcp(REGISTRARS, SERVER_INSTRUCTIONS)
  instructions.ts   SERVER_INSTRUCTIONS: MCP instructions sent at initialize — per-service env vars + cross-tool workflows
  doctor.ts         `doctor` CLI: healthReport() (shared with apple_healthcheck) rendered for a terminal
  registry.ts       REGISTRARS + HEALTH_PROBES — the single list the server AND tests/manifest-roster use
  version.ts        VERSION (x-release-please-version)
  config.ts         APPLE_SERVICES, APPLE_WRITE_MODE (none|additive|all, fail-closed), DISPLAY_TZ, timeouts
  errors.ts         AppleToolError family with stable `code`s; rememberSecret/scrub literal-secret redaction
  http.ts           the ONE HTTPS chokepoint (global fetch, host allowlist, timeouts+cancel, bounded retries,
                    manual redirects, streamed size cap, UnconfirmedWriteError for unknown write outcomes)
  apple-keys.ts     .p8 normalization/validation, ES256 tokens for MusicKit, Maps (/v1/token exchange), WeatherKit
  icloud-auth.ts    ICLOUD_USERNAME/ICLOUD_APP_PASSWORD + the credential-rejection latch (memory + disk, 24 h)
  time.ts           strict date parsing (offset-less = wall clock in DISPLAY_TZ), DST-correct formatting; zone
                    offsets read from Intl once per zone and UTC hour (an hour a change falls in is read every time)
  state.ts          tiny 0600 JSON caches under $MCP_DATA_DIR/.apple-icloud-mcp, bound to the credential
  health.ts         HealthProbe contract + makeProbe; tools/healthcheck.ts runs them all (apple_healthcheck)
  tools/_shared.ts  defineTool (service switch + write-mode gate + structured scrubbed errors), ANNOTATIONS,
                    pageInfo/pagedResponse (paging facts FIRST), jsonResponse (minified)
  tools/hints.ts    familyMeta = mcp-utils mintMeta('family') + alias lists; `defineTool` requires `_meta` on every tool
  tools/_confirm.ts thin wrapper over mcp-utils confirmWrite; spent tokens in mcp-utils' file store
                    ($MCP_DATA_DIR/.mcp-confirm/spent, or ~/.apple-icloud-mcp/confirm-spent locally;
                    APPLE_STATE_CACHE=false → memory only); stateRevision
  music/            Apple Music: credentials (official|web), client, web-token scraper, 25 tools, auth-cli
  dav/              WebDAV client, multistatus XML (xmldom), iCloud discovery (shared by calendar + contacts)
  calendar/         CalDAV events: ical.js parse/expand/build, ids with #occ=, series edits, free time
  contacts/         CardDAV: raw-line vCard 3.0 editor, entryIds, book cache keyed by getctag
  mail/             imapflow + nodemailer SMTPConnection, CONNECT tunnel, HTML→text, safe move
  maps/ weather/ itunes/
tests/              mirrors src/; tests/_setup.ts blanks APPLE_*/ICLOUD_*/DISPLAY_TZ/MCP_CONFIRM_*/MCP_HOST_CONFIRM_*,
                    pins MCP_DATA_DIR to a temp dir (mcp-utils isolateStateDir + home-leak guard), stubs fetch
                    to THROW, makes retry sleeps instant
```

A module exports `register<X>Tools(server, deps?)` from `src/<x>/tools.ts` and `<x>Health` from
`src/<x>/health.ts`; `registry.ts` wraps each registrar so it receives the server ONLY (runMcp passes its own
`deps` as the 2nd argument). Add a tool → register it through `defineTool` → add it to `manifest.json`
(`tests/manifest-roster.test.ts` fails otherwise) and to the README table, and give it a `_meta: familyMeta(…)` hint with its
intent in `tests/mint-hints.test.ts` (`null` only for apple_healthcheck). The one canonical read is
`apple_calendar_list_events` (whats-on, `view: "brief"`, src/calendar/brief.ts on mcp-utils' briefLine/briefResult); a new canonical read must
answer whats-new/due/on and be a read.

## Rules every tool follows (tested — don't weaken)

- **Config is read at CALL time, never at import or registration.** CI boots the bundle with `env -i` and
  fails if only the healthcheck is listed; `tests/server-boot.test.ts` spawns the real bundle with no env.
  Missing config → `ConfigError(service, msg, missingVarNames, hint)` from the handler.
- **Global `fetch` only** (through `httpRequest`) — on mcp-host `HTTPS_PROXY` + `NODE_USE_ENV_PROXY=1` is the
  only way out, and a library with its own HTTP stack silently bypasses it. Raw TCP (IMAP/SMTP) is tunnelled
  through the proxy explicitly (mail/smtp.ts, imapflow `proxy`).
- **Host allowlist** (`ALLOWED_HOSTS` + `.icloud.com` suffix in http.ts) must match `mint.yaml` `egress.allow`
  (a test checks). Redirects are followed by hand; credential headers never cross a service family
  (`credentialFamily`: iCloud / Apple Music / the host), but survive iCloud's partition-host hops.
- **Input schemas are `z.strictObject`** — an unknown argument is an error, never silently dropped.
- **An error never renders as an empty result.** Throw; `defineTool` turns it into
  `{error:{code,message,hint,…}}` with `isError`, scrubbed of every credential (`rememberSecret` every value
  you read — `redactSecrets` doesn't know Apple's token shapes or app-specific passwords).
- **Paging facts before data** (`pagedResponse`); no silent caps — anything cut says so in a note.
- **Every instant carries an explicit offset plus a `…Display` sibling** (`putInstant`); dates stay `YYYY-MM-DD`.
  Parse user dates only with `parseDateInput` (strict, whole string; offset-less = wall clock in the zone).
- **Writes re-read to verify** and report `verified`/`warnings`; an unknown outcome is `UnconfirmedWriteError`
  ("may have landed — check before retrying"). Only 429 is ever retried on a non-idempotent request.
- **Structural write gate:** `APPLE_WRITE_MODE` below a tool's access → the tool is NOT REGISTERED.
  `additive` = only adds to your own account; nothing modified, removed, or sent to another person
  (calendar create refuses attendees, and music create refuses `isPublic: true`, in additive mode for that reason).
- **Confirm gate** (`confirmWrite`) on sends, deletes, playlist track removal/rewrites, and events with
  attendees (calendar create/update say so conditionally — never end a conditionally gated tool's description
  with the unconditional `CONFIRM_NOTE`); called on EVERY invocation after reads, right before the write, with a human-readable preview and
  a revision (ETag or `stateRevision`) so a stale token fails as DRAFT_CHANGED. A prompt's acceptance is bound to the
  same target+revision+payload+preview (an explicit `binding` — mcp-utils' default binds the args only, so an accepted
  "remove position 1" once removed whichever song sat there on the retry). Never a boolean `confirm` (CI lint).
- **Annotate every tool** from `ANNOTATIONS` (an unannotated tool is published as destructive).
- **Setup prerequisites live in `src/instructions.ts`, not in descriptions.** No credential env var in a tool
  description (`tests/instructions.test.ts`); an unconfigured call's `ConfigError` names what is missing. Only the
  web-only Music tools keep a short `Web-player API only (unofficial).` tag. Keep it under 1,800 chars.
- stdout is JSON-RPC: `console.error` only. imapflow's default logger writes to stdout — always `logger: false`.

## Service notes (the things that bit, or would have)

**Apple Music** — two credential profiles (music/credentials.ts). *Official*: `api.music.apple.com`, developer
token self-minted (12 h) from the `.p8` or `APPLE_MUSIC_DEVELOPER_TOKEN`, `Music-User-Token` from
`music-auth`. *Web* (opt-in via `APPLE_MUSIC_WEB_USER_TOKEN` = the `media-user-token` cookie):
`amp-api.music.apple.com`, the web player's own developer token scraped from
`music.apple.com/assets/index~*.js` (tokens start `eyJ0eXAi`; pick `iss: AMPWebPlay` / latest `exp`; cached to
disk, re-read at most hourly near expiry and at most every 10 min after a 401), `Origin:
https://music.apple.com`, never `x-apple-client-version`. Routing: catalog → official dev token else web;
library → official (dev + user token) else web; rename/delete/remove/reorder/move/unfavorite → web only
(Apple's official API cannot do them). A 401 on official with web mode on replays on web and says so.
Responses report `backend`. Track removal is `DELETE …/tracks?ids[library-songs]=…&mode=all` (removes EVERY
occurrence; `mode` mandatory; videos use the same key); reorders `PUT` the full list built from a fresh full
read; `PATCH` sends name+description+isPublic together like the web player. Apple-curated/collaborative
playlists are `canEdit:false`. `next` hrefs drop `limit` — always send explicit `offset`/`limit`.
Apple's reads lag its writes: `write-log.ts` keeps EVERY write of the last 2 min per playlist (keeping only the
latest let a second quick write hide the first): a rewrite (remove/reorder) records the order it replaced, an
add/create the copies of each track a read must show (never the add's own, possibly stale, read). A rewrite that
lands supersedes the entries its read showed (`mark()` → `recordRewrite`); an unconfirmed one is kept alongside.
`playlistStateRefusal` refuses a rewrite whose read doesn't show one of them, or whose `expectedRevision` doesn't
match (`PLAYLIST_CHANGED`); every rewrite returns the new `revision`. add_playlist_tracks refuses the same way when
its duplicate check would run on such a read (`skipDuplicates:false` appends with a warning) and verifies by
PRESENCE, not count. `update_playlist` PATCHes the full attribute set, so `PlaylistAttributeLog` refuses one whose
read doesn't show a name/description/visibility this process set in the last 2 min. A write whose read may lag is
never skipped as "already so": `set_rating` always sends (PUT/DELETE are idempotent) and `move_playlist` always PUTs
the parent. The health
probe uses `GET /v1/test` (a catalog id can be withdrawn) and checks each backend independently.

**iCloud DAV** (dav/) — discovery: `PROPFIND /` Depth **0** → principal → home-set, an ABSOLUTE URL on the
partition host (moved by href, not redirect). Credentials go only to `https://*.icloud.com`. 401 latches the
credential (`icloud-auth.ts`) on EVERY request — the cached-home `probe` too, so a cold start with a disk
discovery record doesn't re-send a revoked pair to rediscover (the probe answers only 403/404/410); a bare 403 latches only on the two discovery hosts (on partition hosts it's
usually a read-only calendar), and a CDN/WAF block page (mcp-utils `detectEdgeBlock`) never latches — the password was never judged. REPORT responses include the collection's own href — skip it (`sameResource`).
A 207 on DELETE/MOVE is a partial failure, not success. The dsid in paths is scrubbed from errors. The latch is
persisted (`icloud-rejected.json`, salted digests + time) so a hosted cold start doesn't re-send a revoked
password; the healthcheck runs the iCloud probes one at a time until one answers, so a revoked pair is sent once.

**Calendar** — event id `<calendarId>/<file>.ics`, occurrence `…#occ=<UTC Z | YYYY-MM-DD>` (parsed from the
end). **Two zones per call** (`CallZones`): DISPLAY_TZ reads floating values, makes every `#occ=` key and compares DATE
values inside a series, so a floating key never depends on `timeZone`; the request zone (`timeZone`, else the same
string) reads offset-less input, is the zone new values are written in, formats every time and note, is `editSeries`'
request-clock ruler, and draws all-day days in windows and free time (`dayZone`). A bare id on a recurring series is refused for single-occurrence edits; never fall back to the first
occurrence. Recurrences are expanded client-side with ical.js (iCloud's server `expand` breaks all-day
events). ical.js has NO loop limits: VTIMEZONE rules that aren't plain yearly are swapped for the standard
zone (an invitation-controlled TZ once hung the server), and rules it would spin on are refused before it
sees them (`ruleProblem`, incl. a negative BYMONTHDAY with DAILY, which ical.js never matches; `sparseProblem`
walks a DAILY/WEEKLY rule's day filters over one 400-year cycle — ical.js steps those day by day in ONE call, and
`FREQ=DAILY;INTERVAL=7;BYDAY=TU` from a Monday never returned — charging each day the times of day it tries,
BYHOUR×BYMINUTE×BYSECOND; `timeProblem` walks a sub-daily rule's time filters over one day: ical.js steps
`FREQ=SECONDLY;BYHOUR=3;BYMINUTE=0;BYSECOND=0` a minute at a time — running through its own BYSECOND list at every
step, matching or not — and `FREQ=MINUTELY;INTERVAL=1440;BYHOUR=3` from midnight never reaches 3 AM; refused whatever its COUNT/UNTIL, as bounding the walk would mean modelling every
list ical.js steps) — keep those guards. `seriesWalker` doesn't trust ical.js's RecurExpansion with the
whole set: it hands it a view (RDATE PERIODs as their starts, no EXDATE), skips an instant already given (per kind
by rough value; across kinds only near an RDATE written another way than DTSTART), applies EXDATEs itself (ical.js's
one-pass pointer let excluded instances through), and gives up after `MAX_SKIPPED` skips per walk. A series without
an RRULE is walked by `listWalk` instead — DTSTART and the RDATEs sorted by instant (RFC 5545 makes DTSTART the
first instance; ical.js yields it only through a rule, and finds its place in a bare list by a binary search that a
value of another kind tying with it sends past it). A DATE instance of a timed series is excluded only by a
date-time EXDATE at the midnight that starts its date, by that value's own wall clock (as `recurrenceValue` writes
one) — never by an instant: midnight UTC is 8 PM in New York, another occurrence. Such an instance can be deleted
(`planDelete` refuses, in memory, an EXDATE that `alsoExcluded` finds would also remove another instance — checked
only for a series mixing the two types, in one uncapped walk) but not edited alone, split at, or moved through — an
override's RECURRENCE-ID takes the series' type and could not name it. Its walk's
`exact` says whether it comes in start order: ical.js orders floating/DATE values as if UTC, so a series mixing them
with fixed ones can stray by a zone offset — callers keep looking a margin past a target or window (`firstInstance`
only until each kind nearby has shown one). A PERIOD instance keeps its own end; a series holding one is never
retimed, split or cut short (refused). Without an RRULE, DTSTART is cut like an RDATE (one can precede it) and a
split carries it over. Never ical.js's `convertToZone` (it takes the offset at the UTC wall clock as if local, an
hour off next to DST changes): `timeAt` takes the offset in force from the zone's own UTC change list — and 0
before its first change, as ical.js reads a wall time there. Never rebuild a value already written in the series'
zone through its instant: ical.js reads a time a change skips (02:30 on spring-forward day) as an instant whose true
wall time is 01:30, so `recurrenceValue`, overrides, series shifts (the reference too: DTSTART for a bare id), a
floating UNTIL (`untilBefore`) keep such a value's own fields; `rfcInstantOf` is its RFC 5545 reading (the offset
before the change). A zone-only change is measured at the reference's instant — a day earlier for a skipped one, which
a zone changing at the same moment (Toronto for New York) is already past (`zoneShift`). Readers disagree on such a
start's instant, so an event starting at one gets DURATION, not DTEND (`setEnd`); a new series or series move TO such
a wall time is refused (every other day would repeat at the time the clocks jumped to). ical.js reads a repeated
hour's wall time as one pass (the second; the first where DST is negative, as in Dublin; floating values the first):
`setEventTimes` writes an instant on the other pass in UTC for a single event (a series keeps its wall time and says
where that occurrence now is), and a zoned end (`setEnd`) from its start as read, in UTC when no wall time reads back
as it. (A zoned start IN a repeated hour keeps a wall DTEND: RFC readers take the first pass, ical.js the second, so
its length differs by reader — a known limit.) A value written another way than the series (a UTC RDATE) keeps its
own form as RECURRENCE-ID/EXDATE; a series move converts such values to the zone like the rule's own instances (an
EXDATE/RECURRENCE-ID must keep naming its rule instance) unless the zone could not name the value to begin with.
**Lengths** (`Length`, RFC 5545 §3.8.5.3): a DTEND series gives every instance the same exact span (a floating
DTSTART/DTEND pair by its wall times: the author's 02:30–03:30 is an hour even on a day DST makes it none), so a
floating hour is an hour on DST days too; a DURATION series gives each instance its DURATION nominally
(`endAfter`: days as calendar days, hours exact — not ical.js's wall-clock addition), and series edits and splits
keep a DURATION as written. A length a request sets for a series is the WALL time from its new start to its new end when
the series' clock and the request's clock agree on it (what the series repeats on the night both change; the
occurrence named says where it now ends), else the real time — when only one clock changes during that occurrence
the other shows every other occurrence's length; the real time too for a start that is not a wall time the named
occurrence has (one whose own time the clocks skip). An override follows a new series length when it ends where the
series' length ends it or has the same exact span (a DURATION of hours only is exact); any other keeps its DURATION, a
floating DTEND in a floating series moves by the same wall-clock delta as its start (a DST night lists it an hour off —
writing that span as a length carried the distortion onto an ordinary day) and in a zoned one takes its wall length
through `setEnd` (a TZID wall time on a DST night is another instant than the floating one), else it keeps the span
it is listed with. An exact DURATION this server
writes is in hours (`PT25H`), never days. A floating DTEND is written only when its wall time lasts the length where
it is read, else DURATION — DTEND is floating exactly when DTSTART is (RFC 5545), never UTC. UNTIL moves by the bound ical.js compares
(`untilShifted`: its fields read as UTC — a UTC UNTIL on a floating series and a floating one on a zoned series are
compared that way), written floating for a floating series and UTC otherwise. API all-day end dates are INCLUSIVE;
iCalendar DTEND is exclusive. Query
windows are widened a day each side (iCloud evaluates all-day events in its own zone) then filtered exactly.
`futureEvents` splits the series (UNTIL on the old, new UID for the new, COUNT adjusted; restore on failure) —
only at an occurrence the RRULE produces (an RDATE one is refused; a series of RDATEs only splits at any of them), and
ending a series never rewrites a rule that
already ends earlier (COUNT→UNTIL would EXTEND it). An unknown outcome on the split's first PUT says the new
series was NOT created; a restore of a series with attendees carries a SEQUENCE above the shortened one they were
sent (RFC 5546), and never claims "nothing was changed". `allEvents` time changes shift DTSTART,
EXDATE/RDATE/UNTIL, overrides AND plain BYDAY weekdays by wall clock — DATE values (and the rule's days) by the
calendar days DTSTART moves, whatever occurrence the call named (an RDATE at another time can cross midnight when
DTSTART does not); every-Nth-week rules turn WKST with the days, every-Nth-month/year ones on named days are
refused; then `checkShifted` compares the days of the old and new series' natural instances (not times of day, not
overrides) and refuses (nothing written) a move that would gain, drop or re-day one — over the first 400 instances
or ten years, whichever ends first, up to the day of the instance that stopped that walk (two days short of it
when a walk can stray; unbounded, a sparse rule like Feb 29 on a Monday walked for millennia). PUT with If-Match; 412 → "changed since
read". **Every write goes through `serializeForWrite`** (delete's EXDATE/truncation PUT too), which
re-parses the ICS and refuses it if any line break slipped into a value or the ATTENDEE/ORGANIZER/UID set differs
from what was built — a CR/LF in a `url` once injected an ATTENDEE past the confirm gate. Schemas refuse control
characters (C0, C1, U+2028/9) in single-line fields. `list_events`/`search_events` default to a compact
`view`. Additive mode refuses calendars shared with others (`CS:shared` / `CS:shared-owner` in the resourcetype,
unverified live). `find_free_time` `includeAllDay` blocks all-day events even when marked free (TRANSP).

**Contacts** — vCard 3.0 edited as RAW LINES (a generic serializer rewrote Apple's `itemN.` groups); untouched
lines round-trip byte-for-byte. `entryId` = hash of property+group+raw value, `~n` suffix for duplicates,
resolved against the card as it was BEFORE the request's first change. FN is rewritten only when the composed
name changes. Groups are separate cards (`X-ADDRESSBOOKSERVER-KIND:group`) excluded from results. The whole
book is read with one unfiltered REPORT and cached per process by getctag; a 507 on the collection's own
response means truncated — say so. Inline `PHOTO`s can push that answer past `MAX_RESPONSE_BYTES`
(`ResponseTooLargeError`): then the book is read as an ETag-only listing + `addressbook-multiget` batches of
100, halving a batch that is still too large; a card too large ON ITS OWN is counted (`tooLarge`) and warned
about, never a failed book, and `get` reads a card the book left out directly rather than calling it
NOT_FOUND. ORG's department reads as every unit after the organization, so setting it replaces them all (the
value as shown is left untouched). A `BDAY` with year `0000` is a birthday without a year, like `1604`.

**Mail** — IMAP login tries the address local part then the full address (Apple domains only; a custom domain
uses the full address) and remembers which worked (`mail-login.json`) so cold starts don't spend failed
sign-ins. Reads use `BODY.PEEK` and `get_message` has no markRead (use `update_flags`). Replies take
`inReplyTo`; a Reply-To the recipients don't include is warned about, never silently followed. iCloud has no MOVE: move = COPY, verify, then remove
exactly those UIDs (imapflow's fallback deletes originals even when the copy failed). Send drives nodemailer's
`SMTPConnection` step by step so "nothing was sent" and "may have been sent" are distinguishable, then APPENDs
to "Sent Messages" (iCloud SMTP doesn't). The CONNECT tunnel pauses the socket until nodemailer listens (the
greeting can arrive with the proxy's 200) and has its own deadline. WITHIN's `OLDER 0`/`YOUNGER 0` are
invalid — future dates are handled locally. imapflow's COPY/MOVE/STORE/EXPUNGE swallow a connection lost
mid-command into the same `false` as a server NO: every such write goes through `unswallowed` (tools.ts), and only
a tagged NO/BAD (or a `false` with no error on a live connection) may say "Nothing was moved/changed" — anything
else is UNCONFIRMED_WRITE. HTML→text drops hidden content (prompt-injection hygiene) and reads markup as a
browser does where that decides what is hidden: comments end at the first `-->`/`--!>` (`<!-->` is empty), `/>`
counts only on void/SVG/MathML elements, `<p>`/`<li>` close implicitly (at a start tag that closes them, or at the end tag
of an element they sit in). It must stay linear — links don't nest
and a link's text is compared with its target only when short (a nested-`<a>` bomb once took minutes).

**Maps** — ES256 JWT (`scope: server_api`) exchanged at `GET /v1/token` for a 30-min access token; a 401 on a
data call re-exchanges once (only if the cached token is still the refused one). Snapshot URLs are SIGNED,
never fetched; the query must be encoded exactly as a browser will send it (`!'()*` too) or the signature
won't match. A missing result list only means "empty" when the body has no other list.

**Weather** — JWT header needs `id: <team>.<serviceId>` and `sub` = Services ID. Days roll over in `timeZone`
(default: display zone) — a response warns when that zone is far from the location's solar time. Hourly
ranges > 192 h may 400 → retried once at 192 with a note. Attribution + alert `source`/`detailsUrl` are
mandatory and always included; alert text is never modified. A `weatherAlerts` set Apple didn't send is never
turned into an empty alerts list (whether Apple omits it when none is active is [UNVERIFIED]); only a list
Apple sent reads as "none", and not when its metadata says `temporarilyUnavailable`.

**iTunes** — no auth, ~20 calls/min: one sliding-window limiter (fails fast with RATE_LIMITED past a 30 s
wait) + 1 h response cache. No real paging upstream: tools fetch `offset+limit` (≤ 200) and slice; charts
always fetch the full top 100 once and slice. JSON arrives as `text/javascript`.

## Hosting (mcp-host)

`mint.yaml` (shipped in the package; mcp-host reads it from jsDelivr) proposes: owner `env` for the developer
key, `DISPLAY_TZ`, write mode, an optional `MCP_CONFIRM_SECRET` (the host already injects a stable per-child
`MCP_HOST_CONFIRM_SECRET`, which mcp-utils' `confirmKeyFromEnv` honours beside an absolute `MCP_DATA_DIR`); `auth.fields` (persist: user) for each person's Apple ID,
app-specific password and Music tokens — declaring auth gives each caller their own child and `$HOME`;
`state.dataDir` for the small caches; `egress.allow` = exactly the hosts in http.ts plus the two mail hosts.
Quote `"*.icloud.com"` in YAML (a bare `*` is an alias). Keep the allowlist and `ALLOWED_HOSTS` in step.

## Testing

`vitest.config.ts` enforces 100% coverage on `src/**` (excluding `src/index.ts`). `/* v8 ignore */` only for
provably unreachable code, with the reason. Tests never touch the network or `$HOME`: fetch throws unless a test
stubs it; DAV/Music/Mail tests run the REAL client code against in-memory fakes (fake CalDAV/CardDAV servers,
a fake Apple Music library, an in-memory IMAP server, loopback SMTP/proxy). Tests must not depend on the
machine's zone — set `DISPLAY_TZ` and fake timers. `tests/server-boot.test.ts` builds (if needed) and spawns
`dist/bundle.js` with an empty env and checks stdout is pure JSON-RPC.

Nothing here has been exercised against a live Apple account; `docs/APPLE-API.md` tags every upstream fact
([DOC]/[BUNDLE]/[3P]/[LIVE]/[UNVERIFIED]). When a live run contradicts it, fix the code AND that file.

## Publishing constraints

- Unscoped npm name `apple-icloud-mcp` (like the rest of the fleet), same-named bin, `mcpName`/`server.json` name
  `io.github.chrischall/apple-icloud-mcp`.
- `mint.yaml` and `THIRD_PARTY_NOTICES.md` must stay in package.json `files`. The `.mcpb` is the workflows
  allowlist (no `.mcpbignore`); `THIRD_PARTY_NOTICES.md` rides along via manifest.json
  `_meta["io.github.chrischall/mcp-publish"].mcpb_include` (ical.js is MPL-2.0).
- server.json limits, the version-bearing files and versioning (release-please owns every version):
  [`workflows/docs/fleet-conventions.md`](https://github.com/chrischall/workflows/blob/main/docs/fleet-conventions.md);
  `tests/packaging.test.ts` and `tests/version-sync.test.ts` check them here.

## Pull requests & release notes

Fleet policy — Conventional-Commit PR titles, labels, the auto-review / auto-merge ladder, PR timing, release
PRs — lives in `~/.claude/CLAUDE.md`. Shared technical conventions live in
[`chrischall/workflows`](https://github.com/chrischall/workflows): `docs/fleet-conventions.md`, plus `README.md`
for the CI pipeline contract. The `.github/` stubs are rendered from that repo's `fleet.json`; don't hand-edit them.

## Gotchas

- ESM + NodeNext: relative imports end in `.js`.
- `ical.js` is MPL-2.0 (bundled unmodified; `THIRD_PARTY_NOTICES.md` + the bundle footer carry the notice).
- mcp-utils `createApiClient` is NOT used: CalDAV needs raw XML bodies and WebDAV methods it can't send.
- AI-maintained: README warns so; `src/index.ts` prints the same notice to stderr on startup.
