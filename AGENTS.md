# AGENTS.md

NextDocs: block-based (BlockNote) wiki/docs platform. Three services: Next.js web (`web/`), Yjs WebSocket server (`realtime/`), Spring Boot API (`api/`) + PostgreSQL.

Ports: web `3000`, API `8080`, realtime `1234` are the _main_ worktree's ports, not
reserved ones. Every git worktree gets its own ports, Postgres databases and Yhub Redis
prefix; `./nd urls` prints the ones in use here, and `.nd/instance.env` carries them for
agents and e2e. Shared containers (Postgres 5433, Redis 6379, Mailpit 1025/8025) outlive
a dev session and are stopped only by `./nd stop --infra` (alias `./nd down --infra`).

## Layout decisions that are easy to misread

- pnpm workspaces are only `web` and `realtime`, orchestrated from the root by Turborepo 2. `api/` is a Maven module and **not** a pnpm workspace.
- Exactly one lockfile: the root `pnpm-lock.yaml`. `web/pnpm-lock.yaml` / `realtime/pnpm-lock.yaml` are rejected by `pnpm run check:lockfiles`, by `./nd`, and by CI. Add JS deps from the repo root, e.g. `pnpm --filter web add <pkg>`.
- `typescript` is aliased to `@typescript/typescript6` so ESLint and ts-jest can use the TS 6 JS compiler API; `@typescript/native` (`npm:typescript@7`) supplies the `tsc` binary. Do not point `typescript` back at 7: typescript-eslint refuses to start without the 6 API.
- `web/types/document.types.ts` imports block types from `../realtime/src/types/blocks.ts` through the alias `@/../../realtime/src/types/blocks`; `web/Dockerfile` copies `realtime/src/types` before building web. Block-type changes affect both services.
- `realtime/` is ESM (`"type": "module"`, `moduleResolution: NodeNext`): relative imports inside `src/` must use the `.js` extension even though the files are `.ts` (`import config from './config.js'`).
- **Parallel worktrees** — `./nd dev` allocates three ports per worktree and persists them in `<git-common-dir>/nextdocs/instances/<id>.json`. Each worktree then gets `nextdocs_<id>` / `nextdocs_<id>_yhub` databases, a `yhub_<id>` Redis prefix and its own api/web/realtime processes; the main worktree keeps `nextdocs`, `nextdocs_yhub`, prefix `yhub` and 3000/8080/1234. Ports are sticky (`--new-ports`, `--port-offset N`, `ND_WEB_PORT`/`ND_API_PORT`/`ND_REALTIME_PORT`), `.nd/instance.env` carries this worktree's URLs for agents and e2e, and `./nd status` / `./nd urls` reprint them. Ports in this file and in the READMEs are the main worktree's; ask `./nd urls` instead of assuming. `./nd db reset` is scoped to the current worktree; shared containers are stopped only by `./nd stop --infra`.

## Entrypoints

