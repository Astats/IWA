# Server design (Phase 5)

> **Status: approved — 2026-12-14** (draft 2026-10-23). This is the Phase 5 gate document
> (BUILD_PLAN §7, Phase 5). The owner accepted all decisions D1–D12 in section 1 as recommended.
> The BUILD_PLAN and TEST_PLAN edits in section 12 are applied; the SECURITY.md part follows in
> Step 5.1. The open questions in section 13 remain open.

The server adds **optional, multi-device sync** to the local-first app. It is a self-hosted (or
the user's own cloud) Fastify API with PostgreSQL and OIDC sign-in, behind Caddy. The app stays
fully usable without it: "local only" remains the default, and nothing in Phases 1–4 changes for
users who never turn sync on.

---

## 1. Decisions to approve

Most of this document follows AD15/AD16 and Steps 5.1–5.6 as written. These are the points where
the design picks between options or departs from the plan's wording.

| #   | Decision                                                                                                                                                                                                                                                                                     | Recommendation | Why                                                                                                                                                                                                                                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **The API is sync-only.** No REST CRUD for transactions or categories; the UI keeps reading and writing its local SQLite through the existing repositories (AD7), and the server is a sync hub.                                                                                              | Yes            | Smallest attack surface (a handful of endpoints instead of a CRUD API per table), no second implementation of filtering, totals and CSV rules on Postgres, and offline behaviour stays identical. A CRUD API can be added later on the same tables.                                                                                                   |
| D2  | **Android signs in through the server, not straight against the IdP.** The server runs the OIDC flow for both clients and gives the Android app its own opaque session token (redeemed with PKCE). The plan's wording has the app hold IdP tokens and the server validate them through JWKS. | Yes            | Works with any OIDC provider (Google and Entra issue access tokens that are not meant for our API), gives one session model for web and Android, and logout revokes a token at once (a JWT stays valid until it expires). The server still validates the IdP's ID token (`iss`, `aud`, `exp`, `nonce`, signature via JWKS), so SEC-S02 still applies. |
| D3  | **Sessions are bound to the unlocked app ("lock binding").** When sync is turned on, the device creates a random secret and keeps it inside the encrypted ledger. Web requests must carry it in a header next to the session cookie; the Android token itself is kept in the ledger.         | Yes            | Without it, turning sync on would weaken the passphrase on the web: someone at a locked browser could use the still-valid session cookie to pull every transaction from the server. With it, a session only works while the app is unlocked, just like local data.                                                                                    |
| D4  | **Web sign-in uses a popup**, like OneDrive and Dropbox already do. The plan's BFF pattern stays (the server runs code + PKCE and sets an `HttpOnly` cookie).                                                                                                                                | Yes            | A full-page redirect reloads the page, which drops the in-memory database, so the user would have to unlock again after every sign-in.                                                                                                                                                                                                                |
| D5  | **Settings are not synced** in v1; each device keeps its own (theme, language, auto-lock, backup schedule, base currency).                                                                                                                                                                   | Yes            | Most settings are device-specific, and the rest are cheap to set twice. Syncing one key (base currency) is not worth a third sync table.                                                                                                                                                                                                              |
| D6  | **Session lifetimes:** web sessions use the plan's idle 30 min / absolute 12 h. Android sessions default to idle 14 days / absolute 90 days. Both are configurable.                                                                                                                          | Yes            | The Android token only exists inside the passphrase-encrypted ledger (D3), so a long lifetime does not let anyone in without the passphrase. A 12-hour limit would mean opening the browser to sign in twice a day.                                                                                                                                   |
| D7  | **Postgres row-level security as well as `user_id` scoping.** The app connects as a role that is not the table owner and sets the user per transaction. Migrations run as the owner in a separate one-shot container.                                                                        | Yes            | Defence in depth for the main multi-tenant risk (IDOR). The plan lists it as optional.                                                                                                                                                                                                                                                                |
| D8  | **Header `Cross-Origin-Opener-Policy: same-origin-allow-popups`** instead of the plan's `same-origin`.                                                                                                                                                                                       | Yes            | `same-origin` cuts the link between the app and its sign-in popups: Google Identity Services stops working, and the Dropbox and server sign-ins can no longer tell when their popup was closed. Google documents `same-origin-allow-popups` for this case. Verify with the e2e suite against the Caddy stack in 5.5.                                  |
| D9  | **Client clocks are clamped.** An `updated_at` more than 5 minutes ahead of server time is stored as the server's receive time.                                                                                                                                                              | Yes            | Last-write-wins on client timestamps (AD16) lets a device with a fast clock win every conflict for as long as the skew lasts. Clamping caps that. Logical clocks were the alternative; they are more machinery than this app needs.                                                                                                                   |
| D10 | **Default IdP in docker-compose: Keycloak** (an optional profile). Authentik would work the same through configuration.                                                                                                                                                                      | Keycloak       | Long-established, standard OIDC behaviour, an official container image, and it can use a separate database on the same Postgres container. Either is fine; this only affects the bundled default and the self-hosting doc.                                                                                                                            |
| D11 | **Optional account allow-list** (`ACCOUNT_ALLOWLIST`: verified e-mail addresses). Empty means every user the IdP signs in gets an account.                                                                                                                                                   | Yes            | With a public IdP (Google, Entra), every account holder in the world could otherwise create an account on a self-hosted server.                                                                                                                                                                                                                       |
| D12 | **Account deletion** (`DELETE /api/v1/account`) is included.                                                                                                                                                                                                                                 | Yes            | Users need a way to remove their data from the server without asking the operator. It is a single endpoint.                                                                                                                                                                                                                                           |

---

## 2. Scope

**In scope (Phase 5):** account sign-in through OIDC, push/pull sync of `categories` and
`transactions` (tombstones included) between any number of the user's devices, self-hosted
packaging (5.5) and an optional cloud deployment (5.6).

**Not in scope:**

- End-to-end encryption. The server is trusted (AD16) and stores the ledger in plain form in
  Postgres. The app says so before sync is turned on (section 8.3). Revisit if a multi-tenant
  SaaS is ever planned.
- Sharing data between users, households or roles. Each account sees only its own data.
- Server-side reports, a web UI that works without the local database, push notifications.
- Settings sync (D5) and syncing the cloud-backup provider state.
- An admin UI. Users are managed in the IdP; the server has no admin role.

---

## 3. Deployment topology

```mermaid
flowchart LR
  subgraph Internet
    B[Browser PWA]
    A[Android app]
  end
  subgraph Host["docker compose (one host)"]
    C["caddy<br/>:80 / :443<br/>TLS, headers, CSP"]
    subgraph edge [network: edge]
      APP["app (Fastify)<br/>:3000, not published<br/>web build + /api"]
      K["keycloak (optional profile)<br/>:8080, not published"]
    end
    subgraph db [network: db, internal]
      PG[("postgres<br/>volume pgdata<br/>not published")]
    end
    M["migrate<br/>(one-shot, owner role)"]
  end
  B -- "HTTPS budget.example.com" --> C
  A -- "HTTPS budget.example.com" --> C
  B -. "HTTPS auth.example.com (sign-in page)" .-> C
  C --> APP
  C --> K
  APP -- "OIDC back channel<br/>(discovery, JWKS, token)" --> K
  APP --> PG
  K --> PG
  M --> PG
```

- **Two origins.** The app and API share one origin (`https://budget.example.com`); the IdP gets
  its own (`https://auth.example.com`). Keeping them apart stops the IdP's cookies and any XSS on
  one origin from affecting the other. External IdPs (Google, Entra, any OIDC provider) work the
  same way; the `keycloak` service is then left out.
- **caddy** is the only container with published ports. It obtains certificates automatically,
  redirects HTTP to HTTPS, sets the security headers and the CSP header (section 9), and proxies
  to `app` and `keycloak`. It does not route `/healthz` or `/readyz` (they are for the Docker
  health check and the orchestrator only).
- **app** is one image: the Fastify API plus the production web build served as static files
  (`@fastify/static`, a new dependency; section 12). Node 24 on a minimal base image, non-root,
  read-only root filesystem, `HEALTHCHECK` on `/healthz`.
- **postgres** sits on an internal network with no published port, data on a named volume. Two
  roles: `budget_owner` (owns the schema, used only by `migrate`) and `budget_app` (data access
  only, no `BYPASSRLS`). Keycloak uses its own database and role on the same instance.
- **migrate** is the app image with a different command. It runs the migrations as
  `budget_owner` and exits; `app` starts only after it completes
  (`depends_on: condition: service_completed_successfully`). The running app never holds owner
  credentials.
- **Secrets** (Postgres passwords, OIDC client secret) come from Docker secrets (`*_FILE`
  variables) or an uncommitted `.env`, with `.env.example` in the repository.
- **One app instance** is assumed for self-hosting: rate-limit counters live in memory. A cloud
  deployment with several instances (5.6) needs edge rate limiting or a shared store; the sync
  locking itself already works across instances (Postgres advisory locks, section 7.5).
- **Android needs a publicly trusted certificate.** Android apps do not trust user-installed CAs
  by default, so a LAN-only server with a private CA is not supported in v1. Caddy's automatic
  HTTPS (Let's Encrypt / ZeroSSL) covers any server reachable by a public DNS name.

### 3.1 Configuration

Read from environment variables and validated with Zod at startup; the process exits on any
invalid value (Step 5.1).

| Variable                                                   | Default                | Meaning                                                                               |
| ---------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`                                            | (required)             | `https://budget.example.com`. Used for redirect URIs and the `Origin` check.          |
| `DATABASE_URL` or `PG*` + `PGPASSWORD_FILE`                | (required)             | `budget_app` connection.                                                              |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET_FILE` | (required)             | Confidential client at the IdP; redirect URI `${PUBLIC_ORIGIN}/api/v1/auth/callback`. |
| `OIDC_SCOPES`                                              | `openid profile email` |                                                                                       |
| `OIDC_ID_TOKEN_ALGS`                                       | `RS256,ES256,EdDSA`    | Allow-list; `none` and HMAC algorithms are always rejected.                           |
| `ACCOUNT_ALLOWLIST`                                        | empty                  | D11. Comma-separated e-mail addresses, matched only when `email_verified` is true.    |
| `SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_HOURS`           | `30`, `12`             | Web sessions (D6).                                                                    |
| `DEVICE_SESSION_IDLE_DAYS`, `DEVICE_SESSION_ABSOLUTE_DAYS` | `14`, `90`             | Android sessions (D6).                                                                |
| `CORS_ORIGINS`                                             | empty                  | No cross-origin access by default (section 5.1).                                      |
| `TRUST_PROXY`                                              | the `caddy` address    | So `req.ip` is the client's address (rate limits, audit log), not Caddy's.            |
| `MAX_ROWS_PER_USER`                                        | `1000000`              | Quota across both tables, tombstones included.                                        |
| `AUDIT_RETENTION_DAYS`                                     | `90`                   |                                                                                       |
| `LOG_LEVEL`                                                | `info`                 |                                                                                       |

---

## 4. Data model (PostgreSQL)

Drizzle `pg` schema in `packages/db/src/pg/`, migrations in `packages/db/migrations/pg/` (Step
5.2). Every timestamp is `timestamptz(3)`, so the client's ISO strings (millisecond precision,
UTC) round-trip exactly; the serializer always writes `Date#toISOString()` format.

### 4.1 Synced tables (mirror BUILD_PLAN §4.1)

`categories` and `transactions` have the same columns as on SQLite, plus:

| Column           | Type                                 | Notes                                                                                                                   |
| ---------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `user_id`        | `uuid` not null → `users.id` cascade | Never read from a request body; always from the session.                                                                |
| `server_version` | `bigint` not null                    | `nextval('change_seq')`, one sequence for both tables, set on every server-side write. Increasing per user (with gaps). |

- **Primary key `(user_id, id)`**, not `id` alone. Ids come from clients, so a global key would
  let one user find out whether another user's id exists (a push would collide). With the
  composite key another user's ids simply do not exist.
- `transactions (user_id, category_id)` → `categories (user_id, id)`: a transaction can only
  point at a category of the same user.
- Same checks as SQLite (`kind`, amount range) plus the unique index
  `(user_id, kind, lower(name)) WHERE deleted_at IS NULL` on categories.
- `amount_minor` is `bigint`; `date` is `date`; `note` is `text` with a 500-character check.
- Indexes: `(user_id, server_version)` on both tables (pull); the per-user unique name index.
- A schema-parity test checks that the SQLite and Postgres tables have the same columns apart from
  `user_id` and `server_version` (TEST_PLAN, Step 5.2).

### 4.2 Server-only tables

| Table           | Columns (main)                                                                                                                                                                  | Notes                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `users`         | `id uuid`, `oidc_issuer`, `oidc_subject` (unique together), `email`, `display_name`, `created_at`, `last_login_at`                                                              | Identity is `(iss, sub)`. E-mail and name are for display only: e-mail addresses change and get reused. |
| `sessions`      | `token_hash bytea` PK, `user_id`, `kind` (`web` \| `android`), `device_hash bytea`, `csrf_secret` (web), `created_at`, `last_seen_at`, `idle_expires_at`, `absolute_expires_at` | Only the SHA-256 of the 256-bit token is stored. `last_seen_at` is written at most once a minute.       |
| `auth_requests` | `id_hash` PK, `client` (`web` \| `android`), `state`, `nonce`, `pkce_verifier`, `device_hash`, `app_state`, `app_code_challenge`, `expires_at` (10 min)                         | Pending sign-ins. Deleted on use.                                                                       |
| `auth_codes`    | `code_hash` PK, `user_id`, `app_code_challenge`, `device_hash`, `expires_at` (60 s)                                                                                             | One-time codes for the Android app (section 6.3). Deleted on use.                                       |
| `sync_pushes`   | `(user_id, push_id)` PK, `received_at`, `result jsonb`                                                                                                                          | Idempotency record (section 7.5), kept 7 days.                                                          |
| `audit_log`     | `id bigserial`, `at`, `event`, `outcome`, `user_id` (nullable), `ip`, `request_id`, `detail jsonb`                                                                              | No financial data, tokens or e-mail addresses in `detail`. Kept `AUDIT_RETENTION_DAYS`.                 |

An hourly job in the app deletes expired sessions, auth requests, auth codes, push records and old
audit rows.

### 4.3 Tenant isolation

Two independent layers (D7):

1. **Repository wrapper.** Every data access goes through `withUser(userId, fn)`, which opens a
   transaction and hands `fn` a query helper that adds `user_id = $userId` to every statement.
   There is no exported way to query the synced tables without a user.
2. **Row-level security.** `withUser` also runs `SET LOCAL app.user_id = $userId`. Both synced
   tables (and `sessions`, `sync_pushes`) have `ENABLE` + `FORCE ROW LEVEL SECURITY` with the
   policy `user_id = current_setting('app.user_id')::uuid` for every command. `budget_app` is not
   the owner and has no `BYPASSRLS`, so a query that forgot the filter returns nothing instead of
   another user's rows. Sign-in code that must look up users and sessions before a user is known
   uses narrow `SECURITY DEFINER` functions, not a privileged connection.

The test suite proves both: the authorisation matrix (SEC-S01) through the API, and a test that a
raw query without `SET LOCAL` sees no rows.

---

## 5. API

### 5.1 Conventions

- Base path `/api/v1`. JSON only: requests with another `Content-Type` get **415**; bodies over
  1 MB get **413** (64 KB for everything except push).
- Request and response bodies are Zod schemas built from the `@budget/core` schemas
  (`fastify-type-provider-zod`). Unknown keys are stripped, so `user_id` or `server_version` in a
  body has no effect (mass assignment, TEST_PLAN §4.8).
- Errors are RFC 9457 `application/problem+json` with a generic, translatable `code` extension
  (`type: "urn:budget:problem:<code>"`, `title`, `status`, `code`, `requestId`). No stack traces,
  SQL errors or internal messages (SEC-S07).
- **CORS: off.** The web app is same-origin, and the Android app calls the API through Capacitor's
  native HTTP (as it already does for OAuth token redemption), which is not subject to CORS.
  `CORS_ORIGINS` exists for unusual deployments and never allows credentials for unlisted origins
  (SEC-S11).
- **Authentication** on every endpoint except `/healthz`, `/readyz`, `/api/v1/info` and the sign-in
  endpoints:
  - web: cookie `__Host-budget-session` **and** header `X-Budget-Device` (D3) **and**, for
    state-changing methods, header `X-CSRF-Token` (`@fastify/csrf-protection`, secret bound to the
    session);
  - Android: `Authorization: Bearer <session token>`.

  A request with neither, or with an expired, revoked or mismatched credential, gets **401**.

- **Rate limits** (`@fastify/rate-limit`, 429 with `Retry-After`, SEC-S06): sign-in endpoints 10
  per minute per IP; sync endpoints 60 per minute per user; everything else 120 per minute per IP.
- **OpenAPI.** The spec is generated from the route schemas (`@fastify/swagger`, dev-only, a new
  dependency) into `apps/server/openapi.json` at build time, for the ZAP API scan (SEC-S12). The
  server does not serve a docs UI.

### 5.2 Endpoints

| Method and path             | Auth                           | Purpose                                                                                                                                                                            |
| --------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`              | none (not routed by Caddy)     | Process is alive. 200 `{status:"ok"}`.                                                                                                                                             |
| `GET /readyz`               | none (not routed by Caddy)     | Postgres is reachable and migrations are at the expected version; else 503.                                                                                                        |
| `GET /api/v1/info`          | none                           | `{ api: 1, schemaVersions: {min, max}, serverVersion }`. The web app uses it to find out whether its origin has a sync server; Android calls it when the user enters a server URL. |
| `GET /api/v1/auth/login`    | none                           | Starts sign-in (section 6). Query: `client=web&device=<hash>` or `client=android&device=<hash>&state=…&code_challenge=…&code_challenge_method=S256`. 302 to the IdP.               |
| `GET /api/v1/auth/callback` | auth-request cookie            | The IdP's redirect target. Validates and creates the session; 303 to the web callback page or to the Android custom-scheme URI.                                                    |
| `POST /api/v1/auth/token`   | none (code + PKCE verifier)    | Android only: redeems the one-time code for a session token.                                                                                                                       |
| `GET /api/v1/session`       | session                        | `{ userId, displayName, email, kind, expiresAt, csrfToken? }`. `userId` lets the client refuse to sync a ledger with another account (section 7.7).                                |
| `POST /api/v1/auth/logout`  | session                        | Deletes the session row; the web response clears the cookie. 204.                                                                                                                  |
| `GET /api/v1/sync/status`   | session                        | `{ head, rows: {categories, transactions} }` (counts include tombstones). Used by the join flow.                                                                                   |
| `POST /api/v1/sync/push`    | session                        | Uploads changed rows (section 7.4).                                                                                                                                                |
| `GET /api/v1/sync/pull`     | session                        | Downloads rows changed after a cursor (section 7.6).                                                                                                                               |
| `DELETE /api/v1/account`    | session + `{confirm:"DELETE"}` | D12. Deletes the user, all synced rows, sessions and push records in one transaction. Audit entries stay, without data. 204.                                                       |

There are no endpoints that take a transaction or category id in the path, so IDOR can only
happen through push and pull bodies; the authorisation matrix covers those (SEC-S01).

---

## 6. Authentication and sessions

### 6.1 OIDC client (server side)

- `openid-client`, with the IdP found through discovery at `OIDC_ISSUER`. The server is a
  **confidential client** (client secret) and still uses **PKCE (S256)**, plus `state` and
  `nonce`, as RFC 9700 recommends.
- The ID token is validated by `openid-client` (signature via the IdP's JWKS, algorithm from
  `OIDC_ID_TOKEN_ALGS`, `iss` equal to the configured issuer, `aud` containing the client id,
  `exp`/`iat` with 60 s leeway, `nonce`). A failure ends in a generic `sign-in-failed` and an audit
  entry with the reason.
- The user is found or created by `(iss, sub)`. With `ACCOUNT_ALLOWLIST` set, a new account is
  created only for a listed address with `email_verified: true`; others get `account-not-allowed`.
- IdP access and refresh tokens are not kept: the server only needs the identity at sign-in.
- Signing out ends the app session only. The IdP session (single sign-on) stays, which is
  documented; RP-initiated logout at the IdP is not in v1.

### 6.2 Web: popup sign-in with a server session (BFF)

```mermaid
sequenceDiagram
  autonumber
  participant W as Web app (unlocked)
  participant P as Popup
  participant S as Server
  participant I as IdP
  W->>W: device secret d from the ledger, h = SHA-256(d)
  W->>P: window.open("/api/v1/auth/login?client=web&device=h") on click
  P->>S: GET /api/v1/auth/login
  S->>S: store auth request (state, nonce, PKCE verifier, h)
  S-->>P: 302 to IdP + Set-Cookie __Host-budget-auth (Lax, 10 min)
  P->>I: authorization request (code, S256, state, nonce)
  I-->>P: sign-in page, then 302 /api/v1/auth/callback?code&state
  P->>S: GET /api/v1/auth/callback (auth cookie sent: Lax)
  S->>I: token request (code, verifier, client secret)
  I-->>S: ID token
  S->>S: validate, find/create user, new session (bound to h)
  S-->>P: 303 /auth/callback/server + Set-Cookie __Host-budget-session (Strict)
  P->>W: BroadcastChannel {ok}; popup closes
  W->>S: GET /api/v1/session (cookie + X-Budget-Device: d)
  S-->>W: user, csrfToken
```

- The popup is opened synchronously in the click handler (popup blockers), the same way the
  Dropbox flow does it. It is opened with `window.open`, not a form post: `form-action 'self'`
  would block a form's redirect to the IdP.
- **Cookies.** `__Host-budget-auth` holds only a random id for the pending auth request; it is
  `HttpOnly; Secure; Path=/; SameSite=Lax`, because the IdP's redirect back to the callback is a
  cross-site navigation and a `Strict` cookie would not be sent with it. It is deleted at the
  callback. `__Host-budget-session` is `HttpOnly; Secure; Path=/; SameSite=Strict` and is only
  needed by the app's own `fetch` calls, which are same-site.
- **Session fixation.** A session id is always newly generated at the callback; the server never
  accepts or upgrades an id it did not just create.
- **Login CSRF.** The callback only proceeds when `state` matches the auth request named by the
  auth cookie, so an attacker cannot complete a sign-in into their own account in the user's
  browser.
- `/auth/callback/server` is a tiny static page (a Vite entry like the existing
  `/auth/callback/dropbox`) that posts the outcome on a same-origin `BroadcastChannel` and closes.
  Errors arrive as `?error=<code>` and are shown generically. The service worker's navigation
  fallback skips `/auth/` already and must also skip `/api/`.

### 6.3 Android: server sign-in in the system browser

```mermaid
sequenceDiagram
  autonumber
  participant A as Android app (unlocked)
  participant B as Custom Tab
  participant S as Server
  participant I as IdP
  A->>A: verifier v, challenge c = S256(v), random state st, device hash h
  A->>B: open /api/v1/auth/login?client=android&device=h&state=st&code_challenge=c
  B->>S: GET /api/v1/auth/login
  S-->>B: 302 to IdP (+ auth cookie)
  B->>I: authorization request
  I-->>B: 302 /api/v1/auth/callback
  B->>S: callback; validate ID token as on the web
  S->>S: one-time code k (60 s), bound to user, c and h
  S-->>B: 302 com.astats.budget://auth/callback/server?code=k&state=st
  B->>A: deep link (handler registered for this path only)
  A->>A: check st
  A->>S: POST /api/v1/auth/token {code: k, code_verifier: v} (native HTTP)
  S->>S: check S256(v) = c, code unused and fresh; delete code
  S-->>A: {token, expiresAt}
  A->>A: store token in the encrypted ledger (sync_state)
```

- The app reuses the Step 4.3 machinery: Custom Tabs via `@capacitor/browser` (never a WebView),
  the deep-link handler that accepts only the exact registered path, the `state` check, the
  cancel and timeout handling, and redemption through native HTTP.
- The redirect URI is a constant on the server (`com.astats.budget://auth/callback/server`); the
  request cannot supply one, so there is no open redirect.
- Another app that registers the same scheme could catch the code but cannot redeem it without the
  verifier, which never leaves the app (RFC 7636 / RFC 8252 §8.1).
- **To check in Step 5.3:** Chrome Custom Tabs should follow a server 302 to a custom scheme at the
  end of a sign-in the user started. If a browser refuses, the callback shows a small page with a
  "Return to the app" link instead.
- The server URL is entered once in Settings → Sync: `https://` only, an origin without a path or
  credentials, confirmed by calling `/api/v1/info` and
  showing the host name before sign-in.

### 6.4 Sessions

- Tokens are 32 random bytes (base64url). The database stores `SHA-256(token)` only, so a database
  leak does not hand out working sessions.
- Idle and absolute expiry per kind (D6); every authenticated request moves the idle expiry. An
  expired session is deleted and answered with 401 `session-expired`; the client shows "Sign in to
  sync" and keeps working locally.
- Logout deletes the row; the next request with that token is a 401 (SEC-S03).
- Account deletion deletes all of the user's sessions.

### 6.5 Lock binding (D3)

- Turning sync on creates a random 256-bit **device secret** `d` and stores it in the local
  `sync_state` table inside the encrypted ledger (the web vault, or SQLCipher on Android). It only
  exists in memory while the app is unlocked.
- The web session row stores `device_hash = SHA-256(d)` (from the login request). Every web API
  request must send `X-Budget-Device: d`; the server hashes it and compares in constant time. A
  missing or wrong value is a 401 and an audit entry.
- Android sessions are bound by where the token lives: inside the ledger. `device_hash` is still
  recorded for the audit log.
- Effect: a copied or still-valid cookie in a locked browser is useless, and the local passphrase
  protects the server copy of the data as much as the local copy. It does not help against XSS
  while the app is unlocked; that remains the CSP's job (section 10).
- Disconnecting sync deletes `d` and the token from the ledger; a later sign-in creates a new
  secret.

### 6.6 Audit log (SEC-S10)

Events: `auth.login` (success/failure with a reason code), `auth.logout`, `auth.session_expired`,
`auth.device_mismatch`, `auth.token_redeem_failed`, `account.created`, `account.deleted`,
`sync.full_pull` (a pull from cursor 0, which is effectively a data export), `sync.rejected`
(a push row was refused). Each entry has the time, user id (when known), IP, request id and
outcome. No tokens, e-mail addresses, amounts or notes.

---

## 7. Sync protocol

### 7.1 What is synced

Synced: all rows of `categories` and `transactions`, including soft-deleted ones (tombstones).
Device-local: `settings` (D5), the sync bookkeeping below, and everything outside the ledger
(backup provider sessions, biometric settings).

### 7.2 Client bookkeeping

Two new device-local tables in the client ledger, added by a normal SQLite migration. They are not
part of backups or CSV exports (both are built from the repositories, which do not see them).

- `sync_outbox(table_name, row_id, seq)`, primary key `(table_name, row_id)`. SQLite triggers
  `AFTER INSERT` and `AFTER UPDATE` on both synced tables upsert a row with a new `seq`, so the
  repository implementations stay unchanged (Step 5.4: "sync runs underneath them"). Many edits of
  one row collapse into one entry; the push sends the row's current state.
- `sync_state(key, value)`: server origin (Android), account `userId`, device id, device secret,
  Android session token, pull cursor, last successful sync time, and an `applying` flag. The
  triggers have `WHEN (SELECT value FROM sync_state WHERE key = 'applying') IS NOT '1'`, so rows
  written while applying a pull are not queued again.
- When sync is off, the triggers are absent (dropped when sync is turned off, created when it is
  turned on), so local-only users pay nothing.

### 7.3 When sync runs

Only while the app is unlocked and online, through a `SyncService` in `apps/web/src/sync/`: on
unlock, every 5 minutes, 10 seconds after the last local write, on the `online` event, and from
"Sync now". One run at a time. A run is **push, then pull**: pushing first means the server
resolves conflicts with this device's latest changes before the device downloads the result.
Failures back off exponentially (30 s up to 15 min) and honour `Retry-After`. After a pull the
React Query cache is invalidated so screens refresh.

### 7.4 Push

```http
POST /api/v1/sync/push
{ "pushId": "<uuid v7>", "schemaVersion": 1, "deviceId": "<uuid>",
  "categories": [ <full category rows> ], "transactions": [ <full transaction rows> ] }
```

- At most 500 rows per push. The client sends outbox entries in `seq` order, all queued categories
  before any transaction, so a transaction's category is already on the server. Rows are full rows
  validated by the `@budget/core` row schemas (`categorySchema`, `transactionSchema`), timestamps
  included.
- The server takes a per-user advisory lock (`pg_advisory_xact_lock`), then applies each row in one
  database transaction. For each incoming row `r` and stored row `s` (same user, same id):
  1. Clamp: if `r.updatedAt` is more than 5 minutes after server time, use server time (D9).
  2. If there is no `s`: insert `r`.
  3. If `r.updatedAt > s.updatedAt`: replace `s` with `r`, keeping `s.createdAt`.
  4. Otherwise (older or equal): keep `s`. Equal timestamps keep the stored row, which makes a
     retried row a no-op.
  5. Every insert or replace gets a new `server_version`. Then the invariant rules in 7.8 run.
- Response:

  ```json
  { "applied": ["<id>", ...], "stale": ["<id>", ...],
    "rejected": [{ "id": "<id>", "code": "category-kind-mismatch" }],
    "adjusted": [{ "id": "<id>", "reason": "clock-clamped" | "name-suffixed" | "category-restored" }],
    "head": 1234 }
  ```

  The client then deletes the pushed outbox entries whose `seq` has not changed since it read them
  (a row edited during the push stays queued). `stale` and `adjusted` rows come back in the pull
  that follows.

### 7.5 Idempotency and ordering

- `pushId` is recorded in `sync_pushes` with the response. A retry with the same `pushId` (for
  example after a lost response) gets the stored response and changes nothing. Without this, a
  clamped row would be re-applied and get a new version on every retry.
- The per-user advisory lock serialises pushes of one user. That matters for pull correctness: a
  pull only ever sees versions from committed pushes, and no later commit can add a lower version,
  so a cursor never skips a row. Different users do not block each other.

### 7.6 Pull

```http
GET /api/v1/sync/pull?since=<cursor>&limit=500&schemaVersion=1
→ { "categories": [...], "transactions": [...], "cursor": 1250, "hasMore": true }
```

- Returns the user's rows with `server_version > since`, oldest version first, up to `limit`
  (max 1,000), tombstones included. `cursor` is the highest version in the page; the client asks
  again while `hasMore` is true.
- **Each page is self-contained:** it also includes the current version of every category its
  transactions refer to. Otherwise a fresh device could get a transaction before its category (a
  category edited after the transaction has a higher version) and the local foreign key would
  fail.
- The client applies a page in **one local transaction**: it sets `applying`, writes the rows,
  saves the new cursor, clears `applying`. A crash leaves the old cursor, and the page is simply
  fetched again.
- **Applying a row that this device also changed** (an outbox entry exists): the same rule as the
  server. Keep the local row if its `updatedAt` is newer (it is pushed on the next run); otherwise
  take the server row and drop the outbox entry.

### 7.7 Turning sync on ("join")

After sign-in, the client compares `GET /api/v1/sync/status` with its own ledger:

| Server account | This device                                         | What happens                                                                                                                                                                                                                                                                                       |
| -------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| empty          | anything                                            | Every local row (tombstones included) is queued and pushed. This device starts the account.                                                                                                                                                                                                        |
| has data       | only the seeded default categories, no transactions | Local rows are replaced by a full pull. No question asked: nothing of the user's would be lost.                                                                                                                                                                                                    |
| has data       | has the user's own data                             | The user chooses: **Merge** (local categories whose kind and name match a server category are mapped onto it and their transactions moved; everything else is queued) or **Use the account's data** (an encrypted pre-restore backup is saved first, as for restore; then local data is replaced). |

- Without the merge mapping, two devices' seeded "Food" categories (different ids) would end up as
  "Food" and "Food (2)".
- The account's `userId` is saved in `sync_state`. Signing in later with a different account is
  refused until sync is turned off for this device, so one ledger never mixes two accounts.
- **Restore while sync is on:** a merge restore works as usual (the merged rows are queued). A
  replace restore is only offered with sync off, because rows restored with old timestamps would
  lose to the server and the restore would silently not happen. Turning sync back on goes through
  the join flow.
- **Turning sync off** signs out, deletes the device secret, token, cursor and outbox, drops the
  triggers and keeps all local data. If the outbox is not empty the user is warned first.

### 7.8 Rules that span rows

Local invariants that two offline devices can break between them, and how the server settles them
deterministically (all devices then receive the same result):

| Situation                                                                                                             | Rule                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two devices create an active category with the same kind and name (different ids).                                    | The later push is stored with the first free suffix: "Pets (2)", "Pets (3)" (`adjusted: name-suffixed`). Its `updatedAt` is unchanged. If the client hits the same clash while applying a pull, it renames its pending row the same way. |
| A transaction (new or edited) points at a category that is deleted on the server.                                     | Use beats delete: the category is restored (`deleted_at` cleared, `updated_at` = server time, new version; `adjusted: category-restored`), so no transaction ends up in a deleted category.                                              |
| A transaction's kind differs from its category's kind (one device changed the category's kind while another used it). | The transaction is refused (`category-kind-mismatch`) and stays in the outbox, marked. Sync status shows "1 change needs attention" with a link to the transaction, where the user picks another category. Nothing is dropped silently.  |
| A category is reordered on two devices.                                                                               | Last write wins per row, as for every field; the order may interleave but is the same everywhere. Acceptable for v1.                                                                                                                     |
| A row arrives for an id the user never had, with `createdAt` in the future or other odd values.                       | Row schema validation, then the normal rules. `createdAt` is kept as sent on insert (it is display data), clamped like `updatedAt`.                                                                                                      |

Tombstones are kept for as long as the account exists (the data is small, and a device that comes
back after months still needs to learn about deletions). See open question Q2.

### 7.9 Versions and limits

- `schemaVersion` (the client's ledger schema) is sent with every push and pull. A version outside
  the server's range is a 409 `schema-unsupported`, and the client asks for an app or server update.
  The next ledger migration that touches a synced table must bump it and ship server support
  first.
- Limits: 500 rows per push, 1 MB body, 1,000 rows per pull page, `MAX_ROWS_PER_USER` (413
  `quota-exceeded`), Postgres `statement_timeout` 5 s for app queries.

---

## 8. Client changes

### 8.1 Shared

- `@budget/core`: request/response schemas for the API (reusing the row schemas), the pure merge
  rule (`resolveRow(local, incoming)`) and the name-suffix rule, all unit-tested and shared with the
  server so both sides decide the same way.
- `@budget/db`: the SQLite migration for `sync_outbox` / `sync_state` and trigger management; a
  `SyncStore` (read the outbox, apply a page, cursor) used by `SyncService`. The pg schema and the
  server's `withUser` repositories live here too (the `apps/server` → `core`, `db` rule is kept).
- `apps/web/src/sync/`: `SyncService`, an `ApiClient` (fetch on the web, native HTTP on Android,
  chosen through `PlatformService`), the Settings → Sync screen and a small status indicator.

### 8.2 Web

- Sync is offered only when `/api/v1/info` on the app's own origin answers; a PWA served from a
  plain static host shows no sync option. Syncing a static-hosted PWA with a server on another
  origin is not supported (it would need cross-site cookies).
- `connect-src 'self'` already covers the API; the IdP is only ever a top-level navigation in the
  popup, which `connect-src` does not govern.

### 8.3 Settings → Sync screen

Off by default. Turning it on shows, before sign-in, a plain statement that the server stores the
budget **unencrypted** and that whoever runs the server can read it (unlike cloud backups, which
are encrypted on the device). Then: server URL (Android), sign in, the join choice (7.7), status
(last sync, changes waiting, items needing attention), "Sync now", "Turn off sync", and "Delete my
data from the server" (D12, with typed confirmation).

---

## 9. HTTP headers and CSP from Caddy

Caddy sets on every response (SEC-S08):

- `Strict-Transport-Security: max-age=63072000; includeSubDomains` (no `preload` by default: it is
  hard to undo for a self-hoster's domain).
- `Content-Security-Policy`: the policy from `apps/web/csp.mjs` **plus `frame-ancestors 'none'`**
  (SEC-W15, which a meta tag cannot carry). The meta tag in the build stays; browsers enforce both.
  Generated from the same source so they cannot drift; a test compares them.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`,
  `Cross-Origin-Opener-Policy: same-origin-allow-popups` (D8),
  `Cross-Origin-Resource-Policy: same-origin`.
- API responses also carry `Cache-Control: no-store`. Hashed assets are `immutable`;
  `index.html`, the service worker and the manifest are `no-cache`.
- `@fastify/helmet` sets the same headers in the app as a fallback (and for `fastify.inject`
  tests), with CSP left to Caddy.

---

## 10. Threat model update

This extends the STRIDE model in SECURITY.md; Step 5.x commits fold it in there.

### 10.1 New assets

- The **server ledger**: every synced user's transactions and categories, in plain form in
  Postgres, its volume and its dumps (`pg_dump` output).
- Session tokens and cookies; the device secret; one-time Android codes.
- The OIDC client secret and the Postgres credentials.
- The audit log (IP addresses, sign-in times).

### 10.2 New trust boundaries

- Internet ↔ Caddy (TLS termination). Caddy ↔ app, app ↔ Postgres (internal networks).
- App ↔ IdP back channel (discovery, JWKS, token endpoint: the IdP is trusted for identity only).
- Browser ↔ IdP front channel (popup / Custom Tab): untrusted redirects come back into the app.
- Client ↔ server sync. The server is trusted with the data's **confidentiality** (AD16), but every
  request is untrusted input: another user, a modified client or a device with a wrong clock.
- Android app ↔ other apps (the custom scheme, as in Step 4.3).

### 10.3 Threats and mitigations

| STRIDE                 | Threat                                                                                   | Mitigation                                                                                                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spoofing               | Stolen or replayed session cookie or token                                               | `__Host-` cookie, `HttpOnly`, `Secure`, `SameSite=Strict`; tokens 256-bit random and stored hashed; idle and absolute expiry; logout deletes the session; lock binding makes a cookie useless without the device secret held in the unlocked ledger (D3).                               |
| Spoofing               | Session fixation, login CSRF, authorization-code injection, IdP mix-up                   | Session id always newly generated at the callback; `state` bound to the auth-request cookie; PKCE and `nonce`; exactly one configured issuer and an exact `iss` check; fixed redirect URIs.                                                                                             |
| Spoofing               | Another Android app catches the custom-scheme redirect                                   | The one-time code needs the PKCE verifier that never leaves the app; 60 s lifetime, single use; `state` check; handler only for the exact path (SEC-M05 pattern).                                                                                                                       |
| Spoofing               | Anyone with an account at a public IdP signs up on a private server                      | `ACCOUNT_ALLOWLIST` (D11), documented in the self-hosting guide.                                                                                                                                                                                                                        |
| Tampering              | Cross-site requests that change data                                                     | `SameSite=Strict`, CSRF token on every state-changing cookie request (SEC-S04), the `X-Budget-Device` header (not sendable cross-site without CORS), JSON-only bodies.                                                                                                                  |
| Tampering              | Crafted push bodies: other users' ids, `user_id` / `server_version` fields, invalid rows | Zod row schemas with unknown keys stripped; `user_id` only from the session; composite keys and same-user foreign keys; check constraints mirrored from SQLite.                                                                                                                         |
| Tampering              | A device's clock (or a modified client) wins every conflict                              | `updated_at` clamped to server time + 5 min (D9). A user's own devices can still overwrite each other's data: that is the accepted cost of last-write-wins, and local and cloud backups remain the recovery path.                                                                       |
| Repudiation            | Disputed sign-ins, exports or account deletion                                           | Audit log (6.6) with request ids; no secrets in it.                                                                                                                                                                                                                                     |
| Information disclosure | One user reads another's data (IDOR, missing filter)                                     | No resource ids in paths; `withUser` wrapper; Postgres row-level security with a non-owner role (D7); composite keys so foreign ids look absent; authorisation matrix tests (SEC-S01).                                                                                                  |
| Information disclosure | Someone at a locked device reaches the server copy                                       | Lock binding (D3): web requests need the device secret from the encrypted ledger; the Android token is in the ledger. Sync never runs while locked.                                                                                                                                     |
| Information disclosure | The server operator, a compromised host or a leaked database dump                        | Accepted by AD16 and stated to the user before sync is turned on (8.3). Postgres not published; secrets in Docker secrets; the self-hosting guide requires an encrypted volume (or disk) and encrypted dumps (for example with `age`); managed Postgres with encryption at rest in 5.6. |
| Information disclosure | Data in logs                                                                             | pino redaction (`authorization`, cookies, `x-budget-device`, `*.note`, `*.amountMinor`, `*.amount_minor`, `code`, `code_verifier`, `token`); request bodies never logged (SEC-S09).                                                                                                     |
| Information disclosure | XSS on the app origin uses the session                                                   | Unchanged strict CSP, now also as a header with `frame-ancestors 'none'`; the cookie is `HttpOnly`. An XSS in an unlocked app could already read the local data, so the server adds no new data, only a channel; the CSP is the control.                                                |
| Information disclosure | Clickjacking of the app                                                                  | `frame-ancestors 'none'` in the CSP header (SEC-W15).                                                                                                                                                                                                                                   |
| Denial of service      | Floods of sign-ins or syncs; huge bodies or accounts                                     | Rate limits (5.1), body limits, push and pull page caps, per-user row quota, `statement_timeout`; Caddy in front.                                                                                                                                                                       |
| Elevation of privilege | SQL injection; a compromised app process                                                 | Drizzle / parameterised SQL only; the app role cannot change the schema or bypass row-level security; non-root container with a read-only filesystem (SEC-S14); Trivy and ZAP in CI (SEC-S12, SEC-S13).                                                                                 |

---

## 11. Testing

Follows TEST_PLAN §4.8, §6.2 and §10 (rows 5.1–5.6), with these additions from this design:

- **Lock binding:** a web request with a valid cookie but no `X-Budget-Device`, or the wrong one,
  is a 401 and is audited.
- **Row-level security:** a raw query as `budget_app` without `SET LOCAL app.user_id` returns no
  rows; with user A set it never returns user B's rows.
- **Sync rules** (on top of the TEST_PLAN list: two offline edits, delete vs edit, idempotent
  retry, pagination, clock skew): retried `pushId` returns the stored response; a pull page always
  contains the categories its transactions use; duplicate category names get suffixes; a
  transaction in a deleted category restores it; a kind mismatch is refused and kept in the outbox;
  concurrent pushes by one user never let a pull skip a version (two parallel pushes and a pull,
  repeated).
- **Shared merge rule:** property tests that the client and server merge give the same result for
  any order of the same changes.
- **Join flow:** empty account; defaults-only device; merge with matching category names; "use the
  account's data" saves a pre-restore backup first; a different account is refused.
- **Android sign-in:** code redemption with a wrong verifier, a reused code and an expired code
  fails; the deep link with another `state` is ignored.
- **E2E (Step 5.4):** two browser contexts against the compose stack with a mock OIDC provider:
  sign in on both, edit offline in both, sync, both show the same result.

---

## 12. Plan changes this design implies

If the decisions above are approved, these edits follow (made in the step named):

| Where                                | Change                                                                                                                                                                                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BUILD_PLAN Step 5.3                  | Mobile: server-run OIDC with a one-time code redeemed by PKCE and an opaque session token stored in the ledger (D2), instead of IdP tokens validated through JWKS. Web: popup sign-in (D4). Lock binding (D3). Device session lifetimes (D6). |
| BUILD_PLAN §6.2                      | COOP `same-origin-allow-popups` (D8).                                                                                                                                                                                                         |
| BUILD_PLAN §6.1 (refresh-token rule) | Native: no OAuth refresh token for the server; the session token lives in the encrypted ledger, only available while unlocked.                                                                                                                |
| BUILD_PLAN Step 5.2                  | Composite primary keys, row-level security as part of the step (D7), separate `migrate` service and roles.                                                                                                                                    |
| BUILD_PLAN Step 5.5                  | `migrate` service; Keycloak as the optional IdP profile (D10); `ACCOUNT_ALLOWLIST` and encrypted dumps in `docs/self-hosting.md`.                                                                                                             |
| BUILD_PLAN supporting libraries      | Add `@fastify/static` (serving the web build from the app image) and `@fastify/swagger` (dev-only, OpenAPI for the ZAP API scan).                                                                                                             |
| TEST_PLAN §10 row 5.2                | "Contract suite on Postgres" becomes the `SyncStore` / server repository contract tests: with a sync-only API (D1) there is no Postgres `TransactionRepository`.                                                                              |
| TEST_PLAN §4.8 and §6.2              | The added tests in section 11 (lock binding, RLS, join flow, Android code redemption).                                                                                                                                                        |
| SECURITY.md                          | Section 10 folded into the threat model; a "Server and sync" section like the existing native sections.                                                                                                                                       |

---

## 13. Open questions and risks

- **Q1.** Should there be a "sign out all devices" action (for a lost phone)? The phone's token is
  only reachable with the passphrase, so v1 leaves it out; deleting and recreating the account, or
  revoking at the IdP and waiting for expiry, are the fallbacks. Small to add (one endpoint).
- **Q2.** Tombstones keep the deleted row's note and amount on the server indefinitely, as they do
  locally. A later "purge deleted items older than N days" would need a protocol rule for devices
  that come back after the purge (they would have to do a full re-pull).
- **Q3.** Should web sessions get a longer idle timeout now that lock binding protects them? Today
  a lock longer than 30 minutes means signing in again (a popup that is often a single click
  thanks to the IdP's own session).
- **Risk:** Chrome Custom Tabs and the server's 302 to the custom scheme (section 6.3); fallback
  page planned.
- **Risk:** COOP `same-origin-allow-popups` must be verified with all three backup providers and the
  server sign-in under the Caddy headers (Step 5.5 e2e).
- **Risk:** Last-write-wins is per row, so two devices editing different fields of the same
  transaction offline keep only one device's edit. Accepted by AD16; field-level merging can come
  later without changing the wire format (rows are already sent whole).
