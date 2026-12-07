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

## Prerequisites

- Node.js `>=20.9.0`
- A PostgreSQL database (such as a Neon project)
- Optional: Inngest Dev Server or hosted Inngest keys for background functions
- Optional: Resend API key and verified sender address (`EMAIL_FROM`) for outbound emails

## Getting Started

### 1. Configure environment variables

Create a `.env` file in the repository root and configure the required variables:

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (pooled URL for runtime queries) |
| `DIRECT_URL` | Recommended | Direct PostgreSQL URL used by `prisma.config.ts` for migrations |
| `AUTH_SECRET` | Yes | Secret used by Auth.js v5 (generate with `npx auth secret` or `openssl rand -base64 32`) |
| `AUTH_URL` | Recommended | Canonical application URL (e.g. `http://localhost:3000` locally, `https://...` in production) |
| `NEXTAUTH_URL` | Optional | Fallback canonical URL if `AUTH_URL` is not set |
| `NEXT_PUBLIC_APP_URL` | Optional | Public base URL fallback for links and sitemaps |
| `SESSION_MAX_AGE` | Optional | JWT session max age in seconds (defaults to `28800` / 8 hours) |
| `SESSION_UPDATE_AGE` | Optional | Session refresh interval in seconds (defaults to `900` / 15 minutes) |
| `PG_POOL_MAX` | Optional | Maximum PostgreSQL connection pool size |
| `INNGEST_EVENT_KEY` | Optional | Inngest event key for background jobs |
| `INNGEST_SIGNING_KEY` | Optional | Inngest signing key for production webhook verification |
| `RESEND_API_KEY` | Optional | Resend API key for invitation and leave notification emails |
| `EMAIL_FROM` | Optional | Verified sender address (e.g. `OmniStaff <noreply@yourdomain.com>`) |

> Never commit `.env` or real credentials to source control.

### 2. Install dependencies and initialize the database

```bash
npm install
npm run db:generate
npm run db:migrate
npm run dev
```

To run background jobs locally, start the Inngest Dev Server in a separate terminal and point it to:

```text
http://localhost:3000/api/inngest
```

### 3. Project scripts

```bash
npm run dev          # Start Next.js development server
npm run build        # Generate Prisma client and build Next.js (--webpack)
npm run start        # Start production server
npm run lint         # Run ESLint
npm run typecheck    # Run TypeScript type checking (tsc --noEmit)
npm run db:generate  # Generate Prisma client
npm run db:migrate   # Run Prisma migrations in development
npm run db:deploy    # Apply pending migrations in production
npm run db:studio    # Open Prisma Studio
```

> Do not use `prisma db push` as a production migration strategy. Review and apply migrations via `npm run db:deploy`.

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

## Security Architecture & Database Isolation

- **CSP & HTTP headers:** [src/proxy.ts](src/proxy.ts) attaches a per-request nonce and strict Content Security Policy (`strict-dynamic`, `frame-ancestors 'none'`) to page responses, while [next.config.ts](next.config.ts) sets `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS, and a strict `default-src 'none'` CSP on `/api/*`.
- **Server-side authorization:** Platform-admin checks verify `User.isPlatformAdmin` on the server ([src/lib/auth/platform-admin.ts](src/lib/auth/platform-admin.ts)), and tenant routes enforce database-backed role and status checks via `requireTenantContext()`.
- **Row-Level Security (RLS) template:** [docs/sql/tenant-rls-example.sql](docs/sql/tenant-rls-example.sql) provides a defense-in-depth PostgreSQL RLS template for core tenant-scoped tables (`Department`, `Employee`, `LeaveType`, `LeavePolicyVersion`, `LeaveRequest`, `LeaveTransaction`, `ApprovalDecision`, `EmployeeInvitation`, and `TenantHoliday`). Before enabling RLS in production:
  1. Set `app.tenant_id` transaction-locally for every tenant-scoped database transaction (including background jobs).
  2. Define dedicated policies for `AuditEvent`, `OutboxEvent`, and `TenantMembership`.
  3. Connect with a database role that does not own the protected tables and does not have `BYPASSRLS`.
  4. Test cross-tenant isolation across interactive routes, admin flows, and Inngest workers.
- **Additional architecture notes:** See [docs/architecture.md](docs/architecture.md) for leave approval invariants and known starter gaps.

## Platform-Admin Bootstrap

There is no public endpoint for granting platform-admin privileges. Bootstrap the first platform administrator through a trusted database operation by setting `User.isPlatformAdmin = true` on the intended account.

## Deployment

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