- **web** — App Router under `web/app` (`/` and `/doc/[id]`); shell is `components/AppShell.tsx`, editor is `components/editor` (BlockNote, loaded client-only). Redux Toolkit slices in `stores/`, API/IndexedDB access in `services/`, Yjs + offline glue in `lib/` and `hooks/`. Alias `@/*` → `web/*`.
- **realtime** — `src/main.ts` → `src/server.ts`, a Yhub 0.10 wrapper. Rooms are document ids. The browser's JWT arrives as `?token=` or `Authorization`; the service identity (`YHUB_SERVICE_TOKEN`) is accepted **only** from `Authorization`. Access is re-checked against `GET {API_BASE_URL}/api/v1/internal/realtime/access`. Yhub is deny-by-default, so `src/permissions.ts` names every endpoint a browser or the service may use (no wildcard). EDIT/OWNER write the Y.Doc; VIEW/COMMENT are read-only (COMMENT may send awareness for the comment-refresh ping and may call the `anchor` endpoint to create or remove a server-inserted comment mark). A 30 s sweep re-authorizes the rooms this replica serves, as the safety net for workspace/account changes. Yhub needs `node node_modules/@y/hub/bin/init-db.js` once — the only DDL path; `./nd` and the Docker image run it.
- **Sidebar preferences** — collapse, the three section flags, unfolded spaces and unfolded pages survive a reload via `web/lib/sidebar-preferences.util.ts`: device chrome in `nextdocs:sidebar:ui` (the `<head>` script resolves it into `data-nd-sidebar`, so a collapsed rail never paints open and the breadcrumbs never slide across the page), and expanded ids in `nextdocs:sidebar:tree:<userId|guest>` (account-scoped, capped, recency-ordered). `web/hooks/useSidebarPreferences.hook.ts` is the only writer (UI now, tree debounced + flushed on `pagehide`); `useRestoredSidebarExpansion.hook.ts` replays ids as branches load, one request per level the reader had open. Both sit on the typed `web/lib/preference-store.util.ts`, whose `serialize`/`applyExternal`/`hasPendingWrite` surface is what a future account sync would use — do not add `redux-persist` or a second storage key.
- **Viewer presence** — the toolbar's viewer group draws two independent sources and never the sharing roster. Live peers come from Yhub awareness: every client publishes a `user` field (id, name, relative avatar path, colour) that `EditorContent` alone writes, so presence costs no request and works for every access channel. Durable history comes from `document_views`, written by `POST /documents/{id}/view` on each visible open and read back by `GET /documents/{id}/viewers` — display name and avatar only, no email and no access level, because a visit is a fact rather than a permission and link-only readers must not enumerate the collaborator list. VIEW may write awareness (`-ru-`) since presence is ephemeral and never reaches the Y.Doc. Presence is advisory — the `user` field is whatever the peer's browser sent, so a stored history row wins the identity for a known id, and a claimed avatar is accepted only when it is the API's own `/api/v1/users/<that id>/avatar` path. Anonymous viewing is not tracked yet.
- **Document content** — Yhub owns the Y.Doc; Postgres stores metadata and comments only. First paint reads the room on demand through `GET /api/v1/documents/{id}/content` (and its public twin), and a create may seed an initial update. An absent room is empty content, not an error; a transient Yhub read answers `503` so the web client falls back to its IndexedDB copy instead of painting over live content. Purges enqueue `yhub_purge_outbox` in the delete transaction and `YhubPurgeJob` retries the hard delete, so content cannot be stranded. The worker's compaction calls `POST /api/v1/internal/realtime/content-updated`, which moves `updated_at` (the sidebar sort key) and carries the extracted plain text for search.
- **api** — package `com.nextdocs.api` with parallel feature packages (`document/`, `attachment/`, `comment/`, `workspace/`, `space/`, `search/`), each controller / service / repository / dto / entity. Three packages carry the identity boundary and are not features: `user/` owns the `User` row and the signed-in account's profile (`/api/v1/users/me`, `PUT|DELETE /users/me/avatar`, anonymous `GET /users/{id}/avatar`), `auth/` owns credentials and sessions (register, login, refresh, logout), and `security/` owns the JWT filter, principal, CORS and rate limiter that run for every request. `auth` and `security` depend on `user`, never the reverse. All routes are `/api/v1/...` with the uniform response envelope `{success, data, error, message, timestamp}` (`common/response/ApiResponse`), nulls omitted from JSON. Attachments are stored on the local filesystem (`app.attachments.storage-path`) and downloaded via short-lived HMAC-signed URLs, because browser media tags cannot send Authorization headers.
- **Search** — Postgres native full-text search over `document_search`, a derived projection (never a second content source). Realtime extracts plain text from the `blocknote` Y.Doc on compaction (`realtime/src/search-text.ts`, capped at 256 KiB) and posts it on the same `content-updated` call; the API upserts through `SearchIndexService`. A title gets a row after the metadata commit, so a new page is findable before its first edit. The API never parses Yjs. Access is resolved inside the query with `resolve_identity_access`, so grants, revokes, moves, archives, and trash need no reindex. `DocumentSearchReconcileJob` re-reads projections that were never verified, that a text-less content notification outran, or whose last verification is older than `SEARCH_MAX_VERIFICATION_AGE` (24 h); age is the only repair path for a notification lost while the API was down. It asks realtime (`POST /api/search-reindex/v1/nextdocs`, service-only) to re-extract. `TRUNCATE document_search` plus a restart rebuilds the index; changing `app.search.language` requires that rebuild.
- **Comments** — threads, replies, resolutions, and reactions are owned by the API/Postgres, not the Y.Doc. The editor's BlockNote comment marks store only the thread id as the anchor. Because COMMENT users cannot write the Y.Doc, `web/lib/comment-thread.store.ts` converts the editor selection to Yjs relative positions and calls the realtime `anchor` endpoint; the server asks the API whether the caller may comment on that document and then inserts the mark with Yhub `agentTask`. Anchor removal is allowed only after the API reports the thread gone, so a commenter cannot strip a live mark. Cross-tab updates are an awareness `nd-comments-ping` followed by a refetch.
- **Mentions** — `mention` is a BlockNote inline content type whose `userId` is the only identity and whose `label` is a display snapshot. The Y.Doc remains the document source: realtime extracts text and mentions in one walk and sends both on `content-updated`; the API parses comment bodies. `comment_mentions` / `document_mentions` are derived indexes, not content, and their nullable `notified_at` is the pending-notification seam. Candidate search and both write paths filter through `resolve_identity_access`, so a forged mention cannot create a row for someone who cannot open the page; delivery must re-check because a grant can be revoked after the row exists. A reindex inserts repaired rows with `notified_at` already set so a repair crawl never re-notifies, and a document whose share link allows EDIT is anonymous-writable, so its body mentions are indexed with `notified_at` already set too — including a retained row that was still pending — because the compaction callback carries no actor and an unattributable body must not reach the pending queue. `MentionNotificationJob` drains the pending queue every few seconds and sends one immediate email per mention through the existing SMTP relay; `mention_notifications` records the claim, attempts, backoff and terminal outcome (`SENT`, `NO_ACCESS`, `UNSUBSCRIBABLE`, `DISABLED`, `FAILED`); a terminal outcome also stamps the source row's `notified_at` in the same transaction, so the pending index holds only work that can still send. Delivery re-checks workspace membership and document access so a revoked grant produces no email, and a deployment without a relay drains as `DISABLED` instead of leaving the queue stuck. A VIEW-only recipient gets the page link and no comment excerpt, because their page has no comments rail to open the thread in. Comment mentions always have an authenticated author and stay pending even on an EDIT-link page; a comment from a share-link guest has no actor and never creates a row. `document_mention_versions` is the per-document high-water mark of the read the index reflects: it is claimed in the same transaction and with the same `producedAt` the search projection is ordered by, so a retried older payload cannot restore a removed mention. The candidate picker keeps paging until it fills the answer or the matches run out, because inaccessible members can precede eligible ones, and it requires an identity grant (not just COMMENT access) so a caller admitted only by a share link cannot enumerate the roster.

