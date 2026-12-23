# CrewFlow

Field-service management for small plumbing, electrical, AC repair and maintenance businesses. CrewFlow keeps customers, jobs, technicians, schedules, estimates, invoices and payments in one private workspace for each business.

Built with React 19, Vite, Hono on a Cloudflare Worker, D1 (SQLite) and optional R2 file storage. Styling is plain CSS in `src/styles.css`; the Plus Jakarta Sans font is bundled locally.

## Run it

```sh
bun install
bun run dev          # http://127.0.0.1:5173
bun run typecheck    # TypeScript check
bun run build        # dist/client (static assets) + dist/study/index.js (Worker)
```

The database schema is created automatically on the first API request (`ensureSchema` in `src/worker/db.ts`). Local dev data is stored under `.wrangler/state/v3`. Delete `.wrangler/state/v3/d1` to start from an empty local database.

## First use

1. Open the app and choose **Create a business account**. Enter the business name, your name, email, password, business type, country, currency and time zone.
2. A new workspace is created with **clearly marked sample data**: 5 customers, 4 technicians (one inactive), 12 jobs, 5 estimates, 5 invoices and 3 payments. Every sample row has `is_demo = 1`, shows a **Demo** badge, and the workspace shows a sample-data banner.
3. Go to **Settings → Sample data** to see the sample Manager and Technician login accounts, to clear all sample records, or to load them again. Sample password: `DemoPass123!`. Sample accounts only exist while sample data is loaded.
4. Create your real customers, technicians, jobs and invoices. Use **Settings → Sample data → Clear sample data** before real work; real records are kept and sample reload is refused once real jobs, estimates or invoices exist.

## Roles

| Area | Owner | Manager | Technician |
| --- | --- | --- | --- |
| Dashboard, jobs, calendar | Yes | Yes | Own assigned jobs only |
| Customers, job assignments, schedules, estimates and invoices | Yes | Yes | No |
| Technician profiles (edit skills, availability, contact details) | Yes | Yes | No |
| Add technician logins, reset passwords, activate/deactivate accounts | Yes | No | No |
| View team management information in Settings | Yes | No | No |
| Business, job and invoice settings, sample data | Yes | Read-only | No |
| Update own assigned job status, notes, photos | Yes | Yes | Yes |
| Record business expenses and view financial summary | Yes | Yes | No |
| Configure technician earnings and record technician payouts | Yes | No | No |
| View own earnings dashboard (read-only) | No | No | Yes |

Permissions are enforced by the Worker for every API request, not only in the interface. Every business-owned table has `business_id`, and every query filters by the signed-in user's business. Technicians only receive jobs assigned to their technician profile and never receive internal notes or financial records.

## Main workflows

- **Job workflow:** create customer → create job and assign an active technician → technician signs in → sees only assigned jobs → adds notes and changes status → owner/manager sees the new status, note, activity entry and notification.
- **Estimate to payment:** create estimate with line items → mark **Approved** → **Convert to invoice** (creates a Draft invoice linked to the estimate) → mark **Sent** → record partial or full payments → invoice status and dashboard pending balance update from real payment records.
- **Scheduling:** create a technician, assign several jobs, open Calendar (Month, Week, Day) → overlapping bookings for the same technician return a conflict warning (`409 schedule_conflict`), with an explicit **Save anyway** option. Inactive technicians cannot be assigned new jobs.
- **Invoicing limits:** invoice totals are recalculated on the server. Draft invoices and sample (Demo) invoices cannot take payments. Paid invoices become read-only and cannot be deleted. Only recorded payments change the paid amount or outstanding balance; CrewFlow does not charge cards or bank accounts.
- **Team access:** only the business owner can add technician logins, reset another user's password, activate or deactivate team members, and view the team list in Settings. Managers can still assign technicians to jobs and edit technician profile details.
- **Team invitations:** the owner can use **Invite Team Member** on Settings → Team & permissions to email a Manager or Technician a secure one-time link. Links expire after 72 hours, only a token hash is stored, and the invitee sets their own password on the public acceptance page. Resending creates a new token and invalidates the old link; cancelling revokes the link. Invitations cannot grant Owner access, are scoped to the owner's business, and notify the owner in CrewFlow and the activity log after acceptance. Existing accounts in the same business can accept with their existing password without a duplicate account.
- **Pricing breakdown:** job and estimate forms capture service charges, labour charges, parts/material costs, additional charges, custom line items, discounts and tax. The server recalculates subtotal, tax and total customer price in integer cents. Technicians cannot change customer prices.
- **Technician earnings and payouts:** the owner sets each technician's rule (fixed per completed job, percentage of labour charges, or custom amount). Earnings are created on the server when a job is completed and linked to the job and invoice. Technicians see a read-only Earnings page. Owners select unpaid earnings and record partial or full payouts (Cash, UPI or Bank Transfer) as separate transactions with overpayment and duplicate protection.
- **Expenses and financial summary:** owners and managers record expenses with category, date, payment method, description and optional receipt. The dashboard financial summary separates invoiced revenue from collected cash and shows outstanding balances, technician earnings, technician payouts, expenses and operating balance (collected payments minus recorded expenses and payouts).
- **Customer payment links:** staff can create an expiring link on a sent invoice. The public page shows only the business name, invoice number, amount due and status. Online card payment uses Stripe Checkout only when server keys are configured; webhook signatures and payment status are checked on the server before an invoice is marked paid.

