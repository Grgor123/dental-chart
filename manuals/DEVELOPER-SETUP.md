# Developer setup — platform and new clinics

Written for: a developer who sets up this app on a new Supabase project (e.g.
production) and adds clinics to it. As of 2026-12-08. CLAUDE.md is the full
reference; this file is the checklist.

The app is one multi-tenant installation: one Supabase project, one frontend,
many clinics (`practices`), each isolated by Row Level Security. Setting up
the platform (Part A) is done once; adding a clinic (Part B) is repeated per
clinic.

Never put the service-role key, the database password, FURS certificates or
any other secret into git, chat, or Cloudflare environment variables.

## What runs where

| Piece | Where | Notes |
| --- | --- | --- |
| Staff app (React + Vite) | Cloudflare Pages, auto-deploy from `main` | Env vars: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `NODE_VERSION=22` |
| Database, Auth, Storage, Edge Functions | Supabase, EU (Frankfurt), Pro plan | `supabase/schema.sql` = whole schema |
| Patient-facing pages (booking, questionnaire, consent, confirm, unsubscribe …) | GitHub Pages, `main` / `docs/` | Find the project through `docs/backend.js` |
| Email (sending, bounces, replies) | Amazon SES + SNS + S3, eu-central-1 | One AWS account for all clinics |
| SMS | Lertify (sending); SMS Gateway for Android on the business phone (replies) | |
| Fiscal verification | FURS (mutual TLS from Edge Functions) | Certificate per issuer, uploaded in the app |
| Anti-bot on online booking | Cloudflare Turnstile | |
| X-ray helper | `docs/imaging-helper/PrevzemSlik.exe` (built by `tools/imaging-helper/build.ps1`) | Runs on the clinic's X-ray PC |

## Part A — platform setup (once per Supabase project)

### A1. Supabase project

1. Create the project in region **eu-central-1 (Frankfurt)**, Pro plan (daily
   backups, no pausing). Note the project ref, URL, anon key, service-role key.
2. Database → Extensions: make sure **vault**, **pg_cron** and **pg_net** are
   available (schema.sql creates pg_cron / pg_net; enable vault if needed).
3. SQL editor: run `supabase/schema.sql` in one go. It contains every migration
   through 083 (tables, RLS, triggers, functions, cron jobs, storage buckets,
   Realtime publication). Do not run the `migrations/` folder on a new project.
4. SQL editor, the two Vault secrets (never committed):
   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
   select vault.create_secret('<service-role key>', 'edge_function_service_role_key');
   ```
   Triggers and cron jobs call Edge Functions through these. Set them before
   the first patient is saved.
5. Check the cron jobs exist: `select jobname, schedule from cron.job;` —
   expect the reminder, reminder-email, post-visit, recall, reminder-report,
   material-expiry, FURS retry (`*/10`) and webhook delivery (`*/5`) jobs.

### A2. Auth settings

Authentication → URL Configuration:
- Site URL: the app's address (e.g. `https://dental-chart.pages.dev`).
- Redirect URLs: `https://<app host>/**` and `http://localhost:5181/**`.

Authentication → Providers / Sign In: **turn off "Allow new users to sign up"**.
Clinics are created by the developer (Part B); staff join by invitation.

### A3. Edge Function secrets

