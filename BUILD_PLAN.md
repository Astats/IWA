# Budget App — Build Plan for AI Coding Agents

> **Audience:** an autonomous AI coding agent (Claude Code or similar) building this project step by step.
> **Owner:** the human user. Ask them when a step is marked 🧑 HUMAN or when you are blocked.
> **Source of truth:** this file. If something here conflicts with your own preference, follow this file.
> If something here is technically impossible or outdated, stop, explain why, propose an alternative, and wait for approval.

---

## 0. Operating rules for the agent (read before every session)

1. **Work strictly in order.** Find the first unchecked step in the [Progress Tracker](#9-progress-tracker) and do only that step. Do not start the next step until the current one meets its **Definition of Done (DoD)**.
2. **One step = one commit (or a few small commits).** Use Conventional Commits (`feat:`, `fix:`, `chore:`, `test:`, `docs:`, `security:`). Never commit secrets, `.env` files, keystores or signing keys.
3. **Verify before you check a box.** Every step's DoD lists commands. Run them, confirm they pass, then tick the box in section 9 and add a one-line note (date and anything notable).
4. **Always-green rule.** After every step, these commands must all pass from the repo root:
   ```bash
   pnpm lint && pnpm typecheck && pnpm test && pnpm build
   ```
5. **Testing follows [TEST_PLAN.md](TEST_PLAN.md).** Before starting a step, read that step's row in TEST_PLAN §10 and write those tests as part of the step.
6. **Security is not a phase.** Every step must follow [section 6 (Security baseline)](#6-security-baseline-owasp--applies-to-every-step). If a step would break a security rule, stop and ask.
7. **Use current stable versions.** Install the latest stable release of each listed package. Before using an API, check its current documentation (via a docs MCP server or web search, if available) instead of relying on memory. Pin exact versions in `package.json`; the lockfile is committed.
8. **Don't widen scope.** Don't add features, libraries or abstractions that this plan doesn't ask for. If you think something is missing, write it under "Open questions" in section 9 and continue.
9. **Keep the architecture boundaries** in section 2. In particular, UI code must never import a storage driver directly. It may only use the repository interfaces from `packages/core`.
10. **The environment is Windows.** Scripts must work in PowerShell and in Git Bash. Use cross-platform Node scripts rather than shell-specific syntax in `package.json`.
11. **When blocked** (missing credentials, a paid account, macOS-only tooling), mark the step `⏸ blocked` in the tracker, write what is needed, and move on only if later steps don't depend on it.

---

## 1. Product scope

### 1.1 Functional requirements
| ID | Requirement |
|---|---|
| F1 | Add, edit and delete (soft delete) **transactions** of kind `income` or `expense`. |
| F2 | Manage **categories** (name, kind, color, icon). Seed sensible defaults on first run. |
| F3 | List transactions with **sorting** (date, amount, category, kind) and **filtering** (kind, category, date range, text search in note). |
| F4 | **Dashboard**: totals of income, expense and balance for a selected period, and a breakdown by category (chart). |
| F5 | **CSV import** with preview, validation errors per row, duplicate detection, and an all-or-nothing commit. |
| F6 | **CSV export** of all transactions or of the current filtered view. |
| F7 | **Encrypted backup and restore** to cloud storage: Google Drive, Microsoft OneDrive and Dropbox (plus WebDAV/S3 later). Also a local backup file download. |
| F8 | **App lock**: the user sets a passphrase on first run. Data is encrypted at rest. The app auto-locks after inactivity. |
| F9 | Settings: base currency, language, theme (light/dark/system), auto-lock timeout, change passphrase. |

### 1.2 Non-functional requirements
| ID | Requirement |
|---|---|
| N1 | **Local-first**: fully functional offline with no server (Phases 1–3). |
| N2 | **Portable**: the same codebase ships as a web PWA and an Android app (via Capacitor). A native iOS app is out of scope (decided 2026-10-20); iPhone users use the PWA. |
| N3 | **Server-ready**: a self-hosted or cloud backend can be added later without rewriting the UI (Phases 4–5). |
| N4 | **Security**: OWASP ASVS 5.0 Level 2 for web/API, OWASP MASVS for mobile, OWASP Top 10 (2025) coverage. |
| N5 | **Accessibility**: WCAG 2.2 AA. Keyboard navigable, with labels on all inputs. |
| N6 | **i18n**: all UI strings come from translation files. Use `Intl` for numbers, dates and currency. Start with English; adding a language must need no code changes. |
| N7 | **Correct money handling**: no floating-point arithmetic on money, ever. |

---

## 2. Architecture decisions (fixed)

| # | Decision | Rationale |
|---|---|---|
| AD1 | **TypeScript (strict)** everywhere, in a **pnpm workspace monorepo** with **Turborepo**. | One language, shared code between web, mobile and server. |
| AD2 | **React + Vite** single-page app, wrapped by **Capacitor** for Android. | Web-first, with mobile from the same code. |
| AD3 | UI built with **Tailwind CSS + shadcn/ui (Radix primitives)**, mobile-first responsive layout. | Accessible components that work on every target. |
| AD4 | **SQLite** is the client database on all platforms, accessed through a `SqlDriver` interface with a **Drizzle ORM** (`sqlite-proxy`) query layer on top. | One schema for web and mobile; Drizzle also supports PostgreSQL later. |
| AD5 | **Web storage:** `@sqlite.org/sqlite-wasm` runs in a **dedicated Web Worker** with an **in-memory DB**. After each committed write (debounced 500 ms) the DB is exported, encrypted with AES-256-GCM, and written to **OPFS** (falling back to IndexedDB if OPFS is unavailable). | Gives real encryption at rest in the browser without non-standard SQLite builds. Budget data is small. |
| AD6 | **Native storage:** `@capacitor-community/sqlite` with **SQLCipher encryption**. The DB secret is protected by the Android Keystore. | Native encrypted SQLite. |
| AD7 | **Repository pattern.** `packages/core` defines `TransactionRepository`, `CategoryRepository` and `SettingsRepository`. Phases 1–3 implement them over SQLite; Phase 5 adds sync. The UI depends only on the interfaces. | Keeps the backend swappable (N3). |
| AD8 | **Validation with Zod** schemas in `packages/core`, shared by forms, CSV import, backup restore and the future API. | One source of truth. |
| AD9 | **Money** is stored as an integer `amount_minor` (cents) plus an ISO 4217 `currency`. Arithmetic uses **dinero.js**. | N7. |
| AD10 | **IDs are UUID v7** (the `uuid` package), generated on the client. | Offline creation without conflicts in later sync. |
| AD11 | **Soft delete** (`deleted_at`) and `updated_at` on every syncable table. | Needed for backup diffs and later sync. |
| AD12 | **Key hierarchy:** passphrase → **Argon2id** (`hash-wasm`; m=64 MiB, t=3, p=1; random 16-byte salt) → KEK → unwraps a random 256-bit **DEK** (AES-GCM, held as a *non-extractable* `CryptoKey` in the worker). Changing the passphrase re-wraps the DEK; data is not re-encrypted. | Standard envelope encryption. |
| AD13 | **Backups are always encrypted on the client** before leaving the device. Cloud providers only ever see ciphertext. | Zero-knowledge backups. |
| AD14 | **Cloud providers** sit behind a `BackupProvider` interface: `connect()`, `list()`, `upload()`, `download()`, `delete()`, `disconnect()`. | Easy to add WebDAV or S3 later. |
| AD15 | **Server (Phase 4+)**: Node.js + **Fastify**, **PostgreSQL**, Drizzle, **OIDC** authentication, packaged with **Docker** and **docker-compose**, behind a **Caddy** reverse proxy. | Can run self-hosted or in any cloud. |
| AD16 | **Sync (Phase 5)**: a custom push/pull protocol using a server-assigned monotonic `server_version`, last-write-wins per row, and tombstones. Not end-to-end encrypted (the server is trusted: self-hosted or the user's own cloud). | Simple and auditable. Revisit if a multi-tenant SaaS is ever planned. |

### Supporting libraries (use these, don't substitute)
| Purpose | Package(s) |
|---|---|
| Routing | `react-router` (library/data mode) |
| Server state / async | `@tanstack/react-query` |
| Client UI state | `zustand` |
| Forms | `react-hook-form` + `@hookform/resolvers` + `zod` |
| Tables | `@tanstack/react-table` |
| Charts | `recharts` |
| CSV | `papaparse` (run in a Web Worker) |
| Money | `dinero.js` (v2) + `@dinero.js/currencies` |
| Dates | `date-fns` |
| i18n | `i18next` + `react-i18next` |
| Crypto | Web Crypto API (AES-GCM, HKDF) + `hash-wasm` (Argon2id) |
| IDs | `uuid` (v7) |
| PWA | `vite-plugin-pwa` (Workbox) |
| Native | `@capacitor/core`, `@capacitor/cli`, `@capacitor/android`, `@capacitor-community/sqlite`, `@capacitor/filesystem`, `@capacitor/share`, `@capacitor/browser`, `@capacitor/app`, `@aparajita/capacitor-biometric-auth` (or the current maintained equivalent) |
| Microsoft auth | `@azure/msal-browser` |
| Testing | `vitest`, `@testing-library/react`, `@testing-library/user-event`, `jsdom`, `@playwright/test`, `fake-indexeddb`; full list in [TEST_PLAN.md §3.1](TEST_PLAN.md#31-packages-dev-dependencies) |
| Lint / format | `eslint` (flat config), `typescript-eslint`, `eslint-plugin-react-hooks`, `eslint-plugin-jsx-a11y`, `eslint-plugin-security`, `prettier` |
| Server (Phase 4) | `fastify`, `@fastify/helmet`, `@fastify/rate-limit`, `@fastify/cors`, `@fastify/cookie`, `@fastify/csrf-protection`, `fastify-type-provider-zod`, `openid-client`, `pino`, `drizzle-orm`, `pg`, `drizzle-kit`, `@fastify/static` (serves the web build from the app image), `@fastify/swagger` (dev-only: OpenAPI for the ZAP API scan) |

---

## 3. Repository layout (target)

```
/
├─ BUILD_PLAN.md                ← this file
├─ README.md
├─ SECURITY.md                  ← threat model + vuln reporting
├─ package.json                 ← root scripts only
├─ pnpm-workspace.yaml
├─ turbo.json
├─ tsconfig.base.json
├─ eslint.config.js
├─ .prettierrc
├─ .gitignore / .gitattributes / .editorconfig / .nvmrc
├─ .github/workflows/ci.yml
├─ packages/
│  ├─ core/        domain types, Zod schemas, money utils, repository INTERFACES, CSV mapping (pure, no I/O)
│  ├─ crypto/      key derivation, envelope encryption, vault file format (pure Web Crypto)
│  ├─ db/          Drizzle schemas (sqlite + pg), SQL migrations, SqlDriver interface, repository IMPLEMENTATIONS
│  ├─ backup/      backup file format + BackupProvider interface + provider adapters
│  └─ ui/          shared shadcn/ui components (optional; can live in apps/web initially)
├─ apps/
│  ├─ web/         React + Vite PWA; Capacitor project lives here (android/)
│  └─ server/      Fastify API (Phase 4)
├─ e2e/            Playwright tests
└─ docker/         Dockerfile(s), docker-compose.yml, Caddyfile (Phase 4)
```

**Dependency rules** (enforce with ESLint `no-restricted-imports` or `eslint-plugin-boundaries`):
- `core` → no internal dependencies.
- `crypto` → `core` only.
- `db` → `core`, `crypto`.
- `backup` → `core`, `crypto`.
- `apps/web` → any package, **but** UI components (`src/features/**`, `src/components/**`) may import repositories only via `core` interfaces and the app's DI provider. They never import `db` drivers directly.
- `apps/server` → `core`, `db`.

---

## 4. Domain model and data rules

### 4.1 Tables (SQLite; PostgreSQL mirrors them in Phase 4)

**`categories`**
| column | type | rules |
|---|---|---|
| id | TEXT (UUID v7) PK | |
| name | TEXT | 1–50 chars, trimmed, unique per `kind` among non-deleted rows |
| kind | TEXT | `income` \| `expense` |
| color | TEXT | `#RRGGBB` |
| icon | TEXT | key from a fixed icon allow-list |
| sort_order | INTEGER | |
| created_at / updated_at | TEXT (ISO 8601 UTC) | |
| deleted_at | TEXT NULL | soft delete |

**`transactions`**
| column | type | rules |
|---|---|---|
| id | TEXT (UUID v7) PK | |
| kind | TEXT | `income` \| `expense` |
| amount_minor | INTEGER | > 0 and ≤ 10^13. The sign comes from `kind`, never from the amount. |
| currency | TEXT | ISO 4217, 3 uppercase letters |
| category_id | TEXT FK → categories.id | the category's `kind` must equal the transaction's `kind` |
| date | TEXT | `YYYY-MM-DD` (local calendar date, no time zone) |
| note | TEXT | 0–500 chars; plain text only, never rendered as HTML |
| created_at / updated_at | TEXT (ISO 8601 UTC) | |
| deleted_at | TEXT NULL | |

**`settings`**: key/value (`base_currency`, `locale`, `theme`, `auto_lock_minutes`, `schema_version`).

**`schema_migrations`**: `version INTEGER PK`, `applied_at`.

Indexes: `transactions(date)`, `transactions(category_id)`, `transactions(kind, date)`, `transactions(deleted_at)`.

### 4.2 Rules
- Every list query excludes `deleted_at IS NOT NULL` unless it explicitly asks for deleted rows.
- Every write sets `updated_at = now()`.
- Deleting a category that has transactions is blocked. The UI offers to reassign them first.
- Totals are computed in SQL with integer sums per currency. Mixed currencies are shown as separate totals; there is **no FX conversion** in this scope.
- Default categories seeded on first run:
  - Expense: Housing, Food, Transport, Utilities, Health, Entertainment, Shopping, Other.
  - Income: Salary, Freelance, Gifts, Interest, Other.

### 4.3 Repository interfaces (in `packages/core/src/repositories.ts`)
```ts
export interface TransactionQuery {
  kind?: 'income' | 'expense';
  categoryIds?: string[];
  dateFrom?: string; // YYYY-MM-DD inclusive
  dateTo?: string;   // YYYY-MM-DD inclusive
  search?: string;   // matches note, case-insensitive
  sortBy?: 'date' | 'amount' | 'category' | 'kind';
  sortDir?: 'asc' | 'desc';
  limit?: number;    // default 50, max 500
  offset?: number;
}

export interface TransactionRepository {
  list(q: TransactionQuery): Promise<{ items: Transaction[]; total: number }>;
  get(id: string): Promise<Transaction | null>;
  create(input: NewTransaction): Promise<Transaction>;
  update(id: string, patch: TransactionPatch): Promise<Transaction>;
  softDelete(id: string): Promise<void>;
  restore(id: string): Promise<void>;
  totals(range: { dateFrom: string; dateTo: string }): Promise<PeriodTotals>;
  byCategory(range: { dateFrom: string; dateTo: string; kind: 'income' | 'expense' }): Promise<CategoryTotal[]>;
  bulkInsert(items: NewTransaction[]): Promise<number>; // single DB transaction
  exportAll(): AsyncIterable<Transaction>;
}
// CategoryRepository and SettingsRepository follow the same style.
```
Sort columns map to a **fixed allow-list** of SQL expressions. User input is never interpolated into SQL.

### 4.4 CSV format (v1)
- Encoding UTF-8. Export writes a BOM so Excel opens it correctly; import strips a BOM if present.
- Delimiter: `,` on export. On import, auto-detect `,` or `;`.
- Header row (exact, case-insensitive on import): `date,kind,amount,currency,category,note,id`
- `date` = `YYYY-MM-DD`; `kind` = `income|expense`; `amount` = positive decimal with `.` separator (import also accepts `,` as the decimal separator when the delimiter is `;`); `category` = category name (created on import if missing, after user confirmation); `id` is optional.
- **Duplicate detection:** a row is a duplicate if its `id` exists, or if no `id` is given and a non-deleted row has the same (`date`, `kind`, `amount_minor`, `currency`, `note`). The user chooses whether to skip or import duplicates.
- **Limits:** max 5 MB file, max 50,000 rows, max 500 chars per field.
- **Formula-injection protection on export:** if a cell starts with `=`, `+`, `-`, `@`, TAB or CR, prefix it with `'`. Amounts are written as plain numbers without signs, so they are never affected.

### 4.5 Vault file and backup file formats
**Local vault (web, `budget.vault` in OPFS):**
```
magic "BGTV" | format_version u8 | generation u64 | kdf_params (json, length-prefixed) | salt 16B |
wrapped_DEK (AES-GCM: iv 12B + ct + tag) | data_iv 12B | data_ciphertext (sqlite db bytes) + tag
```
- Header bytes are passed as AES-GCM **additional authenticated data (AAD)**, so tampering with the header is detected.
- **Write two slots, A and B, alternately**, with an incrementing `generation`. On load, pick the highest generation that decrypts successfully. This makes writes crash-safe.
- Use a fresh random 12-byte IV for every encryption. Never reuse an IV with the same key.

**Backup file (`budget-backup-YYYYMMDD-HHmmss.bgtb`):**
```
magic "BGTB" | format_version u8 | created_at | app_version | kdf_params | salt 16B | iv 12B |
ciphertext of gzip(JSON { schemaVersion, categories[], transactions[], settings{} }) + tag
```
- The key is derived from the user's passphrase (Argon2id, fresh salt per backup), so a backup can be restored on a new device.
- Restore validates the decrypted JSON with Zod before touching the database. It then either **replaces** all data (after a confirmation dialog and an automatic local pre-restore backup) or **merges** by id, newest `updated_at` winning.

---

## 5. Definition of Done (applies to every step)
- [ ] Code compiles with `strict: true`. No `any` without a `// reason:` comment.
- [ ] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` all pass.
- [ ] New logic has unit tests. `packages/core`, `packages/crypto` and CSV code have ≥ 90% line coverage.
- [ ] No new `npm audit` high or critical findings (`pnpm audit --prod --audit-level high`).
- [ ] UI strings go through i18n. New UI is keyboard accessible and labelled.
- [ ] The testing DoD in [TEST_PLAN.md §9.1](TEST_PLAN.md#91-definition-of-done--testing-part-adds-to-build_plan-5) is met.
- [ ] The step's own DoD items are met. The tracker in section 9 is updated, and work is committed.

---

## 6. Security baseline (OWASP — applies to every step)

Reference standards: **OWASP ASVS 5.0 (L2)**, **OWASP MASVS 2.x** (mobile), **OWASP Top 10 2025**, **OWASP Cheat Sheet Series**.

### 6.1 Coding rules (enforced by lint and review)
| Rule | OWASP mapping |
|---|---|
| Never use `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`, or `setTimeout(string)`. Lint rules must error on them. | A05 Injection |
| All external input (forms, CSV, backup files, URL params, API bodies, OAuth responses) is parsed with **Zod** at the boundary. Unknown keys are stripped. | A05, ASVS V1/V2 |
| SQL is only built with Drizzle or parameterized statements. Dynamic sort columns come from an allow-list. | A05 |
| Never put sensitive data (amounts, notes, tokens, passphrases) in `localStorage`, `sessionStorage`, URLs, logs or analytics. | A04, A09 |
| Keys are generated by `crypto.getRandomValues` and Web Crypto only. `Math.random` is banned for anything security-related. No custom crypto algorithms. | A04 |
| Errors shown to the user are generic and translated. Details go to a redacted dev-only logger. **Fail closed**: a decryption or validation failure never falls back to plaintext or partial data. | A10 |
| OAuth uses Authorization Code + **PKCE** (S256) with a `state` check, through the system browser on mobile (RFC 8252). Never use embedded WebViews for sign-in. Request the **minimal scopes** only. | A07, A01 |
| OAuth refresh tokens: on web, keep them in memory only (re-auth per session is acceptable). On native, keep them in Keystore-backed secure storage. Never put them in plain storage. The sync server (Phase 5) issues no OAuth refresh token: its Android session token lives inside the encrypted ledger and is only available while the app is unlocked (server design D2/D3). | A04, A07 |
| Clipboard, screenshots, logs: no automatic copying of sensitive data. On Android, set `FLAG_SECURE` when locked (configurable). | MASVS-PLATFORM |
| Dependencies: add only well-maintained packages. Justify each new dependency in the commit message. | A03 |

### 6.2 Web hardening (applies from Phase 1)
- **Content Security Policy** (via meta tag in the local phase; via an HTTP header from Caddy in Phase 4):
  ```
  default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
  img-src 'self' data:; font-src 'self'; worker-src 'self'; connect-src 'self' <allow-listed provider API origins>;
  object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests
  ```
  Add provider origins (Google, Microsoft, Dropbox) **only** in the step that needs them, and list them in `SECURITY.md`. No `unsafe-inline` and no `unsafe-eval`. Configure Tailwind and shadcn so no inline styles are injected, or use nonces/hashes if unavoidable.
- With an HTTP server (Phase 4): `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (deny camera, mic, geolocation and so on), `Cross-Origin-Opener-Policy: same-origin-allow-popups` (not `same-origin`, which breaks Google Identity Services and the popup-closed detection of the Dropbox and server sign-ins; server design D8), `Cross-Origin-Resource-Policy: same-origin`.
- Self-host all fonts and assets. No third-party CDNs at runtime.
- **Auto-lock:** after N minutes of inactivity (default 5) and when the app is backgrounded on mobile, the worker drops the DEK, the UI clears the query cache, and the app shows the unlock screen.
- **Passphrase policy (ASVS V6):** minimum 12 characters, no composition rules, checked against a bundled list of common passwords. Show a strength meter. **Warn clearly that a lost passphrase means lost data** (no recovery by design). Optionally let the user export a recovery key once.
- **Brute-force protection on unlock:** progressive delay after failed attempts (Argon2id already makes guessing expensive).

### 6.3 CI security gates (set up in Step 0.4 and kept green)
- `pnpm audit --prod --audit-level high`
- **OSV-Scanner** on the lockfile
- **Semgrep** (`p/typescript`, `p/react`, `p/owasp-top-ten`, `p/secrets`)
- **gitleaks** secret scan
- **CodeQL** (GitHub) for JavaScript/TypeScript
- **SBOM:** CycloneDX generated on release
- From Phase 4: **Trivy** image scan and an **OWASP ZAP baseline** scan against the docker-compose stack
- **Renovate** (or Dependabot) for dependency updates. GitHub Actions are pinned by commit SHA.

### 6.4 SECURITY.md (created in Step 0.1, updated whenever relevant)
It must contain:
- A threat model (STRIDE) covering assets (financial data, passphrase, OAuth tokens, backups), trust boundaries, and threats with their mitigations.
- The cryptography summary (AD12, AD13).
- The CSP allow-list with a justification for each origin.
- How to report vulnerabilities.

---

## 7. Build steps

### PHASE 0 — Foundation

#### Step 0.1 — Repository bootstrap
**Tasks**
- `git init`; add `.gitignore` (node, dist, coverage, `.env*`, `*.keystore`, `*.jks`, `android/app/release`, `playwright-report`), `.gitattributes` (`* text=auto eol=lf`), `.editorconfig`, and `.nvmrc` (current Node.js LTS).
- Root `package.json` with `"private": true`, `"packageManager": "pnpm@<latest>"`, `engines`, and scripts: `dev`, `build`, `lint`, `typecheck`, `test`, `test:e2e`, `format`.
- `pnpm-workspace.yaml` (`apps/*`, `packages/*`) and `turbo.json` with pipelines for build, lint, typecheck and test.
- `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `verbatimModuleSyntax`, `moduleResolution: "bundler"`.
- `README.md` (what it is and how to run it) and `SECURITY.md` skeleton (section 6.4 headings).

**DoD:** `pnpm install` succeeds; `pnpm lint`, `pnpm typecheck` and `pnpm test` run (they may report "no tasks"); first commit made.

#### Step 0.2 — Lint, format and boundaries
**Tasks**
- ESLint flat config: `typescript-eslint` (strict-type-checked), `react-hooks`, `jsx-a11y`, `security`, and `no-restricted-syntax` / `no-restricted-properties` rules banning `innerHTML`, `dangerouslySetInnerHTML`, `eval`, `Function`, `Math.random` (outside tests), and `localStorage` / `sessionStorage` (except a single allow-listed `ui-prefs.ts` for theme and language only).
- Import-boundary rules from section 3.
- Prettier config, and `format` / `format:check` scripts.

**DoD:** a deliberate violation (e.g. `innerHTML`) in a scratch file makes `pnpm lint` fail; remove the file afterwards.

#### Step 0.3 — Package skeletons
**Tasks**
- Create `packages/core`, `packages/crypto`, `packages/db` and `packages/backup`. Each gets `package.json` (`"type": "module"`, `exports`), `tsconfig.json`, `src/index.ts`, and a Vitest config with one trivial test.
- Create `apps/web` with Vite (React + TS template), plus Tailwind CSS and shadcn/ui initialised. Show a "Hello Budget" page.
- Set up Vitest workspace/projects so that `pnpm test` at the root runs all packages.

**DoD:** `pnpm dev` serves the app at `http://localhost:5173`, and the always-green commands pass.

#### Step 0.4 — CI pipeline
**Tasks**
- `.github/workflows/ci.yml` runs on push and PR: install (frozen lockfile), lint, typecheck, test with coverage, build, then the security gates from section 6.3 (audit, OSV-Scanner, Semgrep, gitleaks). Add CodeQL as a separate workflow.
- `renovate.json` (or `.github/dependabot.yml`).
- Pin actions by SHA. Use least-privilege `permissions:` (default `contents: read`).

**DoD:** workflows lint cleanly (`actionlint` if available). If there is no remote yet, note "CI not executed yet — no remote" in the tracker.

---

### PHASE 1 — Local MVP (web/PWA, offline, encrypted)

#### Step 1.1 — Core domain (`packages/core`)
**Tasks**
- Types and **Zod schemas** for `Category`, `Transaction`, `NewTransaction`, `TransactionPatch`, `Settings` and `TransactionQuery` (section 4).
- Money utilities using dinero.js:
  - `parseAmount(input: string, currency, locale) → amount_minor`, which rejects negative numbers, NaN, too many decimals and overflow
  - `formatAmount(amount_minor, currency, locale)`
  - `sumByCurrency()`
- Repository interfaces (section 4.3).
- Pure helpers: date-range presets (this month, last month, this year, custom), and default category seeds.

**DoD:** ≥ 90% coverage. Tests cover currencies with 0, 2 and 3 decimals (JPY, EUR, KWD), boundary amounts, and locale parsing (`1 234,56` vs `1,234.56`).

#### Step 1.2 — Crypto (`packages/crypto`)
**Tasks**
- `deriveKek(passphrase, salt, params)` using Argon2id (`hash-wasm`), imported as a non-extractable AES-KW or AES-GCM key.
- `generateDek()`, `wrapDek(dek, kek)` and `unwrapDek(wrapped, kek)` (the DEK must be extractable only for wrapping; after unwrapping, import it as non-extractable).
- `encrypt(key, plaintext, aad)` and `decrypt(key, blob, aad)` with AES-256-GCM and a random 12-byte IV.
- Vault format encode/decode (section 4.5), including the A/B slot and generation logic.
- Constant-time comparison helper for any MAC or tag comparisons outside AES-GCM.

**DoD:** tests cover round-trip, wrong passphrase → typed `DecryptionError`, tampered header/IV/ciphertext → error, IV uniqueness across 10,000 encryptions, and A/B slot recovery when the newest slot is corrupted. No secrets are logged.

#### Step 1.3 — Database layer (`packages/db`)
**Tasks**
- `SqlDriver` interface: `exec(sql, params)`, `query<T>(sql, params)`, `transaction(fn)`, `export(): Uint8Array`, `close()`.
- Drizzle **SQLite** schema matching section 4.1. Generate SQL migrations with `drizzle-kit generate` into `packages/db/migrations/sqlite/`.
- A **custom migrator** that applies bundled `.sql` files in order and records them in `schema_migrations`. Each migration runs inside a transaction.
- Repository **implementations** over Drizzle `sqlite-proxy` and `SqlDriver`: `SqliteTransactionRepository`, `SqliteCategoryRepository` and `SqliteSettingsRepository`.
- A Node test driver using `@sqlite.org/sqlite-wasm` (or `better-sqlite3` for tests only) so repository tests run in Vitest.

**DoD:** repository tests cover CRUD, soft delete/restore, every sort and filter combination, `totals`, `byCategory`, the category-kind mismatch rejection, and blocking deletion of a category that is in use. There is also a test proving a malicious `search` string (e.g. `%' OR 1=1 --`) is treated as literal text.

#### Step 1.4 — Web storage worker (`apps/web/src/storage/`)
**Tasks**
- `db.worker.ts`:
  - loads sqlite-wasm with an in-memory DB
  - exposes a typed RPC over `postMessage` (use `comlink`, or a small hand-written typed channel)
  - methods: `createVault(passphrase)`, `unlock(passphrase)`, `lock()`, `changePassphrase(old, new)`, `query/exec/transaction` (forwarded to `SqlDriver`)
- Persistence: after each committed write transaction, debounce 500 ms, then `sqlite3_js_db_export` → encrypt → write to OPFS (alternating vault slot). Fall back to IndexedDB when OPFS is unavailable. Flush on `lock()` and on `visibilitychange` → hidden.
- Ask for persistent storage with `navigator.storage.persist()`. Show a warning banner if it is denied.
- `WorkerSqlDriver` implements `SqlDriver` on the main thread by calling the worker.
- DI: a `RepositoryProvider` React context that builds the repositories from `packages/db` with `WorkerSqlDriver`.

**DoD:** integration test (Playwright, Chromium):
1. Create a vault and add data.
2. Reload the page and unlock with the right passphrase: data is present.
3. Try a wrong passphrase: a generic error appears and no data is shown.
4. Inspect OPFS bytes: they do not contain a known note string in plaintext.

#### Step 1.5 — App shell, onboarding and lock
**Tasks**
- Routing (`react-router`): `/onboarding`, `/unlock`, `/` (dashboard), `/transactions`, `/transactions/new`, `/transactions/:id`, `/categories`, `/import-export`, `/backup`, `/settings`. A route guard sends the user to onboarding or unlock as needed.
- Onboarding: welcome, passphrase creation with policy (section 6.2), a "data cannot be recovered" acknowledgement checkbox, base currency, and language.
- Unlock screen with progressive delay on failures.
- Auto-lock timer (activity listeners) and a manual "Lock" button.
- Layout: responsive. Bottom navigation on small screens, sidebar on large screens. Light/dark/system theme. i18n set up with `en` resources.
- CSP meta tag (section 6.2) in `index.html`. Verify that sqlite-wasm and workers run under it.

**DoD:** e2e covers onboarding → dashboard → lock → unlock. An axe-core check (`@axe-core/playwright`) finds no serious or critical issues on these screens. The browser console shows no CSP violations.

#### Step 1.6 — Categories management
**Tasks:** list grouped by kind, create/edit (name, kind, color, icon from the allow-list), reorder, delete with the reassign flow, and default seeds on first run.
**DoD:** unit and e2e tests for create, edit and delete-blocked-then-reassign.

#### Step 1.7 — Transactions CRUD
**Tasks**
- Form (React Hook Form + Zod): kind toggle, amount (locale-aware input using `parseAmount`), currency (default: base currency), category (filtered by kind), date (default today), and note.
- Edit the same form. Delete is a soft delete, with an **Undo** toast (calls `restore`).
- Show validation messages inline and translated.

**DoD:** e2e covers add income, add expense, edit, delete and undo. Unit tests cover the form schema edge cases.

#### Step 1.8 — Transaction list: sorting and filtering
**Tasks**
- TanStack Table with server-side (repository-side) sorting and pagination. Sortable by date, amount, category and kind.
- Filter bar: kind (all/income/expense), category multi-select, date range presets plus custom, and a note search (debounced 300 ms).
- Persist filter state in URL search params. **Only non-sensitive filter values belong there**: the free-text search term stays in memory and is *not* put in the URL.
- On small screens, use a card list instead of a table.

**DoD:** e2e covers each sort direction and each filter type. Performance check: 10,000 seeded transactions → first page renders in < 300 ms on a dev machine (log the measurement in the tracker).

#### Step 1.9 — Dashboard
**Tasks:** period selector; income, expense and balance tiles (per currency); expenses-by-category donut or bar chart (Recharts); monthly income-vs-expense bar chart for the last 12 months; and a "recent transactions" list.
**DoD:** totals verified against fixture data in unit tests. Charts have accessible text alternatives (a summary table or `aria-label`).

#### Step 1.10 — PWA and offline
**Tasks:** `vite-plugin-pwa` with a precached app shell, a manifest (name, icons, theme color, `display: standalone`), an update prompt ("New version available — reload") and **no runtime caching of any API responses**.
**DoD:** Lighthouse PWA/installability checks pass. With the network offline in Playwright, the app loads, unlocks and saves a transaction.

**🏁 Milestone M1:** local, encrypted, offline budget web app. Tag `v0.1.0`.

---

### PHASE 2 — Data portability

#### Step 2.1 — CSV export
**Tasks:** `packages/core/csv/export.ts` (pure function with formula-injection escaping, section 4.4); UI to export all data or the current filtered view. On web, the download goes through a Blob URL that is revoked after use.
**DoD:** unit tests cover escaping of every dangerous prefix, Unicode, commas/quotes/newlines in notes, and a round-trip (export → import gives identical data).

#### Step 2.2 — CSV import
**Tasks**
- Parse with Papa Parse **in a Web Worker** (streaming), with delimiter auto-detection and limits enforced before and during parsing.
- Validate every row with Zod. Collect errors (row number, field, message) and **never stop at the first error**.
- Preview screen: counts (valid / invalid / duplicates / new categories), first 50 rows, an error list downloadable as CSV, and options (skip duplicates, create missing categories).
- Commit through `bulkInsert` in a **single DB transaction** (all or nothing).
**DoD:** fixtures include valid, mixed-invalid, `;`-delimited with decimal commas, BOM, 50,001 rows (rejected), a 6 MB file (rejected), and formula strings (stored as literal text). An e2e test covers the full import flow.

#### Step 2.3 — Encrypted local backup and restore
**Tasks**
- `packages/backup`: `createBackup(repos, passphrase) → Uint8Array` and `readBackup(bytes, passphrase) → BackupPayload` (section 4.5 format, gzip via `CompressionStream`).
- UI: "Download backup file" and "Restore from file" (choose replace or merge). Before restoring, automatically create a pre-restore backup.
**DoD:** tests cover a round-trip, a wrong passphrase, a truncated or tampered file, a backup from a future `format_version` (rejected with a clear message), and a merge conflict where the newest `updated_at` wins.

**🏁 Milestone M2:** tag `v0.2.0`.

---

### PHASE 3 — Cloud backup providers

> All providers implement `BackupProvider` (AD14). Each provider's API origins are added to the CSP `connect-src` **in its own step only**, and listed in `SECURITY.md`.

#### Step 3.1 — Provider framework
**Tasks:** the `BackupProvider` interface; a provider registry; a Backup screen showing connected providers, last backup time, a "Back up now" button, a list of remote backups with restore/delete, and retention (keep the last N backups, default 10). Write a `FakeBackupProvider` for tests.
**DoD:** unit and e2e tests with the fake provider cover the full flow.

#### Step 3.2 — Microsoft OneDrive
🧑 **HUMAN:** register an app in Microsoft Entra ID (SPA platform; redirect URI `http://localhost:5173/auth/callback/microsoft`), with the delegated permission `Files.ReadWrite.AppFolder` only. Put the **client ID** (not a secret) into `apps/web/.env.local` as `VITE_MS_CLIENT_ID`, and add a matching `.env.example`.
**Tasks:** `@azure/msal-browser` (auth code + PKCE), with a token cache in memory only. Upload, list, download and delete files in the app folder (`/me/drive/special/approot`) via Microsoft Graph. Use chunked upload sessions for files over 4 MB.
**DoD:** unit tests with mocked fetch. A manual test is recorded in the tracker (connect → backup → list → restore → disconnect).

#### Step 3.3 — Google Drive
🧑 **HUMAN:** create a Google Cloud OAuth client of type **Web application** with authorized JavaScript origin `http://localhost:5173`, and the scope `https://www.googleapis.com/auth/drive.appdata` only. Put the client ID into `VITE_GOOGLE_CLIENT_ID`.
**Tasks:**
- Use the **Google Identity Services token client** for browser-only access tokens. **Do not** ship a client secret. Google's web-client code flow requires a secret, so it is not used here. **Verify this against current Google docs before implementing.**
- Use Drive API v3 with `spaces=appDataFolder` and multipart or resumable upload.
- Load the GIS script only on the Backup screen, and add its origins to the CSP.
**DoD:** same as Step 3.2.

#### Step 3.4 — Dropbox
🧑 **HUMAN:** create a Dropbox app with **App folder** access, set the redirect URI, and provide the app key as `VITE_DROPBOX_APP_KEY`.
**Tasks:** OAuth 2 code flow with PKCE (public client, no secret), short-lived access tokens, and upload/list/download/delete via the Dropbox HTTP API in the app folder.
**DoD:** same as Step 3.2.

#### Step 3.5 — Backup reminders and status
**Tasks:** settings for backup frequency (manual/daily/weekly), a "last successful backup" indicator, and a reminder banner when a backup is overdue. Do **not** run backups silently in the background on web; they need the passphrase or an unlocked session.
**DoD:** unit tests for the scheduling logic.

**🏁 Milestone M3:** tag `v0.3.0`.

---

### PHASE 4 — Mobile apps (Capacitor)

#### Step 4.1 — Capacitor setup
**Tasks:** add Capacitor to `apps/web` (appId e.g. `com.<owner>.budget`; confirm with the human), add the `android` platform, and set `server.androidScheme: 'https'`. Create a `PlatformService` with `isNative()`, a file save/share abstraction, and a deep-link handler.
🧑 **HUMAN:** install Android Studio + JDK.
**DoD:** `pnpm --filter web build && npx cap sync` succeeds, and the app runs in the Android emulator.

#### Step 4.2 — Native storage driver
**Tasks:** `NativeSqlDriver` implementing `SqlDriver` with `@capacitor-community/sqlite` and **SQLCipher encryption on**.
- The DB secret is generated randomly on first run and stored in the Keystore-backed store (via the plugin's secure-store feature or a maintained secure-storage plugin).
- The unlock passphrase / biometrics gate access to the secret.
- The repository provider picks `WorkerSqlDriver` or `NativeSqlDriver` based on the platform. **No UI changes.**
**DoD:** the same repository test-suite contract passes on the native driver (run as an instrumented smoke test or a manual checklist recorded in the tracker). The DB file pulled from the device is not readable as plain SQLite.

#### Step 4.3 — Native integrations
**Tasks:**
- Biometric unlock (optional, behind a setting; the passphrase is always still possible).
- Lock when the app goes to the background (`@capacitor/app` `pause` event).
- `FLAG_SECURE` on Android (no screenshots or app-switcher thumbnails).
- CSV/backup export via `@capacitor/filesystem` + `@capacitor/share`, and import via a file picker.
- OAuth on native: open `@capacitor/browser` (Custom Tabs) and return via a custom-scheme or app-link redirect. Use PKCE and validate `state`. Register native OAuth client IDs (🧑 HUMAN) for Google (Android client type), Microsoft (mobile platform) and Dropbox.
**DoD:** a manual MASVS-L1 checklist recorded in the tracker: storage, crypto, auth, network (HTTPS only, `android:usesCleartextTraffic="false"`), platform (no exported components beyond what's needed) and code (release build with minification and debugging disabled).

#### Step 4.4 — Release builds
🧑 **HUMAN:** create the Android upload keystore (stored outside the repo).
**Tasks:** document the release build steps in `docs/mobile-release.md`, set app icons and splash screens, and version-sync the web `package.json` and native versions via a script.
**DoD:** a signed Android AAB builds locally.

**🏁 Milestone M4:** tag `v0.4.0`.

---

### PHASE 5 — Server, self-hosting and cloud

> **Gate:** before starting Phase 5, write `docs/server-design.md` (API endpoints, auth flow, sync protocol, deployment topology, updated threat model) and **get human approval**. Approved 2026-12-14 (all decisions D1–D12): the API is sync-only (D1), and the steps below follow [docs/server-design.md](docs/server-design.md).

#### Step 5.1 — Server skeleton (`apps/server`)
**Tasks:**
- Fastify + `fastify-type-provider-zod` (using the shared `core` schemas) and `pino` with redaction paths (`req.headers.authorization`, `*.note`, `*.amount_minor`, cookies).
- `@fastify/helmet` (headers from section 6.2), `@fastify/rate-limit`, and CORS limited to the configured origin only.
- `/healthz` and `/readyz` endpoints. Configuration loaded from env vars and validated with Zod at startup (fail fast).
- Central error handler: returns RFC 9457 problem+json with generic messages and never leaks stack traces.
**DoD:** unit tests with `fastify.inject`.

#### Step 5.2 — PostgreSQL and multi-tenancy
**Tasks:** a Drizzle **pg** schema mirroring section 4.1, plus `user_id` on every table and a `server_version BIGINT` (from a sequence). **Composite primary keys `(user_id, id)`** (client-generated ids never collide across users) and same-user foreign keys. Migrations live in `packages/db/migrations/pg/`. **Every query is scoped by `user_id`** through a repository wrapper (`withUser`) that requires the user context, **and Postgres Row-Level Security** (`ENABLE` + `FORCE`, policy on `app.user_id`) is part of this step (D7). Roles: the app connects as `budget_app` (not the owner, no `BYPASSRLS`); migrations run as the owner in a separate one-shot `migrate` service. Server-only tables (users, sessions, auth requests/codes, push idempotency, audit log) as in design §4.2. A schema-parity test checks that SQLite and Postgres columns match.
**DoD:** integration tests against Postgres (Testcontainers or docker-compose). A test proves user A cannot read or modify user B's data (IDOR test for every endpoint). A raw query as `budget_app` without `SET LOCAL app.user_id` returns no rows.

#### Step 5.3 — Authentication (OIDC)
**Tasks:**
- `openid-client`. The server runs the OIDC code + PKCE flow for both clients and validates the IdP's ID token (`iss`, `aud`, `exp`, `nonce`, signature via JWKS).
- **Web:** BFF pattern with **popup sign-in** (D4: a full-page redirect would drop the in-memory database); the server sets an `HttpOnly; Secure; SameSite=Strict` session cookie (`__Host-` prefix), with CSRF protection on state-changing routes.
- **Android (D2):** the server-run flow in the system browser ends with a one-time code (60 s) sent to the app's custom scheme; the app redeems it with its own PKCE verifier for an **opaque session token** (no IdP tokens on the device), stored in the encrypted ledger and sent as a Bearer token.
- **Lock binding (D3):** when sync is turned on the device creates a random secret kept in the encrypted ledger; web requests must carry it (`X-Budget-Device`) next to the cookie, so a session only works while the app is unlocked.
- Session lifetimes (D6, configurable): web idle 30 min / absolute 12 h; Android idle 14 days / absolute 90 days. Logout, account deletion (`DELETE /api/v1/account`, D12), optional `ACCOUNT_ALLOWLIST` of verified e-mail addresses (D11), and an audit log of login/logout/failures (without sensitive data).
- Default self-hosted IdP: **Keycloak** as an optional docker-compose profile (D10). Any OIDC provider works through configuration.
**DoD:** tests for session fixation, CSRF rejection, expired/invalid token rejection, logout invalidation, lock binding (missing or wrong device secret → 401, audited) and Android code redemption (wrong verifier, reused or expired code fail; a deep link with another `state` is ignored).

#### Step 5.4 — Sync
**Tasks:**
- `POST /sync/push`: client changes since the last sync; the server applies last-write-wins by `updated_at` (client times more than 5 minutes ahead of server time are clamped, D9) and assigns `server_version`. Settings are not synced in v1 (D5).
- `GET /sync/pull?since=<server_version>`: returns changed rows, including tombstones.
- Client: `SyncService` with an outbox table and periodic plus manual sync. The repository implementations are unchanged; sync runs underneath them.
- Sync is opt-in; "local only" stays the default mode.
**DoD:** tests for two offline devices editing the same row, delete-vs-edit, idempotent retries, and pagination of large pulls.

#### Step 5.5 — Self-hosted packaging
**Tasks:**
- `docker/Dockerfile`: multi-stage build that serves the web build as static files plus the API, runs as non-root, uses a minimal base image, includes a `HEALTHCHECK`, and has a read-only root filesystem where possible.
- `docker/docker-compose.yml`: `caddy` (automatic HTTPS, security headers, CSP header), `app`, a one-shot `migrate` service (owner role), `postgres` (volume, not exposed publicly) and an optional `keycloak` profile (D10). Secrets come from Docker secrets or `.env` (never committed; provide `.env.example`).
- `docs/self-hosting.md`: install, upgrade, `ACCOUNT_ALLOWLIST`, backup of Postgres (encrypted `pg_dump` cron), and restore.
- CI: Trivy image scan, and an OWASP ZAP baseline scan against `docker compose up`.
**DoD:** `docker compose up` works on a clean machine. ZAP baseline shows no high-risk alerts. Trivy finds no critical vulnerabilities.

#### Step 5.6 — Cloud deployment (optional)
🧑 **HUMAN:** choose the provider (e.g. Azure Container Apps, AWS ECS Fargate, Google Cloud Run, Fly.io, Hetzner) and provide an account.
**Tasks:** infrastructure as code (Terraform/OpenTofu or Bicep): managed Postgres with encryption at rest, automated backups and private networking; a secrets manager; HTTPS only; WAF/rate limiting at the edge; log retention; uptime alerts. A CD pipeline with manual approval for production.
**DoD:** staging deployed. ZAP baseline passes against staging. The runbook is in `docs/operations.md`.

**🏁 Milestone M5:** tag `v1.0.0`.

---

## 8. Inputs the human must provide
| When | What |
|---|---|
| Step 3.2 | Microsoft Entra app registration → client ID |
| Step 3.3 | Google Cloud OAuth client (web) → client ID; later an Android client ID |
| Step 3.4 | Dropbox app (App folder) → app key |
| Step 4.1 | Android Studio + JDK on Windows; the final `appId` |
| Step 4.4 | Android upload keystore |
| Phase 5 gate | Approval of `docs/server-design.md` |
| Step 5.6 | Cloud provider choice and account access |

---

## 9. Progress tracker

> The agent updates this section at the end of every step: tick the box and add `YYYY-MM-DD — note`.
> Status markers: `[ ]` todo, `[x]` done, `⏸` blocked (with reason).

### Phase 0 — Foundation
- [x] 0.1 Repository bootstrap — 2026-10-07 — pnpm 12.10.1 (global pnpm upgraded from 10; pnpm 12 ships as a native binary), Node 24 LTS, turbo 2.11.
- [x] 0.2 Lint, format and boundaries — 2026-10-07 — ESLint 9 + typescript-eslint strict-type-checked; self-test lints one fixture per banned pattern (tooling/lint-rules.test.ts).
- [x] 0.3 Package skeletons — 2026-10-07 — Vite 8, React 19.3, Tailwind 4, shadcn/ui radix-nova; Playwright @smoke under the production CSP.
- [x] 0.4 CI pipeline — 2026-10-07 — ci.yml, codeql.yml, release.yml (SBOM), renovate.json; actions pinned by SHA. CI not executed yet — no remote. actionlint not available locally (Docker daemon off), so it runs as a CI job.

### Phase 1 — Local MVP
- [x] 1.1 Core domain — 2026-10-07 — Zod 4 schemas, exact bigint money via dinero.js/bigint, presets via pure Y/M/D math (TZ Riga/New York projects), passphrase policy; coverage 100% lines / 93.6% branches.
- [x] 1.2 Crypto — 2026-10-07 — Argon2id (hash-wasm, KAT vectors cross-checked with Node crypto.argon2), envelope AES-GCM, vault A/B slots, downgrade guard; 40 tests. Production KDF ≈ 170 ms in Node locally.
- [x] 1.3 Database layer — 2026-10-07 — Drizzle sqlite-proxy over SqlDriver; sqlite-wasm driver for Node + worker; custom migrator; contract suite (63 cases) passes on sqlite-wasm and the in-memory fakes; golden DB test-data/db/schema-v1.sqlite.
- [x] 1.4 Web storage worker — 2026-10-07 — DoD e2e (e2e/specs/storage.spec.ts): create + data, reload + unlock, wrong passphrase generic, OPFS/IDB marker scan clean; plus 14 browser-mode tests (OPFS + IndexedDB fallback, debounce, crash safety).
- [x] 1.5 App shell, onboarding and lock — 2026-10-07 — routes + guards, onboarding (policy, acknowledgement), unlock with progressive delay, auto-lock, settings, theme, i18n; e2e J1/J7/J8/J9/J14 + axe (light/dark) green; no CSP violations.
- [x] 1.6 Categories management — 2026-10-07 — grouped list, create/edit (name, kind, color, icon), move up/down reorder, delete with reassign; component tests + e2e J6 (blocked delete → reassign completed with 1.7).
- [x] 1.7 Transactions CRUD — 2026-10-07 — RHF + Zod form with locale-aware amounts (no floats), currency/date defaults, kind-filtered categories, soft delete + Undo toast; e2e J2/J3/J4, SEC-W01 (note + category name).
- [x] 1.8 Transaction list: sorting and filtering — 2026-10-07 — TanStack Table v9 (manual server-side sorting), filters (kind, categories, presets/custom range, 300 ms debounced note search kept out of the URL), pagination, cards on small screens; e2e J5 + SEC-W04. Perf (browser mode, real worker, 10,000 rows): first page 4.7 ms, sort+search 8.0 ms; UI-level @perf e2e with a 10k CSV import follows in 2.2.
- [x] 1.9 Dashboard — 2026-10-07 — period presets, per-currency income/expense/balance tiles, expenses by category (horizontal bars + table), 12-month income vs expense (validated blue/orange, legend, tooltip, table), recent list; totals unit-tested against independent BigInt sums; e2e J1/J2/J3 dashboard parts + axe light/dark. Recharts is lazy-loaded (107 KB gz chunk).
- [x] 1.10 PWA and offline — 2026-10-08 — vite-plugin-pwa (prompt mode, app-shell precache only, no runtime caching), manifest + generated icons, update prompt; e2e J15 offline, J16 update prompt, CDP installability (no errors), precache content check; route code-splitting: initial JS 136 KB gz (size-limit 250 KB).
- [x] 🏁 M1 tagged `v0.1.0` — 2026-10-08 — local tag (no remote yet).

### Phase 2 — Data portability
- [x] 2.1 CSV export — 2026-10-08 — pure exporter in @budget/core/csv (BOM, CRLF, RFC 4180 quoting, formula escaping incl. after whitespace); export all (Import/Export page) or the current filtered view (Transactions page) via a revoked Blob URL; tests: every dangerous prefix, Unicode, quoting, property-based export→import round trip (40 random ledgers), e2e SEC-W10.
- [x] 2.2 CSV import — 2026-10-08 — Papa Parse streaming in a dedicated worker (size limit before reading, row/field limits while parsing), Zod per-row validation collecting every error, preview (counts, first 50 rows, error CSV download, skip-duplicates / create-categories options), single bulkInsert commit; 16 fixtures in test-data/csv + fuzz; e2e J10, J11, SEC-W11. UI @perf with 10,000 imported rows: first page 173 ms, sort 70 ms.
- [x] 2.3 Encrypted local backup and restore — 2026-10-08 — @budget/backup (BGTB v1: Argon2id fresh salt, header AAD, gzip via CompressionStream with a 200 MB decompression cap, Zod-validated payload); Backup page: download (current passphrase verified), restore replace/merge with confirmation and an automatic pre-restore backup; golden file test-data/backup/v1; e2e J12 + SEC-W09.
- [x] 🏁 M2 tagged `v0.2.0` — 2026-10-08 — local tag (no remote yet).

### Phase 3 — Cloud backup
- [x] 3.1 Provider framework — 2026-10-08 — `BackupProvider` + typed `ProviderError`, registry, Zod-validated listings, retention (default 10, `backupRetention` setting; the just-uploaded file is never pruned), `FakeBackupProvider` + provider contract suite; Backup screen: connect/disconnect, back up now, last backup, remote list with restore (shared RestoreFlow incl. pre-restore copy) and delete; sessions dropped on lock; e2e J13 (fake) + axe; SEC-W18 added.
- [ ] ⏸ 3.2 Microsoft OneDrive — 2026-10-08 — code + automated tests done: Graph adapter (app folder, pagination, simple PUT ≤ 4 MB, upload sessions in 3.125 MiB fragments with retry/416 resume/cancel on failure, downloads via pre-authenticated URL, typed errors, bounded backoff), MSAL 5 popup + PKCE with `memoryStorage`, redirect bridge page at `/auth/callback/microsoft`, CSP origins; 26 MSW adapter tests (incl. contract), 11 session tests, e2e J13 OneDrive through the real MSAL flow against mocked endpoints + SEC-W13. **Blocked on 🧑 HUMAN:** Entra app registration → `VITE_MS_CLIENT_ID` in `apps/web/.env.local`, then the manual test (connect → backup → list → restore → disconnect).
- [ ] ⏸ 3.3 Google Drive — 2026-10-08 — code + automated tests done: Drive v3 adapter on `appDataFolder` (paged listing, multipart ≤ 5 MB, resumable uploads in 4 MiB chunks with status query after an interrupted chunk and cancel on failure, metadata-checked `alt=media` downloads, 403 rate-limit reasons retried like 429), GIS token client (preloaded on the Backup screen so the popup opens from the click; `hasGrantedAllScopes` check; token in memory, expires early by 1 min), CSP origins; 22 MSW adapter tests (incl. contract), 11 session/loader tests, e2e J13 Google + SEC-W13 + denied consent + revoked token. **Blocked on 🧑 HUMAN:** Google OAuth web client → `VITE_GOOGLE_CLIENT_ID`, then the manual test.
- [ ] ⏸ 3.4 Dropbox — 2026-10-08 — code + automated tests done: Dropbox API v2 adapter on the App folder (paged `list_folder`, single-request `upload` with `mode=add`/`strict_conflict`, metadata-checked `download` via `Dropbox-API-Result`, `delete_v2`, 409 `error_summary` mapping), own PKCE popup flow (RFC 7636 vector test, random `state` checked before any code exchange, `token_access_type=online`, minimal scopes, BroadcastChannel redirect page at `/auth/callback/dropbox`), CSP origins; 21 MSW adapter tests (incl. contract), 4 PKCE tests, 12 session/popup tests, e2e J13 Dropbox + SEC-W13 (PKCE verified by the fake token endpoint, forged state rejected) + revoked token. **Blocked on 🧑 HUMAN:** Dropbox app (App folder) → `VITE_DROPBOX_APP_KEY`, then the manual test.
- [x] 3.5 Backup reminders and status — 2026-10-08 — pure scheduling in `@budget/core` (`backupReminder`: off / empty / never / overdue / ok, instants not wall time), settings `backupFrequency` (manual/daily/weekly, default weekly) and `lastBackupAt` (set after every successful cloud upload or file download), Backup status card (last backup, next reminder, frequency), reminder banner on every screen re-evaluated each minute; nothing runs in the background. Unit tests with fake timers, component tests (banner appears at the next tick, cleared by a backup, off for manual, axe), e2e banner check in J13.
- [ ] 🏁 M3 tagged `v0.3.0` — waiting for the manual provider tests of 3.2–3.4 (🧑 HUMAN client ids).

### Phase 4 — Mobile
- [x] 4.1 Capacitor setup — 2026-10-19 — Capacitor 8.5 (`@capacitor/core`, `cli`, `android`, `ios`, `app`), appId `com.astats.budget` (confirmed by the human), `androidScheme: 'https'`, WebView debugging/logging only in debug builds; `PlatformService` (`src/platform/`: `isNative()`, `saveFile`, `onDeepLink`) injected as `services.platform`, every file download now goes through it; deep-link router for `com.astats.budget:/<path>` (exact-path handlers, other links dropped) with the scheme registered on Android and iOS; no service worker on native. Tests: 36 unit (parser, router, web/native platform with mocked Capacitor, config + manifest/Info.plist checks). DoD: `pnpm --filter web build && npx cap sync` OK; debug APK runs on the API 37 emulator — onboarding creates the vault (worker, OPFS, sqlite-wasm, Argon2id under the CSP; no console errors) and an `adb` VIEW intent reaches `appUrlOpen` without navigating. iOS project generated, not built (no Mac).
- [x] 4.2 Native storage driver — 2026-10-19 — `@capacitor-community/sqlite` 8.1 with SQLCipher; `NativeSqlDriver` (`@budget/db/native`) over a structural plugin-connection type (JSON bridge: exact-int bigint params, no blob params, positional rows in column order, plugin begin/commit/rollback); `NativeVault` (`src/storage/native/`) chosen by platform in `createBrowserServices`, loaded on demand (not in the web bundle; initial JS 151.9 KB gz); random 256-bit SQLCipher secret wrapped by the existing `Vault` (Argon2id + AES-GCM) in an unencrypted meta DB, handed to the plugin's Keystore/Keychain store only while unlocked (cleared on lock and after a kill); no UI changes. Tests: contract suite on the driver with plugin semantics in Node (69), 12 vault tests, config/backup-rule checks, shim self-tests. **DoD:** the unchanged contract suite passes on the API 37 emulator against real SQLCipher (`node scripts/native-contract.mjs`: 63/63); manual checklist — `budgetSQLite.db` pulled with `run-as` starts with random bytes (not `SQLite format 3`), the meta DB holds only base64 ciphertext, the secret store is empty after Lock and after a force-stop while unlocked, unlock after restart shows the data, logcat holds no secret. iOS not built (no Mac).
- [x] 4.3 Native integrations — 2026-10-20 — `@capacitor/browser` 8.0.5, `filesystem` 8.1.4, `share` 8.0.3, `@capgo/capacitor-native-biometric` 8.8.1 (the maintained equivalent: unlike `@aparajita/capacitor-biometric-auth`, which only authenticates, it seals a value under a biometric-bound Keystore key). Lock on background with trips for share sheet / file picker / sign-in (`BackgroundLock`: 10 min max, 3 s return grace); `FLAG_SECURE`; exports via cache/exports + share sheet (FileProvider limited to that folder, cleared at launch/each export/lock); biometric unlock behind a Settings toggle (passphrase re-entry to enable, `BIOMETRY_CURRENT_SET`, invalidation turns it off); native OAuth for OneDrive/Google/Dropbox (code + PKCE in Custom Tabs, custom-scheme redirect with `state` check, code redeemed via native HTTP). **Fixed a 4.2 bug:** the SQLite plugin closes every database when the secret is set or cleared, so lock → unlock in one process failed (meta DB connection gone); the meta store now reconnects and the port resyncs the plugin's JS connection list, and the test fake closes connections like the plugin. Initial JS 159.0 KB gz (+7 KB). **MASVS-L1 checklist (Android API 37 emulator, debug build):** STORAGE — biometric copy of the secret is RSA/AES ciphertext in `NativeBiometricSharedPreferences`, exports folder gone after backgrounding, logcat scan (passphrase, codes, tokens, client key) clean, backup off (4.2); CRYPTO — SQLCipher + Argon2id vault unchanged, biometric key per-use CryptoObject; AUTH — background lock → /unlock, fingerprint unlock via BiometricPrompt, cancelled prompt stays locked, second enrolled fingerprint → key invalidated → "turned off" message, passphrase still unlocks, lock → unlock repeatedly OK; NETWORK — no cleartext (targetSdk 36 default, no `usesCleartextTraffic`), token redemption over HTTPS only; PLATFORM — screencap black (FLAG_SECURE), share sheet and picker keep the session, Custom Tab opens for Dropbox, forged `state` deep link rejected with no redemption, closing the browser → "cancelled" and background lock works again, merged manifest exports only the launcher and androidx `ProfileInstallReceiver` (DUMP permission); CODE — release-build items (minify, no debuggable) are Step 4.4. **Not verified:** real provider sign-in (needs the 🧑 HUMAN native client ids / redirect URIs, see `apps/web/.env.example`), MobSF SEC-M07 (no Docker), WebdriverIO smoke (driven over WebView DevTools instead).
- [ ] ⏸ 4.4 Release builds — 2026-10-20 — code and docs done: `docs/mobile-release.md` (version, mobile OAuth registrations, upload keystore + `keystore.properties` outside the repo via `BUDGET_KEYSTORE_PROPERTIES`, Android build/verify, icons); `scripts/sync-native-version.mjs` (web version → Android versionName/versionCode; versionCode = major·10000+minor·100+patch; `--check` runs in the config test), web version set to 0.4.0 (build 400); release build type minified + resource-shrunk + not debuggable with R8 rules for Tink (`-dontwarn javax.annotation.*`) and SQLCipher JNI; `generate-icons.mjs` now also draws the Android launcher (legacy, round, adaptive foreground on #0F766E), and Android splash; Capacitor's template vectors removed; teal `windowSplashScreenBackground`. **Verified with a throwaway test keystore (scratchpad, not kept):** `bundleRelease` → signed AAB (`jarsigner -verify`: jar verified, 8.4 MB), `assembleRelease` → APK v2-signed, versionCode 400 / versionName 0.4.0, no `webview_devtools_remote` socket for the release process; on the API 37 emulator the minified release creates a vault (SQLCipher under R8), locks on background and unlocks, enables biometrics and unlocks with a fingerprint; logcat clean. **Blocked on 🧑 HUMAN:** the real upload keystore (`keytool` command in the doc) to build the store-signed AAB and the mobile OAuth registrations; then TEST_PLAN §8.3 on devices. MobSF (SEC-M07) still to run on the release APK.
- [ ] 🏁 M4 tagged `v0.4.0`

### Phase 5 — Server, self-hosting and cloud
- [x] Gate: `docs/server-design.md` approved — 2026-12-14 — 🧑 HUMAN accepted all 12 decisions (D1–D12) as recommended. Plan edits from design §12 applied to BUILD_PLAN (§2 libraries, §6.1, §6.2, Steps 5.2, 5.3, 5.4, 5.5) and TEST_PLAN (§4.8, §6.2, §10 row 5.2); the SECURITY.md "Server and sync" section follows in Step 5.1. Design open questions Q1–Q3 stay open.
- [x] 5.1 Server skeleton — 2026-12-14 — `apps/server` (`@budget/server`): Fastify 5.12 + `fastify-type-provider-zod` 7, `buildApp()` factory and `server.ts` entry (graceful SIGTERM/SIGINT), bundled by esbuild to `dist/server.mjs` (workspace packages bundled, npm packages external). Env config validated with Zod at startup (`PUBLIC_ORIGIN` https except loopback, `HOST`, `PORT`, `CORS_ORIGINS`, `TRUST_PROXY`, `LOG_LEVEL`; errors name variables, never values; exit 1). JSON-only bodies (415), 64 KB limit (413), RFC 9457 problem+json for every error with a server-generated request id, generic 500s; helmet headers incl. COOP `same-origin-allow-popups`, Permissions-Policy and `no-store`, CSP left to Caddy; rate limit 120/min per IP with `Retry-After`; CORS off unless configured; pino redaction of credential headers and note/amount/token/code fields up to four levels deep, URLs logged without query strings; `/healthz`, `/readyz` (pluggable checks, 503 without details). Tests: 56 `fastify.inject`/unit tests (SEC-S05, S06, S07, S08, S09, S11, proxy trust); coverage 100% lines / 92.6% branches; built bundle smoke-tested (serves, 404 problem, bad config → exit 1). SECURITY.md: server assets, trust boundaries, design §10 threat table and a "Server and sync" section.
- [x] 5.2 PostgreSQL and multi-tenancy — 2026-12-15 — Drizzle pg schema in `packages/db/src/pg/` (`@budget/db/pg`): synced `categories`/`transactions` with composite `(user_id, id)` keys, same-user category FK, `server_version` from one `change_seq`, the SQLite checks plus note/currency checks; server-only `users`, `sessions`, `auth_requests`, `auth_codes`, `sync_pushes`, `audit_log` (design §4.2). Migrations: `0000_init` (drizzle-kit) and hand-written `0001_rls` (`app_user_id()`, `ENABLE`+`FORCE` RLS with per-user policies on categories, transactions, sessions, sync_pushes; `REVOKE` from PUBLIC; `budget_app` gets data access only), bundled into `PG_MIGRATIONS` like SQLite; `migratePg` (advisory lock, one transaction per migration, refuses a newer DB). `PgDatabase.withUser` (one transaction, `app.user_id` and a 5 s `statement_timeout` set locally) is the only way to synced rows; `UserScope` writes (core-schema validated, new version, keeps `created_at`), reads, `changesSince` (version-ordered pages, tombstones), `status`; pg errors mapped to domain errors; `ensureUser` by `(iss, sub)`. Server: `DATABASE_URL` or `PGHOST` + `PGPASSWORD_FILE`, pool, `/readyz` checks the schema version, `migrate` entry (`dist/migrate.mjs`); the build fails if the bundle imports an undeclared package (caught `dinero.js`, `uuid`). Tests: 21 Testcontainers tests on Postgres 18 (project `db-pg`, `pnpm test:server`; RLS/SEC-S16 incl. owner and pooled-connection cases, role privileges, IDOR through the store, round-trips, constraints, paging, readiness, idempotent migrate), schema parity (5), pool tests; an RLS mutation (no FORCE, no policy) fails 5 tests. Smoke on Docker: `/readyz` 503 → migrate as owner → 200; the app role cannot migrate; no password in logs. Full coverage run green (1,171 tests).
- [ ] 5.3 Authentication (OIDC)
- [ ] 5.4 Sync
- [ ] 5.5 Self-hosted packaging
- [ ] 5.6 Cloud deployment
- [ ] 🏁 M5 tagged `v1.0.0`

### Notes / decisions log
- 2026-10-07 — **TypeScript 6.0.3 instead of 7.0.2.** typescript-eslint (required by §2) supports TypeScript `<6.1.0`; TS 7 (native port) is not supported yet. Renovate is capped accordingly.
- 2026-10-07 — **ESLint 9.39 instead of 10.x.** `eslint-plugin-jsx-a11y` peers on ESLint ≤ 9.
- 2026-10-07 — **`dinero.js` 2.0.2 ships `dinero.js/currencies`**; `@dinero.js/currencies` only exists as an alpha and is not used.
- 2026-10-07 — The CSP is injected as a `<meta>` tag in production builds only (Vite dev needs inline HMR code). `frame-ancestors` is left out of the meta CSP because browsers ignore it there and log an error; Caddy sets it in Phase 5 (SEC-W15).
- 2026-10-07 — Root `lint` runs ESLint once over the repo (single flat config, typed linting via projectService); `typecheck`/`build` go through Turborepo; `test` is `vitest run` over root projects (TEST_PLAN §3.4).
- 2026-10-07 — Until MSW arrives with the Phase 3 provider mocks, the web-unit setup stubs `fetch` to reject, so any unmocked network call fails the test.
- 2026-10-07 — Repository interfaces add a `SnapshotRepository` (exportSnapshot/replaceAll/mergeAll) for backup restore, `exportAll({ includeDeleted })` for tombstones, and category helpers (`reassignTransactions`, `reorder`, `countTransactions`, `seedDefaults`). Totals are `bigint` so sums never lose precision.
- 2026-10-07 — Zod 4 `.partial()` keeps `.default()`: `transactionPatchSchema` re-declares `note` without a default so a patch never wipes the note (caught by a unit test).
- 2026-10-07 — The production-KDF timing test enforces ≤ 2 s everywhere but the ≥ 200 ms floor only when `CI` is set: this dev machine derives in ~170 ms, below the floor that TEST_PLAN §2.5 defines for CI hardware.
- 2026-10-07 — Vault AAD split: the DEK is wrapped with AAD = magic|version|kdf|salt (stable across saves), the data with AAD = every header byte incl. generation and wrapped DEK. `changePassphrase` writes both slots so the old passphrase cannot open the older slot.
- 2026-10-07 — `SqlDriver.export()` returns `Promise<Uint8Array>` (the worker driver is async) and the driver adds `values()` (positional rows for Drizzle sqlite-proxy). Transactions receive a tx-scoped executor; drivers serialize all calls with a mutex so a transaction never interleaves with other statements.
- 2026-10-07 — Note search uses `instr(lower(note), lower(?)) > 0`: literal (no LIKE wildcards to escape), case-insensitive for ASCII like SQLite `lower()`; the in-memory fakes mirror that exactly.
- 2026-10-07 — pnpm 12 blocks dependency install scripts by default; `pnpm-workspace.yaml` allow-lists only `esbuild` (needed by drizzle-kit).
- 2026-10-07 — Zod 4 JIT disabled (`z.config({ jitless: true })` in core) because its `new Function` probe triggers a CSP violation without `unsafe-eval`.
- 2026-10-07 — Radix modal primitives (Dialog/Select/DropdownMenu) inject `<style>` tags via react-remove-scroll, which `style-src 'self'` blocks. The UI uses native `<select>`/`<dialog>` and checkbox inputs instead; shadcn is used for Button/Input/Card/Alert/Table etc.
- 2026-10-07 — Explicit user saves call `vault.flush()` so a save is durable before the tab can close; the worker's 500 ms debounce still coalesces bursts inside an action (found by J9 reloading right after a save).
- 2026-10-07 — E2E runs with 2 workers: with more parallel headless Chromium instances, localhost requests stall on this Windows machine (reproduced with plain fetch() from a static page, no app code). The guard observes requests instead of intercepting them (`route` interception added more flakiness). If the storage worker fails to load, vault calls now fail fast and the app shows a generic error instead of loading forever.
- 2026-10-07 — Coverage runs all Vitest projects including browser mode (Vitest collects no coverage when `--project` filters are used). `db.worker.ts` is excluded from coverage because v8 browser coverage does not instrument worker realms; its behaviour is covered by `db.worker.browser.test.ts`.
- 2026-10-07 — Field error messages always reserve their line: on blur validation an appearing message shifted the Save button under the pointer and swallowed the click (found by e2e; invisible in jsdom). The transaction editor does not cache single rows (`gcTime: 0`) so a background refetch never remounts the form mid-interaction.
- 2026-10-07 — List filter state lives in React state mirrored to the URL (the router's setSearchParams is async and its updater sees the render-time params), so quick successive filter changes never overwrite each other; the URL is adopted on load/back-forward. The unlock guard keeps the query string so filters survive lock and reload.
- 2026-10-07 — Chart colors: dataviz reference slots 1–2 (#2a78d6/#eb6834 light, #3987e5/#d95926 dark) pass the palette validator (CVD ΔE ≥ 24.7, contrast ≥ 3:1) on the card surfaces. Category colors are user data, so the category chart uses one hue and shows each category's color only as a swatch next to its name.
- 2026-10-08 — Lighthouse ≥ 12 has no PWA category; installability is asserted in e2e via CDP `Page.getInstallabilityErrors`. `lighthouserc.json` (perf/a11y/best-practices budgets) runs via `pnpm lhci` in the nightly pipeline. J16 simulates a new deployment by registering `/sw.js?next-version` because Playwright cannot route the browser's own service-worker update fetch.
- 2026-10-08 — CSV escaping is bijective: export prefixes `'` to cells starting (after whitespace) with `= + - @ TAB CR` *and* to cells already starting with `'`; import removes exactly one leading `'`, so export → import reproduces every note and category name exactly.
- 2026-10-08 — Import commit: new categories are created first, then all rows go in one `bulkInsert` transaction; if that fails, the categories created by the import are soft-deleted again, so a failed import leaves nothing visible. Rows with unknown categories are only imported after the user ticks “Create missing categories”.
- 2026-10-08 — The pre-restore backup is encrypted with the passphrase entered for the restore (the app never holds the vault passphrase), saved next to the vault as `pre-restore.bgtb` and offered for download after the restore. Backup key derivation runs on the main thread (one Argon2id per explicit action, with a busy indicator).
- 2026-10-08 — SECURITY.md: the threat model, cryptography summary and CSP sections planned for Steps 1.2/1.5 had not actually been written (scripted edits silently missed after Prettier re-wrapped the file). They were completed in the Step 2.3 commit.

- 2026-10-08 — **E2E runs against `vite build --mode e2e`** (`apps/web/dist-e2e`). The only difference from production is the e2e hook (`src/app/e2e-hooks.ts`: an in-memory fake cloud provider on `window.__E2E_HOOKS__`), loaded behind `import.meta.env.MODE === 'e2e'` (TEST_PLAN rule 5). `pnpm build` + verify-build prove the marker is absent from `dist/`; ESLint bans `@budget/backup/testing` outside that module.
- 2026-10-08 — `backupRetention` is a new settings key with a Zod default, so vaults and backups written before it still validate; golden-file tests compare against their frozen JSON with later-added defaults applied. The Settings form now picks its fields explicitly (with `omit`, saving preferences would have reset retention to the default).
- 2026-10-08 — Provider sessions (tokens) are memory-only and `ProviderRegistry.disconnectAll()` runs on every lock, so after unlock (or reload) the user reconnects. The "last backup" in 3.1 is read from the provider listing; 3.5 adds a persisted last-successful-backup time.

- 2026-10-08 — **OneDrive sign-in (MSAL 5.25).** MSAL 5 returns popup responses through a redirect bridge page (`@azure/msal-browser/redirect-bridge`, BroadcastChannel), so `/auth/callback/microsoft` is a second Vite entry (`auth/callback/microsoft/index.html`) that never loads the app. A small Vite plugin serves it at the exact registered URI (no trailing slash) in dev and preview, and the service worker's navigation fallback skips `/auth/`. Phase 5's Caddy config must route that path to the same file. MSAL is loaded on first connect, so it is not in the initial bundle (initial JS 152.7 KB gz; the provider wiring added ~16 KB).
- 2026-10-08 — CSP `connect-src` gains `login.microsoftonline.com`, `graph.microsoft.com`, `*.1drv.com` and `*.sharepoint.com` (the last two serve Graph's pre-authenticated upload/download URLs for personal and business accounts). The e2e build (`apps/web/.env.e2e`, committed, fake client id) enables OneDrive against `page.route` mocks.
- 2026-10-08 — msw 3 renamed `onUnhandledRequest` to `onUnhandledFrame`; the adapter tests use `'error'`. The web-unit setup keeps stubbing `fetch` to reject (no adapter runs there).

- 2026-10-08 — **Google Drive auth verified against Google's docs (token model, GIS reference, CSP guide):** the GIS token client issues browser-only access tokens with no client secret, as the plan expected. That model has no authorization code, so SEC-W13's PKCE/state checks apply to OneDrive and Dropbox; for Google the e2e test asserts the client id and the single `drive.appdata` scope, and that the token never reaches storage. CSP follows Google's documented list for GIS (`script-src …/gsi/client`, `style-src …/gsi/style`, `connect-src`/`frame-src …/gsi/`) plus `www.googleapis.com`. GIS is the only third-party script; it is injected only while the Backup screen shows Google Drive (the plan's exception to "no third-party assets at runtime").
- 2026-10-08 — Resumable chunk PUTs (Drive) are not blindly retried: after a network error or 5xx the adapter backs off and asks the session for its committed range (`Content-Range: bytes */total` → 308 + `Range`), at most 3 consecutive failures. The 308 responses are read with `redirect: 'follow'` (a 308 without `Location` is not a redirect); every other provider request uses `redirect: 'error'`.
- 2026-10-08 — E2E: an automatic `cloud` fixture installs the Microsoft and Google fakes in every test, so no test can reach a real provider (the e2e build enables all configured providers).

- 2026-10-08 — **Dropbox uploads are single requests.** Backups are capped at 100 MB (`MAX_BACKUP_FILE_BYTES`), below Dropbox's 150 MB limit for `/2/files/upload`, and a single request is atomic (no partial file after a drop), so upload sessions are not used. Checked live: Dropbox's CORS allows `Dropbox-API-Arg` and exposes `Dropbox-API-Result`; the token endpoint answers CORS for any origin.
- 2026-10-08 — The Dropbox popup flow detects a closed popup by polling `popup.closed` (1.5 s grace for a late redirect message, 10-minute timeout). Dropbox currently sends COOP only as `Report-Only`; if it ever enforces COOP, `popup.closed` could read true early and sign-in would report "cancelled" — revisit then (MSAL handles this itself for Microsoft).

- 2026-10-08 — Backup reminders default to **weekly**, and a ledger with data but no backup at all shows the reminder at once (losing an unbacked local-only ledger is the main data-loss risk). `lastBackupAt` is a settings key, so it travels inside backups: after a *replace* restore it shows the time stored in that backup, which can make the reminder appear early — harmless, and the next backup corrects it.

- 2026-10-19 — **Native file saving arrives in 4.3.** On Android/iOS `platform.saveFile` rejects (`PlatformUnsupportedError`, shown as the generic error) until Step 4.3 adds `@capacitor/filesystem` + `@capacitor/share`; a Blob download does nothing in the WebView. On native the persistent-storage warning still shows: it disappears when Step 4.2 replaces the storage worker with `NativeSqlDriver`.
- 2026-10-19 — Gradle needs JDK 21–24 (Capacitor 8 targets Java 21; Gradle 8.14.3 cannot run on JDK 25, which Android Studio bundles as its JBR). This machine builds with `JAVA_HOME=~/.jdks/openjdk-22.0.2`; in Android Studio set Settings → Build Tools → Gradle → Gradle JDK to a JDK 21–24. A broken `big-integer` store entry (empty folder) made `cap add` fail until it was reinstalled.
- 2026-10-19 — App links are untrusted input (any app can send `com.astats.budget:` intents). Links that arrive while no handler waits (cold start) are dropped; the OAuth flows of 4.3 register their callback path before opening the browser and still validate `state`.
- 2026-10-19 — **Supply-chain settings (CI Semgrep pnpm/Renovate rules).** `pnpm-workspace.yaml` sets `minimumReleaseAge: 10080` (7 days), `blockExoticSubdeps: true` and `trustPolicy: no-downgrade` with `trustPolicyIgnoreAfter: 43200` (30 days: releases older than npm provenance, e.g. semver@6.3.1, would otherwise fail as downgrades); Renovate waits 7 days too. Overrides pin `xcode>uuid` 11.1.1 (GHSA-w5hq-g745-h8pq) and `@esbuild-kit/core-utils>esbuild` 0.25.12 (GHSA-67mh-4wv8-2f99); `drizzle-kit generate` and `cap sync` verified. `osv-scanner.toml` ignores braces GHSA-vfj7-8cjw-p6xm until 2027-01-19 (no fix exists; dev-only via the shadcn CLI). The launcher activity carries a `nosemgrep` for the exported-activity rule; a unit test asserts it is the only exported component.
- 2026-10-19 — **Native key handling deviates slightly from the plan's wording** (secret "stored in Keychain/Keystore"): the SQLCipher secret is in the plugin's Keystore/Keychain store only while unlocked; at rest it is wrapped by the passphrase (same `Vault` envelope as the web), so the passphrase gates the secret cryptographically, not only in app logic. The plugin keeps one global secret for all databases and `setEncryptionSecret` stores it before checking every database (it throws if one cannot be opened), so the vault clears the secret on any failure.
- 2026-10-19 — Capacitor's native logging is off (`loggingBehavior: 'none'`): in debug builds it logged plugin-call arguments, including the SQLCipher secret, to logcat. The on-device contract run reads results over the WebView DevTools socket instead. `pm clear` crashes on the API 37 emulator image, and the emulator once wedged after it (cold boot fixed it); the script uninstalls the app instead.
- 2026-10-19 — Android backup is off (`allowBackup=false`, data-extraction rules exclude every domain), as the SQLite plugin requires: a restored `EncryptedSharedPreferences` file cannot be decrypted without the original Keystore key.
- 2026-10-20 — **Native sign-in never uses the WebView**: MSAL popups and GIS do not work there, and Microsoft rejects code redemption with an `Origin` header from non-SPA clients (AADSTS9002326), so tokens are redeemed with `CapacitorHttp` (global fetch patching stays off). The same Entra app and Dropbox app key serve web and mobile (extra redirect URIs); Google needs a separate Android client (`VITE_GOOGLE_ANDROID_CLIENT_ID`).
- 2026-10-20 — `@capacitor/filesystem` 8 declares `kotlin { jvmToolchain(21) }`, so Gradle needs an installed JDK 21 (JDK 22 or Android Studio's JBR 25 do not satisfy the toolchain). This machine builds with `JAVA_HOME=C:Program FilesEclipse Adoptiumjdk-21.0.12.101-hotspot`.
- 2026-10-20 — Android does not report every way out of the sign-in browser (Chrome's first-run screen is not a Custom Tab, so `browserFinished` never fires); the auth browser treats the app's `resume` as "closed" too, with the 1.5 s grace letting a real redirect win. Without it, a cancelled sign-in kept the background lock suspended for up to 10 minutes.
- 2026-10-19 — A 4.1 build's web (OPFS) vault on a device is not migrated to native storage; the app was never released, so nothing to carry over.

- 2026-10-20 — **iOS removed from scope (human decision).** The product ships as the web PWA and an Android app; iPhone users use the PWA in Safari (the WebKit / mobile-safari Playwright projects and the PWA icons stay). Removed: `apps/web/ios` (never built, no Mac), `@capacitor/ios`, the iOS settings in `capacitor.config.ts`, the `ios` platform id, the Google iOS OAuth client (`VITE_GOOGLE_IOS_CLIENT_ID`) and the per-scheme deep-link handlers it needed, the iOS privacy cover, and the iOS parts of the version-sync and icon scripts and of the docs. A config test fails if `apps/web/ios` or iOS Capacitor settings come back. Earlier tracker entries keep their original wording.

- 2026-12-14 — **Server config defaults (5.1).** `HOST` defaults to `127.0.0.1` (the compose file sets `0.0.0.0` in 5.5) and `TRUST_PROXY` to empty (no proxy trusted) rather than the design's "the caddy address", which only exists inside compose; 5.5 sets it there. `DATABASE_URL` and the OIDC variables join the schema in Steps 5.2 and 5.3, when something uses them. `/api/v1/info` arrives with sync (5.4), since it reports schema versions.
- 2026-12-14 — Pino redaction wildcards match one level each, so a header logged inside a plain `headers` object and fields four levels deep were initially not redacted; the SEC-S09 test caught both. The path list now covers `headers[...]`, `*.headers[...]` and fields up to four levels.

- 2026-12-15 — **Postgres integration tests run in their own Vitest project `db-pg`** (Testcontainers, `postgres:18-alpine`), excluded from `pnpm test` so unit tests run without Docker; `pnpm test:server` runs them with the server project, and CI's coverage run (all projects) includes them. The global setup creates `budget_owner` and `budget_app` and migrates as the owner, as production will.
- 2026-12-15 — The RLS policy reads `NULLIF(current_setting('app.user_id', true), '')::uuid`: after a transaction that used `set_config(..., true)` ends, the setting reads as an empty string, not NULL, and `''::uuid` would error. With NULLIF a pooled connection without a user sees no rows (tested). The 5.2 store is deliberately a plain put (validate, store, new version); last-write-wins, clamping and the cross-row rules (design §7.4, §7.8) are Step 5.4.
- 2026-12-15 — ESLint flat config replaces (does not merge) `no-restricted-imports` options, so each boundary rule silently dropped the base ban on test builders; the 5.1 `apps/server` rule had lost the `@budget/backup/testing` ban. `restrictImports` now always appends the base pattern, and the lint self-test covers the server, core and pg code. New rule: `apps/web` may not import `@budget/db/pg`, `pg` or `@budget/server`. pnpm install scripts of `ssh2`, `cpu-features` and `protobufjs` (Testcontainers, dev-only) are explicitly denied.

### Open questions
- 2026-10-20 — In the release WebView, `uiautomator dump` showed the typed passphrase in clear text for an `<input type="password">` node (`password="true"`): Chromium exposes the value to accessibility. Check during SEC-M09 whether ordinary accessibility services (not only shell UiAutomation) can read it, and whether Android's "show passwords" setting changes that.
- 2026-10-20 — TEST_PLAN L7 plans a WebdriverIO + Appium mobile smoke; Steps 4.1–4.3 were verified by driving the debug build over the WebView DevTools socket and `adb` instead. Decide whether to add the WebdriverIO suite (nightly) or record the DevTools approach as the plan.
- 2026-10-20 — Google discourages custom-URI-scheme redirects for Android OAuth clients (disabled by default since 2023) in favour of its native Identity SDK. Native Google Drive sign-in uses the plan's custom-scheme flow and needs "Enable custom URI scheme" on the Android client; revisit if Google removes the option.
- ~~Step 1.4 DoD item 4 Playwright check~~ — resolved 2026-10-07: added in e2e/specs/storage.spec.ts (Step 1.6), 1.4 ticked.
- ~~2026-10-19 — e2e `dashboard › @a11y the dashboard with charts` fails in dark mode (color-contrast 1.1:1: #0a0a0a text on #171717 on a recent-transaction category name, `.truncate.font-medium`).~~ — resolved 2026-10-19: not a hard-coded color. The reduced-motion rule set `transition-duration: 0.01ms` on every element, and `transition-property` defaults to `all`, so on a theme switch the inherited text color transitioned level by level down the card → list → link tree and axe read the light value. Transitions are now `0s` under reduced motion (animations keep 0.01ms for `animationend`).