## Commands

All from the repo root. On Windows use `nd.cmd` (and `mvnw.cmd` for the API); `--json` is
the portable machine-readable interface, while `.nd/instance.env` is POSIX shell syntax.

```bash
./nd dev              # api + web + realtime; starts Postgres/Mailpit (needs Docker)
./nd dev web          # one service; web alone needs neither Docker nor Postgres
./nd up               # full stack detached; exits 0 once api, web and realtime answer
./nd stop             # stop this worktree's stack (foreground or detached); alias: down
./nd logs [service]   # recent detached logs (-n N, default 100)
./nd test [service]   # api | web | realtime
./nd lint web --fix   # eslint --fix for web/realtime (spotless:check for api)
./nd format --fix     # prettier for web/realtime + spotless:apply for api
./nd db               # psql into the container (postgres is published on host port 5433)
./nd db status       # containers, databases, Flyway, Redis, services, attachments
./nd db reset --yes  # this worktree's databases, Yhub rooms, Redis prefix, attachments
./nd status          # every worktree instance and shared container health
./nd urls [--env]    # this worktree's URLs (--env prints sourceable exports)
./nd down [--infra]  # alias of stop; --infra also stops the shared containers
./nd db prune        # drop databases of worktrees that no longer exist
./nd seed regular    # seed an empty local database; small|regular|large, --verify
# seeded logins: <key>@nextdocs.test / NextDocs!2026; alice is the workspace owner
pnpm run test:scripts # node:test for the nd/seed scripts (no database needed)
pnpm run verify:instances # two-worktree concurrency/isolation check (Docker; several minutes)
pnpm run verify        # git-hook checks (format/lint/test) against the branch diff
pnpm run verify:all    # force every service, like a push to main (needs local Postgres)
pnpm run e2e           # Playwright browser suite; needs the full stack on the E2E
                       # database (e2e/README.md documents the exact env)
pnpm run check:runtime-versions  # .nvmrc / .java-version / Dockerfile drift guard
```