Set in the developer's own terminal (`npx supabase secrets set --yes NAME=value …`,
linked to the project with `npx supabase link --project-ref <ref>`).
`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided
by Supabase automatically.

| Secret | Purpose |
| --- | --- |
| `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | IAM user allowed `ses:SendEmail`, `ses:SendRawEmail` on the domain identity AND its configuration set; `s3:GetObject`, `s3:DeleteObject` on the replies bucket |
| `SES_REGION` | `eu-central-1` |
| `SES_SENDER_ADDRESS` | Shared sending address, e.g. `obvestila@<product domain>` |
| `REPLY_DOMAIN` | Subdomain receiving patient email replies, e.g. `odgovori.<product domain>` |
| `SES_INBOUND_TOPIC_ARN` | SNS topic ARN of the inbound-reply rule |
| `SES_BOUNCE_TOPIC_ARN` | SNS topic ARN of the Bounce / Complaint events — the bounce webhook accepts only this topic (default: the first project's topic, so a new project must set it) |
| `LERTIFY_API_KEY`, `LERTIFY_SENDER` | SMS sending |
| `SMS_WEBHOOK_SIGNING_KEY` | Signing key from the SMS Gateway app (Settings → Webhooks) |
| `SMS_INBOUND_PRACTICE_ID` | The one practice whose patients' SMS replies are kept (one sender number per installation today) |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile widget (hostnames: the GitHub Pages host + `localhost`) |
| `APP_URL` | Staff app address, used in invitation / password links (default `https://dental-chart.pages.dev`) |
| `PUBLIC_PAGES_URL` | Optional: host of the patient pages if not `https://grgor123.github.io/dental-chart` |
| `FURS_ENV` | `test` or `production` |
| `FURS_SOFTWARE_SUPPLIER_TAX_NUMBER` | Tax number of the software supplier |
| `FURS_CERT_PEM_B64`, `FURS_KEY_PEM_B64`, `FURS_CERT_SUBJECT`, `FURS_CERT_ISSUER`, `FURS_CERT_SERIAL`, `FURS_TAX_NUMBER` | Fallback certificate for a practice's default issuer only. New clinics upload their .p12 in the app instead (Izdajatelji → Davčno potrjevanje); leave these unset unless needed |

### A4. Deploy the Edge Functions

All functions in `supabase/functions/` (folders starting with `_` are shared code):

```bash
# called by a signed-in user, a trigger or cron — JWT verification ON
for f in deliver-webhooks email-template-preview fiscalize-invoice furs-certificate \
  furs-register-premise practice-users request-marketing-consent request-password-reset \
  request-sms-consent send-aftercare-email send-appointment-change-email \
  send-appointment-confirmation-email send-appointment-reminder-emails \
  send-appointment-reminders send-health-questionnaire send-invoice-email \
  send-material-expiry send-patient-consent send-patient-message send-post-visit-emails \
  send-recall-emails send-reminder-report send-treatment-plan; do
  npx supabase functions deploy $f --yes
done

# public: patient pages, webhooks from AWS / Lertify / the SMS phone, devices, API
for f in appointment-confirm email-unsubscribe health-questionnaire imaging-device \
  lertify-delivery-webhook marketing-consent-confirm online-booking patient-consent \
  patient-image-upload public-api ses-bounce-webhook ses-inbound-email sms-consent-confirm \
  sms-inbound treatment-plan; do
  npx supabase functions deploy $f --no-verify-jwt --yes
done
```

A public function deployed without `--no-verify-jwt` answers 401 to patients
and webhooks; a private one deployed with it is open to anyone. Check the list
against CLAUDE.md when functions are added.

### A5. Amazon SES / SNS / S3 (eu-central-1)

1. **Sending domain**: verify the product domain in SES (3 DKIM CNAMEs), with
   production access (sandbox removed — account-wide, once).
2. **Configuration set** (the identity's default) with Bounce + Complaint event
   publishing → SNS topic (set its ARN as `SES_BOUNCE_TOPIC_ARN`) → HTTPS subscription to
   `https://<ref>.supabase.co/functions/v1/ses-bounce-webhook` (auto-confirmed).
3. **Replies**: MX record `odgovori.<product domain>` →
   `10 inbound-smtp.eu-central-1.amazonaws.com` (on that subdomain only);
   SNS topic for inbound mail; S3 bucket (created from the SES rule screen);
   SES receipt rule set (active) with recipient `odgovori.<product domain>`,
   spam / virus scanning on, action "Deliver to S3 bucket" + the topic;
   HTTPS subscription of the topic to `…/functions/v1/ses-inbound-email`.
4. Set `SES_*` and `REPLY_DOMAIN` secrets (A3).

### A6. SMS

1. Lertify account → `LERTIFY_API_KEY`, `LERTIFY_SENDER` (a real number, so
   patients can reply to it).
2. Delivery reports: point Lertify's callback at
   `…/functions/v1/lertify-delivery-webhook`.
3. Replies: on the business phone with the sender number, install **SMS Gateway
   for Android** (GitHub release APK, local server mode), allow SMS permission,
   unrestricted battery, Start Service. From a PC on the same Wi-Fi register
   the webhook: POST `http://<phone IP>:8080/webhooks` with
   `{"id":"ordinacija-sms","url":"https://<ref>.supabase.co/functions/v1/sms-inbound","event":"sms:received"}`
   (Basic auth from the app). Set `SMS_WEBHOOK_SIGNING_KEY` and
   `SMS_INBOUND_PRACTICE_ID`. Details: CLAUDE.md → "Hand-written messages and
   replies".

### A7. Frontend (Cloudflare Pages)

1. Connect the GitHub repo, branch `main`, framework preset **None**, build
   `npm run build`, output `dist`.
2. Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`,
   `NODE_VERSION=22`. Nothing else.
3. Security headers come from `public/_headers` (no change needed).
4. Custom domain (optional): add it in Pages, then to Supabase Redirect URLs
   and the `APP_URL` secret.

### A8. Patient pages (GitHub Pages)

1. Repo Settings → Pages → Deploy from branch → `main` / `/docs`.
2. Add the project ref to `ALLOWED_PROJECTS` in `docs/backend.js` (the first
   entry is the default for old links), commit, push to `main`.

### A9. Data and checks

1. ZZZS catalogue: `$env:SUPABASE_SERVICE_ROLE_KEY="…"; node scripts/sync-zzzs.mjs`
   (set `VITE_SUPABASE_URL` to the project too; `--dry-run` needs no key).
2. Tenant isolation: create two throwaway clinics (Part B), then run
   `scripts/verify-tenant-isolation.mjs` with `ACCOUNT1_EMAIL`,
   `ACCOUNT1_PASSWORD`, `ACCOUNT2_EMAIL`, `ACCOUNT2_PASSWORD` set. Every check
   must pass before real patient data goes in.
3. End-to-end: book an appointment for a test patient with your own email and
   phone; the confirmation email arrives, the SMS consent request arrives.

## Part B — adding a clinic

1. **Create the owner's login**: Supabase → Authentication → Add user (email +
   temporary password), or the Admin API with
   `user_metadata: { practice_name: "<name>" }`. The trigger
   `handle_new_user_practice()` creates the practice and makes the user its
   owner.
2. **Name the practice** (Add user in the dashboard sets no metadata, so it is
   called "New practice"):
   ```sql
   update practices set name = '<Clinic name>'
   where id = (select practice_id from practice_members m join auth.users u on u.id = m.user_id
               where u.email = '<owner email>');
   ```
3. **Password**: send the owner a password reset from the login screen
   ("Pozabljeno geslo?") instead of sharing the temporary password.
4. **The clinic completes setup** in the app — see the clinic manual
   "Priročnik za vzpostavitev ordinacije" (issuers, FURS certificate + premise,
   team, hours, users, price list, email texts, consents, online booking,
   materials, imaging, phone).
5. **Reply address**: the owner sets it on the E-pošta page; until then patient
   replies to automatic emails go nowhere.
6. **Existing patients**: no import screen yet — import from the clinic's file
   with a one-off script (service role, `practice_id` set explicitly).
7. **SMS replies** work only for the practice in `SMS_INBOUND_PRACTICE_ID`
   (one sender phone per installation today).
8. **Own sending domain** (optional): `scripts/provision-practice-domain.mjs`
   creates the SES identity and prints the DKIM records for the clinic's DNS.

## Before the second clinic

- Move the shared sending address and the reply domain to a neutral product
  domain (not one clinic's domain): verify it in SES, MX for
  `odgovori.<product domain>`, add the recipient to the receipt rule, change
  `SES_SENDER_ADDRESS` and `REPLY_DOMAIN`.
- SMS texts and the default marketing-consent wording still name the first
  clinic — check before another clinic sends SMS.
- Every issuer must upload its own FURS certificate; never rely on the
  fallback secrets for another clinic.

## Updating a running installation

1. Develop on `dev`, test on localhost against the development project.
2. New migration: run it in the development project's SQL editor, then in
   production's; bake it into `supabase/schema.sql`.
3. Deploy changed functions to both projects (same flags as A4).
4. Release: merge / push `dev` to `main` — Cloudflare and GitHub Pages deploy
   automatically. Installed phone apps load the new version only after they
   are closed and reopened.
