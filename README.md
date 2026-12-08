# OmniStaff

OmniStaff is a multi-tenant workforce operations and leave-management application built with the Next.js 16 App Router, PostgreSQL (Neon), Prisma 7, Auth.js v5, Inngest, Zod, Tailwind CSS v4, TanStack Table, and Resend/React Email.

This repository is a security-conscious project foundation rather than a production-certified HR system. Core tenant isolation, role-based workflows, and security headers are implemented, and the remaining hardening items noted below should be completed before storing live employee data.

## Core Functionality

- **Company registration & platform verification:** Public registration at `/register` (`POST /api/registrations`) creates a company tenant in `PENDING_VERIFICATION` state alongside its initial `COMPANY_ADMIN` account. Platform admins review, approve, reject, suspend, or reactivate tenants at `/admin`.
- **Credential authentication & account lockout:** Auth.js v5 with the Prisma adapter, email/password credentials verified with Argon2id, configurable JWT session lifetimes (`SESSION_MAX_AGE`, `SESSION_UPDATE_AGE`), and login-attempt tracking with temporary lockout (5 failed attempts trigger a 3-minute lockout).
- **Membership-backed multi-tenancy:** The `omni_tenant` cookie acts strictly as a tenant selector. Server routes and pages resolve `requireTenantContext()` against active `TenantMembership` and `Tenant` records in PostgreSQL.
- **Role-based invitations & account governance:**
  - Company Admins can invite `EMPLOYEE`, `REPORTING_MANAGER`, and `HR_MANAGER` users; HR Managers can invite or revoke `EMPLOYEE` and `REPORTING_MANAGER` invitations (`/company/invitations`).
  - Invitations expire after 7 days, store only a SHA-256 token hash in the database, and require the invitee to authenticate with the invited email address before transactional acceptance at `/invite/accept`.
  - Company Admins can approve or reject pending membership requests and revoke existing member accounts (disabling membership, deactivating linked employee records, and revoking pending invitations) at `/company/access-requests`.
- **Employee directory & company setup:** Tenant-scoped employee records (`/employees`, `GET|POST /api/employees`) rendered with TanStack Table, plus company configuration (`/company/setup`) for company name, time zone, currency, work week, default approval mode, notice period, and probation period.
- **Versioned leave policies & holiday calendars:** Leave types and effective-dated `LeavePolicyVersion` records (`/company/leave-policies`) supporting `FIXED_ENTITLEMENT`, `ACCRUAL`, and `MANUAL` accounting, negative/unpaid fallback flags, partial days, working-day vs. calendar-day counting, carry-forward limits, notice periods, consecutive-day caps, probation rules, and tenant holiday calendars.
- **Leave requests & approval workflow:**
  - Leave day calculations respect the tenant work week and holiday calendar and enforce notice, consecutive-day, and probation rules.
  - Pending requests do not deduct leave balances. Approvals and rejections run inside serializable transactions with idempotent `LeaveTransaction` ledger entries and `AuditEvent` records.
  - Role-based routing prevents self-approval: employee requests go through Reporting Manager endorsement before HR Manager approval (with HR-only insufficient-balance exception approval), Reporting Manager requests go to HR Managers, and HR Manager requests go to Company Admins.
- **Background jobs, emails & on-screen reporting:** Inngest functions handle leave submission notifications (via Resend + React Email) and mark pending leave requests as `NEEDS_REVIEW` when a new policy version is created. `/reports` provides an on-screen leave summary without export endpoints.

## Technology Stack

- **Framework:** Next.js 16 (App Router), React 19, TypeScript
- **Database & ORM:** PostgreSQL (Neon), Prisma 7 (`@prisma/adapter-pg`, `pg`)
- **Authentication:** Auth.js v5 (`next-auth` v5 beta), `@auth/prisma-adapter`, `argon2`
- **Validation:** Zod v4
- **UI & Tables:** Tailwind CSS v4, TanStack Table v8, Lucide React
- **Background Jobs:** Inngest
- **Email:** Resend, React Email

## Setup Instructions

### Prerequisites

- **Node.js:** `>=20.9.0` (see `engines.node` in [package.json](package.json))
- **PostgreSQL database:** A Neon project or local/hosted PostgreSQL instance
- **Optional:** Inngest Dev Server (or hosted Inngest keys) for background jobs
- **Optional:** Resend API key and verified sender domain (`EMAIL_FROM`) for outbound emails

### 1. Install dependencies

```bash
npm install
```

### 2. Configure `.env` (`.env.example` template)

Create a `.env` file in the repository root using the template below (`.env` and `.env.example` are listed in [.gitignore](.gitignore) so credentials are never committed):