`./nd --help` (also `-h` / `help`) prints usage and exits 0; an unknown command prints the
same usage and exits 1.

`./nd up` is the non-interactive lifecycle: it starts the full stack detached, writes
`.nd/logs/{api,web,realtime}.log`, waits for all three services to answer, and exits 0
only when the worktree is usable. `./nd dev --detach` is an alias. It is idempotent
while healthy; a failed start stops only the services that run started.

Lifecycle and inspection commands accept `--json` (`up`, `status`, `urls`, `logs`,
`stop`). In JSON mode stdout contains exactly one document and all progress/banners go
to stderr; a failed command writes no JSON and exits nonzero (130/143 on interrupt).
`up --json` returns instance, urls, ports, database, pids, logs, envFile and healthy.
`ND_READY_TIMEOUT_MS` overrides the 180 s readiness budget; a failure names the log
file of each pending service and never silently restarts a running stack.

Single test / focused run (args after `--` are forwarded to Jest):

```bash
pnpm exec turbo run test --filter=web -- tests/unit/lib/yjs.util.test.ts
pnpm exec turbo run test --filter=realtime -- tests/unit/config.test.ts
cd api && ./mvnw test -Dtest=ApiExceptionTest        # single Java test class
```

- Use Node 26.13.1 (`nvm use`); `engines` require `>=26.13.1`. A host default of Node 20 still runs tests but is below the required version.
- `realtime` tests are ESM ts-jest and its `test` script sets `NODE_OPTIONS=--experimental-vm-modules`; run them via `pnpm`/`turbo`, never bare `jest`.
- No `.env` is needed for local dev: web/realtime fall back to localhost URLs, the API defaults to postgres on `localhost:5433`. The root `.env.example` is for containerized/API runs only. `./nd dev` generates an ephemeral `JWT_SECRET` per session, so sessions do not survive a restart unless you export it.

## CI and verification gotchas