## Configuration

`wrangler.jsonc` defines the Worker bindings:

- `DB` — D1 database (required for all API routes; schema is created automatically).
- `FILES` — R2 bucket for business logos and job photos (optional; when absent the UI explains that storage is not attached).
- `APP_ORIGIN` — optional additional allowed origin for same-origin checks on mutations. Requests with a different `Origin` are refused.
- `RESEND_API_KEY`, `INVITE_FROM_EMAIL` (verified sender, for example `CrewFlow <invites@yourdomain.com>`) and `RESET_FROM_EMAIL` — Resend settings for team invitation and password reset emails. Invitations require both `RESEND_API_KEY` and a sender (`INVITE_FROM_EMAIL` or `RESET_FROM_EMAIL`); without them the API returns `503 email_not_configured` and no invitation is created. `RESEND_API_BASE_URL` is an optional override used only for local email tests (default `https://api.resend.com`).
- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` — optional server-side Stripe settings for online customer payments. Without them, payment links show a clear notice and the online checkout endpoint returns `503 gateway_not_configured`. Configure a Stripe webhook to `/api/public/stripe/webhook` for `checkout.session.completed`.

### Password reset

- On localhost (`127.0.0.1` / `localhost`) without `RESEND_API_KEY`, the forgot-password screen shows the one-time reset link directly. The link expires in 30 minutes and works once.
- With `RESEND_API_KEY` set, CrewFlow emails the link through Resend (`RESET_FROM_EMAIL` sets the sender; default `CrewFlow <onboarding@resend.dev>`).
- Without a key on a non-local domain, the API returns a clear message that reset email is not set up, and the owner can reset manager/technician passwords from **Settings → Team & permissions** or the technician profile.

### Storage and exports

- Logo upload (PNG/JPEG/WebP up to 2 MB) and job photos (PNG/JPEG/WebP/GIF up to 5 MB, 20 per job) require the `FILES` R2 binding.
- **Printable invoice / PDF:** open an invoice and choose **Print / PDF**. The dedicated print page uses the browser's print dialog, where you can print or save as PDF. There is no server-side PDF generator.
- **Reports CSV:** built in the browser from the report on screen. Reports distinguish invoiced revenue (issued invoices excluding drafts and cancelled) from payments actually collected (payment dates in range), and show outstanding and overdue balances.

## Build and deploy

```sh
bun run build
```

`deploy.json` points at `dist/study/index.js` (Worker module) and `dist/client` (static assets), with SPA routing. The Worker name `study` and binding names are preserved from the original project configuration. No live deployment is performed by this repository.

## Optional API smoke test

With the dev server running on `http://127.0.0.1:5173`:

```sh
node scripts/smoke.mjs
```

It creates temporary workspaces, runs 500 checks across authentication, roles, business isolation, sample data, workflows A–D, estimates, invoices, payments, reports, settings, uploads, pricing breakdowns, technician earnings, payouts, expenses, financial summaries, payment links and team invitations, and then clears the sample data in those workspaces. Do not point it at a production database.

To test the emailed invitation flow locally without a real Resend account, start the mock email server and point the dev server at it with `.dev.vars`:

```sh
node scripts/mock-resend.mjs
# .dev.vars
# RESEND_API_KEY=re_local_test_key
# INVITE_FROM_EMAIL="CrewFlow <invites@crewflow.test>"
# RESEND_API_BASE_URL=http://127.0.0.1:8799
```

With that configuration the smoke run checks invitation emails, token handling, revocation, expiry, resends, failure handling and acceptance. Without it, the run checks the clear `email_not_configured` error.

## Known limits

- Manual payments are records of money already received. Online card payments require the Stripe server keys above and a configured webhook; they are not active until those keys are set.
- Email delivery for team invitations and password reset needs `RESEND_API_KEY` and a verified sender. Without them, invitations return a clear configuration error and no invitation is created; password reset falls back to the localhost link or owner-driven resets.
- Existing CrewFlow accounts belong to one business. An invitation for an email that already has an account in another business is rejected to prevent cross-business membership. Deactivated members of the same business can be re-invited and accept with their existing password.
- Job statuses are fixed workflow states; priorities and invoice numbering are configurable.
- Changing the sign-in email is not supported in the Account section.
- Subscription billing for CrewFlow itself is not included.