```dotenv
# --- Database (PostgreSQL / Neon) ---
# Pooled connection string used by the application runtime (src/lib/db/prisma.ts)
DATABASE_URL="postgresql://USER:PASSWORD@POOLER_HOST/omnistaff?sslmode=require"
# Direct (non-pooled) connection string used by Prisma CLI for migrations (prisma.config.ts)
DIRECT_URL="postgresql://USER:PASSWORD@DIRECT_HOST/omnistaff?sslmode=require"
# Optional max connections in the pg pool (defaults to 10)
PG_POOL_MAX=10

# --- Authentication (Auth.js v5) ---
# Generate with: npx auth secret  OR  openssl rand -base64 32
AUTH_SECRET="replace-with-32-plus-byte-random-secret"
# Canonical base URL used by Auth.js, invitation links, and /sitemap.xml
AUTH_URL="http://localhost:3000"
# Optional JWT session lifetime and refresh interval (in seconds)
SESSION_MAX_AGE=28800
SESSION_UPDATE_AGE=900

# --- Background Jobs (Inngest) ---
# Leave empty in local development when using Inngest Dev Server; required in production
INNGEST_EVENT_KEY=""
INNGEST_SIGNING_KEY=""

# --- Email (Resend) ---
# Optional locally: when unset, emails are skipped and invitation URLs are logged/returned in API responses
RESEND_API_KEY=""
EMAIL_FROM="OmniStaff <noreply@yourdomain.com>"

# --- Build / Deployment ---
# Set to "true" when building the standalone Docker image
NEXT_OUTPUT_STANDALONE="false"
```

> **Note:** [src/auth.ts](src/auth.ts) currently configures email/password `Credentials` authentication only (OAuth providers are not wired). [src/lib/url.ts](src/lib/url.ts) checks `AUTH_URL`, then `NEXTAUTH_URL`, `NEXT_PUBLIC_APP_URL`, `VERCEL_PROJECT_PRODUCTION_URL`, and `VERCEL_URL` before falling back to request headers or `http://localhost:3000`.

### 3. Initialize the database

Generate the Prisma client and apply migrations:

```bash
npm run db:generate
npm run db:migrate
```

### 4. Start the development server

```bash
npm run dev
```

Open `http://localhost:3000`. To run background jobs locally (leave submission notices and pending-request policy recalculation), start the Inngest Dev Server in a separate terminal and point it at:

```text
http://localhost:3000/api/inngest
```

### 5. Verify setup

- Health check: `GET http://localhost:3000/api/health` returns `200` with `{"status":"ok","database":"connected",...}` (`503` if PostgreSQL is unreachable).
- Static checks:
  ```bash
  npm run typecheck
  npm run lint
  npm run build
  ```

## Database

### Connection & Pooling

- **Schema & config:** [prisma/schema.prisma](prisma/schema.prisma) defines the PostgreSQL data model, and [prisma.config.ts](prisma.config.ts) loads `.env` and uses `DIRECT_URL` (falling back to `DATABASE_URL`) for Prisma CLI migrations.
- **Runtime adapter:** [src/lib/db/prisma.ts](src/lib/db/prisma.ts) connects via `@prisma/adapter-pg` and `pg`, lazily initializes the client on first access (so builds without runtime secrets succeed), defaults the pool to `10` connections (`PG_POOL_MAX`), and includes a DNS fallback (`1.1.1.1`, `8.8.8.8`) when local DNS resolution fails.

### Migrations & Commands

Existing migrations in `prisma/migrations/` cover the initial schema (`20261015093924_init`), password hashes (`20261015140752_add_password_hash`), and login lockout fields (`20261025165100_add_login_lockout`).

```bash
npm run db:generate  # Regenerate Prisma Client after editing prisma/schema.prisma
npm run db:migrate   # Create/apply migrations in local development (prisma migrate dev)
npm run db:deploy    # Apply committed migrations in staging/production (prisma migrate deploy)
npm run db:studio    # Open Prisma Studio to inspect or edit records
```

> Do not use `prisma db push` as a production migration strategy. Review migrations and deploy them with `npm run db:deploy`.

### Schema Overview

- **Identity & tenancy:** `User`, `Account`, `Session`, `VerificationToken`, `Tenant`, `TenantMembership` (`PLATFORM_ADMIN`, `COMPANY_ADMIN`, `HR_MANAGER`, `REPORTING_MANAGER`, `EMPLOYEE`).
- **Directory & onboarding:** `Department`, `Employee`, `EmployeeInvitation` (7-day expiry, SHA-256 `tokenHash`).
- **Leave & ledger:** `LeaveType`, `LeavePolicyVersion`, `LeaveRequest`, `ApprovalDecision`, `LeaveTransaction` (idempotent balance ledger), `TenantHoliday`.
- **Observability:** `AuditEvent`, `OutboxEvent`.

### Row-Level Security (RLS)