- CI is one `CI` workflow that calls the reusable per-service workflows. Pull requests stay path-filtered (`web/**`, `realtime/**`, `api/**`, plus shared JS/realtime types and root config), but every push to `main`, merge-queue batch, manual run, and nightly schedule runs the full suite. The browser suite (`ci-e2e`) runs on every non-PR event and on PRs that touch `web/**`, `realtime/**`, `api/**`, `e2e/**` or shared root config: it needs Postgres, Redis, Mailpit, the API, the realtime server and the web dev server at once, so it is path-filtered rather than unconditional on PRs. The only status branch protection should require is `CI / Required checks`; path-filtered workflows do not report a status when they are skipped.
- Each service pipeline runs code checks and Docker image checks in separate parallel jobs. Web smoke-tests the image over HTTP; API starts the image against Postgres with Flyway and `ddl-auto=validate`; realtime runs the image-level integration tests. Dockerfiles must match `.nvmrc` / `.java-version`; `pnpm run check:runtime-versions` (part of CI) fails on drift.
- Java formatting is **not** checked by `mvn test`: `spotless:check` is bound to `verify`, which CI runs in the API checks job. Run `./nd lint api` (or `./nd format api --fix`, Spotless + palantirJavaFormat) before pushing; do not hand-format Java.
- Flyway migrations in `api/src/main/resources/db/migration` are never applied by the H2 tests (test properties disable Flyway; the local suite uses Hibernate `create-drop`). The PostgreSQL-backed migration suites in CI do apply Flyway, and the API Docker job boots the real image with `ddl-auto=validate`, so a migration/entity mismatch fails CI. Exercise new SQL against the `./nd` Postgres container too. Hibernate must not manage the schema — every schema change needs a migration file.
- API tests run on H2 locally, while CI starts a Postgres service with `SPRING_DATASOURCE_*` overrides for the same suite — avoid H2-only SQL in repositories.
- Web Jest runs through `next/jest`; if it logs `jest-haste-map: Haste module naming collision: web`, a standalone build left `web/.next/standalone` behind. Tests still pass.
- Coverage goes to Codecov, never to a local gate: each workflow uploads under its own flag (`web`, `realtime`, `api`) and a failed upload does not fail CI. Jest reports paths relative to the workspace, so `scripts/coverage-paths.js` rebases them to the repo root before upload; JaCoCo keys files by package, which `fixes` in `codecov.yml` maps onto `api/src/main/java`. The JaCoCo report is bound to `verify`, so `./nd test api` spends no time on it.

## Conventions

- Git hooks live in `.husky/*` (thin sh wrappers around `scripts/hooks.js`) and are installed by `pnpm install` through the root `prepare` script: `pre-commit` runs lint-staged (Prettier + ESLint `--fix` per workspace, Spotless per staged Java file), `commit-msg` validates the subject. `pnpm run verify` runs the format/lint/test checks manually against the branch diff (tests otherwise run in CI); bypass a hook with `SKIP_HOOKS=1`, `SKIP_HOOKS=<hook>`, `HUSKY=0`, or `--no-verify`.
- lint-staged leaves its `lint-staged automatic backup` stash behind when it cannot restore the tree (the hook prints recovery commands).
- Commit subjects use an area prefix: `editor:`, `sidebar:`, `layout:`, `api:`, `readme:`, `build(deps):` (enforced by the `commit-msg` hook; max 100 characters, blank line before the body).
- Icons are hand-written SVG components in `web/icons` (`IconBase` + barrel export); there is no icon library dependency — add a component rather than a package.

### Commits

Every line of a commit message is ≤ 72 characters; the subject follows `<area>: <description>.` and stays under 72 chars too. **Never say anything the diff already shows.** No "added tests", "tests pass", or other narration of the change — write for a reviewer skimming `git log`, not for the diff. A line that is obvious from the diff has no place in the message; say _why_ instead: the problem being fixed, the constraint, the trade-off (for example `sidebar: Silence background root syncs and cut tree re-renders.` with a body explaining `fetchRootNodesThunk pulsed isRootLoading on every meta sync`). If the subject alone tells the whole story, omit the body.

Keep commits coherent for reviewers: one logical change per commit, and every commit that needs tests carries its tests in the same commit. Splitting behavior and its tests across commits is a review smell. Title & body structure of the commit should be: area-prefixed sentence-style subject ending with a period, blank line, then a short body that explains why — not what the diff shows.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