[docs/sql/tenant-rls-example.sql](docs/sql/tenant-rls-example.sql) provides a defense-in-depth PostgreSQL RLS template for core tenant-scoped tables (`Department`, `Employee`, `LeaveType`, `LeavePolicyVersion`, `LeaveRequest`, `LeaveTransaction`, `ApprovalDecision`, `EmployeeInvitation`, and `TenantHoliday`). Before enabling RLS in production:

1. Set `app.tenant_id` transaction-locally for every tenant-scoped database transaction (including background jobs).
2. Define dedicated policies for `AuditEvent`, `OutboxEvent`, and `TenantMembership` (which allow `NULL` `tenantId` or cross-tenant memberships).
3. Connect with a database role that does not own the protected tables and does not have `BYPASSRLS`.
4. Test cross-tenant isolation across interactive routes, admin flows, and Inngest workers.

## Configuration

### Environment Variables Reference

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string used at runtime |
| `DIRECT_URL` | Recommended | `DATABASE_URL` | Direct PostgreSQL URL used by `prisma.config.ts` for migrations |
| `PG_POOL_MAX` | No | `10` | Maximum `pg` connection pool size |
| `AUTH_SECRET` | Yes | — | Auth.js v5 signing/encryption secret |
| `AUTH_URL` | Recommended | Request origin / `http://localhost:3000` | Canonical application URL for Auth.js, invite links, and sitemap |
| `NEXTAUTH_URL` | No | — | Secondary fallback URL if `AUTH_URL` is unset |
| `NEXT_PUBLIC_APP_URL` | No | — | Tertiary fallback URL if `AUTH_URL` and `NEXTAUTH_URL` are unset |
| `SESSION_MAX_AGE` | No | `28800` | JWT session max age in seconds (8 hours) |
| `SESSION_UPDATE_AGE` | No | `900` | JWT session refresh interval in seconds (15 minutes) |
| `INNGEST_EVENT_KEY` | Production | — | Inngest event key (`src/inngest/client.ts`) |
| `INNGEST_SIGNING_KEY` | Production | — | Inngest webhook signing key for `/api/inngest` |
| `RESEND_API_KEY` | No | — | Resend API key; when omitted, email delivery is skipped gracefully |
| `EMAIL_FROM` | No | — | Verified sender address (e.g. `OmniStaff <noreply@yourdomain.com>`) |
| `NEXT_OUTPUT_STANDALONE` | Docker | `false` | Enables Next.js `output: "standalone"` in `next.config.ts` |

### Application & Domain Configuration

- **Authentication & lockout ([src/auth.ts](src/auth.ts), [src/lib/auth/login-limiter.ts](src/lib/auth/login-limiter.ts)):** Passwords require 12–128 characters on registration and are hashed with Argon2id. After `5` failed login attempts, the account is locked for `3` minutes (`180` seconds); failed-attempt counters reset after `15` minutes of inactivity or upon successful sign-in.
- **Company settings (`/company/setup`, `PUT /api/company/settings`):** Company Admins configure `name`, `timezone`, 3-letter `currency`, `workWeekDays` (array of ISO weekdays `1`–`7`), `approvalMode` (`MANAGER`, `HR`, `MANAGER_THEN_HR`, `CONFIGURABLE`), `minimumNoticeDays` (`0`–`365`), `probationPeriodMonths` (`0`–`24`), and `allowPartialDays`. HR Managers have read-only access to this page.
- **Leave types, policies & holidays (`/company/leave-policies`):**
  - Leave types define `name`, `code`, `paid`, `requiresApproval`, and `active`.
  - Policy versions are immutable and effective-dated (`effectiveFrom`, `effectiveTo`) with `accountingMethod` (`FIXED_ENTITLEMENT`, `ACCRUAL`, `MANUAL`), `annualEntitlement`, `accrualPerMonth`, `allowNegative`, `allowUnpaid`, `allowPartialDays`, and `config` (`countingMode`: `WORKING_DAYS` | `CALENDAR_DAYS`, `carryForwardAllowed`, `carryForwardLimit`, `carryForwardExpiryMonths`, `minimumNoticeDays`, `maxConsecutiveDays`, `approvalMode`, `probationRestricted`, `notes`).
  - Company holidays (`GET|POST|DELETE /api/company/holidays`) are stored per tenant date and excluded from working-day leave calculations.
- **Security headers & CSP ([src/proxy.ts](src/proxy.ts), [next.config.ts](next.config.ts)):** Page responses receive a per-request nonce and strict Content Security Policy (`strict-dynamic`, `frame-ancestors 'none'`). API routes under `/api/*` receive `default-src 'none'` CSP, and all responses include `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Strict-Transport-Security`.

## Test Data

This repository does **not** include an automated `prisma/seed.ts` script. To populate realistic multi-tenant test data locally, follow this workflow:

1. **Create a Platform Admin user (for tenant verification):**
   - Register a user through `/register` (or create a user via `POST /api/registrations`), or promote an existing `User` row using `npm run db:studio` or SQL:
     ```sql
     UPDATE "User" SET "isPlatformAdmin" = true WHERE email = 'platform-admin@example.com';
     ```
2. **Register a test company:**
   - Visit `/register` and submit a company name, slug (e.g., `acme-corp`), admin name, email, and 12+ character password.
   - The tenant starts in `PENDING_VERIFICATION` state.
3. **Verify the test company:**
   - Sign in at `/signin` as the platform admin, open `/admin`, and approve the pending company so its status becomes `ACTIVE`.
4. **Configure company defaults and leave policies:**
   - Sign in as the Company Admin, open `/company/setup` to set time zone, currency, and work week, then open `/company/leave-policies` to add:
     - At least one `LeaveType` (e.g., `Annual Leave`, code `ANNUAL`).
     - An active `LeavePolicyVersion` (e.g., `FIXED_ENTITLEMENT`, `20` days annual entitlement, `effectiveFrom` at the start of the current year).
     - Optional `TenantHoliday` dates.
5. **Create test employees and approvers:**
   - Open `/company/invitations` and invite test users for `REPORTING_MANAGER`, `HR_MANAGER`, and `EMPLOYEE`.
   - When `RESEND_API_KEY` is not configured, copy the returned `/invite/accept?token=...` link directly from the invitations UI or API response, open it in an incognito/private browser window, create the account password, sign in, and accept the invitation.
   - Alternatively, use `POST /api/employees` (as Company Admin or HR Manager) to add unlinked employee records to the directory.
6. **Exercise leave & reporting flows:**
   - Sign in as the `EMPLOYEE` and submit a leave request on `/leave`.
   - Sign in as the `REPORTING_MANAGER` to endorse the request, then as the `HR_MANAGER` to issue final approval (which posts a `LeaveTransaction` entry).
   - View the aggregated status totals on `/reports`.

## Routes Overview

### Application Pages

- `/` — Landing page
- `/signin` — Email/password sign-in
- `/register` — Public company registration
- `/invite/accept` — Invitation acceptance and invited-user account setup
- `/dashboard` — Role-aware workspace home and tenant selector
- `/employees` — Tenant-scoped employee directory
- `/leave` — Leave request submission, balance view, and approval queue
- `/reports` — On-screen leave request status summary
- `/company/setup` — Company profile and leave defaults (editable by Company Admin, read-only for HR Manager)
- `/company/invitations` — Send and revoke employee/manager invitations
- `/company/access-requests` — Approve/reject pending access requests and revoke member accounts
- `/company/leave-policies` — Manage leave types, versioned policies, and company holidays
- `/admin` — Platform-admin tenant verification and status management

### Key API Endpoints

- `GET /api/health` — Database connectivity health check (`200` when reachable, `503` when unavailable)
- `POST /api/registrations` — Public company registration
- `POST /api/auth/register` — Invited-user credential registration
- `GET|POST /api/employees` — Tenant-scoped employee directory
- `GET|POST /api/leave-requests` — Tenant-scoped leave requests
- `POST /api/leave-requests/:id/decisions` — Approve, reject, or HR-exception-approve leave requests
- `GET|POST /api/leave-types` & `GET|POST /api/leave-policies` — Leave type and policy version management
- `GET|PUT /api/company/settings` — Tenant company settings
- `GET|POST|DELETE /api/company/holidays` — Tenant holiday calendar
- `GET|POST /api/company/invitations`, `DELETE /api/company/invitations/:id`, `POST /api/company/invitations/accept` — Invitation lifecycle
- `GET /api/company/access-requests` & `POST /api/company/access-requests/:id` — Access request review
- `GET /api/company/members` & `POST /api/company/members/:id/revoke` — Member directory and revocation
- `GET /api/admin/tenants` & `POST /api/admin/tenants/:id/verify` — Platform-admin tenant administration
- `/api/inngest` — Inngest function handler

## Platform-Admin Bootstrap & Deployment

### Platform-Admin Bootstrap

There is no public endpoint for granting platform-admin privileges ([src/lib/auth/platform-admin.ts](src/lib/auth/platform-admin.ts)). Bootstrap the first platform administrator through a trusted database operation by setting `User.isPlatformAdmin = true` on the intended account.

### Docker (Standalone Next.js)

The included [Dockerfile](Dockerfile) builds a non-root standalone Next.js image (`NEXT_OUTPUT_STANDALONE=true`) with a built-in `HEALTHCHECK` against `/api/health`:

```bash
docker build -t omnistaff .
docker run -p 3000:3000 --env-file .env omnistaff
```

Before deploying new application versions, run:

```bash
npm run db:deploy
```

### Additional Architecture Notes

See [docs/architecture.md](docs/architecture.md) for leave approval invariants and known starter gaps.
