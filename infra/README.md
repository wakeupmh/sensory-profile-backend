# `infra/` — AWS Terraform Infrastructure (Lambda + S3/CloudFront + Secrets)

Terraform `>= 1.10` (`aws ~> 5.0`, `us-east-1`) for deploying `sensory-profile-backend` and `sensory-profile-front` on AWS wired to Supabase Postgres & Supabase Auth.

## Architecture

- **State (`infra/bootstrap/`)**: Private, versioned, SSE-S3 encrypted bucket `sensory-profile-tfstate-<account_id>` with Terraform `use_lockfile = true`.
- **Storage (`storage.tf`)**: Private S3 bucket `sensory-profile-documents-<account_id>` with public access block, SSE-S3, CORS (`GET`, `PUT`, `HEAD`) restricted to CloudFront `FRONTEND_URL`, and lifecycle expiration (`exports/` 1 day, `voice-notes/` 7 days).
- **Secrets (`secrets.tf`)**: AWS SSM Parameter Store Standard `SecureString` parameters (`$0/mo`) under `/${var.name}/*` for `DATABASE_URL`, `SUPABASE_URL`, `CRON_SECRET`, and optional `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `EMAIL_FROM_ADDRESS`, `DB_SSL_CA`, `SENTRY_DSN`, and `alarm-email` (zero hardcoded credentials).
- **Backend Compute (`apprunner.tf`, `iam.tf`)**: ECR repository `sensory-profile-backend` + AWS Lambda container function (`aws-lambda-adapter`, port `3000`, HTTPS Function URL, `ignore_changes = [image_uri]`) with least-privilege execution role (`s3:*` on documents bucket, `bedrock:InvokeModel*` on `anthropic.*`, `amazon.nova-*` & inference profiles, `transcribe:*` incl. live streaming dictation, `ses:Send*`, `ssm:GetParameter*`, `kms:Decrypt` via SSM). Optional `bedrock_smart_forms_extract_model_id` overrides only Smart Forms extraction without changing `BEDROCK_MODEL_ID` — because it is not a secret, change its `default` in `infra/variables.tf` via PR so it persists across applies.
- **Alarms (`alarms.tf`)**: CloudWatch metric alarms (Free Tier) for Lambda `Errors > 0`, `Url5xxCount > 0`, `Throttles > 0`, and p95 `Duration >= 85%` of timeout, with optional SNS email subscription via `TF_VAR_alarm_email` (persisted in SSM `/<name>/alarm-email` and reloaded automatically by `infra/tf.sh`, never committed to the public repo).
- **Frontend Hosting (`frontend.tf`)**: Private S3 bucket `sensory-profile-front-<account_id>` + CloudFront distribution with OAC, SPA error mappings (`403`/`404` -> `/index.html` HTTP 200), `Managed-CachingDisabled` on `/`, `/index.html`, `/sw.js`, `/manifest.webmanifest`, `Managed-CachingOptimized` on `/assets/*`, and Response Headers Policy matching `vercel.json` CSP & security headers.
- **Optional RDS (`rds.tf`)**: Disabled by default (`provision_rds = false`). When enabled, provisions a 2-AZ VPC, `db.t4g.micro` PostgreSQL 16 RDS instance, and Lambda VPC config.

## Running Terraform safely (`infra/tf.sh`)

Because secrets live in AWS SSM Parameter Store rather than a local `terraform.tfvars`, running bare `terraform -chdir=infra apply` without `TF_VAR_*` will attempt to destroy the SSM parameters, the SES SMTP user, and any SNS alarm subscription. Use the wrapper instead:

```bash
AWS_PROFILE=personal ./infra/tf.sh plan
AWS_PROFILE=personal ./infra/tf.sh apply
```

`infra/tf.sh` preloads any existing `/sensory-profile/*` secrets from SSM into `TF_VAR_*` strictly in memory (never writing secrets to disk and never printing values), while still respecting any `TF_VAR_*` you pass explicitly.

To enable alarm emails without putting your address in this public repository, pass it once:

```bash
TF_VAR_alarm_email="you@example.com" AWS_PROFILE=personal ./infra/tf.sh apply
```

Terraform stores it in SSM `/sensory-profile/alarm-email`, and subsequent `./infra/tf.sh` runs reload it automatically. To switch `bedrock_smart_forms_extract_model_id` (not a secret), update its `default` in `infra/variables.tf` via PR and then run `./infra/tf.sh apply`.

## Database SSL & Supabase Pooler Notes

- Lambda egress is IPv4-only: use the **Supabase Session Pooler** (`aws-0-<region>.pooler.supabase.com:5432`) in `DATABASE_URL` — **not** direct IPv6 `db.<ref>.supabase.co` and **not** Transaction Pooler `:6543` (which breaks `src/migrate.ts` `pg_advisory_lock`).
- The backend container trusts Mozilla CAs + the AWS RDS global CA bundle (`NODE_EXTRA_CA_CERTS=/etc/ssl/certs/aws-rds-global-bundle.pem`). For Supabase projects presenting `Supabase Root 2021 CA`, pass the downloaded `prod-ca-2021.crt` PEM via `TF_VAR_db_ssl_ca` (`DB_SSL_CA`).

## Deployment Sequence

1. **Bootstrap S3 state bucket** (one-time):
   ```bash
   terraform -chdir=infra/bootstrap init
   AWS_PROFILE=personal terraform -chdir=infra/bootstrap apply
   terraform -chdir=infra/bootstrap output -raw backend_override_tf > infra/backend_override.tf
   terraform -chdir=infra init -migrate-state
   ```
2. **Provision base infra & CloudFront URL first** (`enable_backend = false` before first ECR push):
   ```bash
   AWS_PROFILE=personal terraform -chdir=infra apply -var="enable_backend=false"
   ```
3. **Build & push `linux/amd64` backend image to ECR**:
   ```bash
   AWS_PROFILE=personal ./infra/deploy-backend.sh
   ```
4. **Enable Lambda backend with live secrets**:
   ```bash
   AWS_PROFILE=personal ./infra/tf.sh apply
   ```
5. **Build & deploy frontend to S3 + CloudFront**:
   (`deploy-frontend.sh` auto-probes sibling `sensory-profile-front` worktrees/checkouts; set `FRONTEND_DIR` explicitly if located elsewhere):
   ```bash
   AWS_PROFILE=personal \
   FRONTEND_DIR=/path/to/sensory-profile-front \
   VITE_SUPABASE_URL="https://<ref>.supabase.co" \
   VITE_SUPABASE_ANON_KEY="<anon-key>" \
   ./infra/deploy-frontend.sh
   ```
6. **Verify live deployment**:
   ```bash
   FRONTEND_URL="$(AWS_PROFILE=personal terraform -chdir=infra output -raw cloudfront_url)" \
   BACKEND_URL="$(AWS_PROFILE=personal terraform -chdir=infra output -raw backend_url)" \
   VITE_SUPABASE_URL="https://<ref>.supabase.co" \
   VITE_SUPABASE_ANON_KEY="<anon-key>" \
   node scripts/verify-e2e.mjs
   ```

## Scheduled reminders (EventBridge)

`scheduler.tf` calls the backend every minute (`/api/system/reminder-digest/timed`) and at 11:00 UTC (`/api/system/reminder-digest`), sending `CRON_SECRET` as `X-Cron-Secret`. Without it, reminders with a time never fire: the GitHub workflow only covers the daily digest, hours late. Apply after the backend that has the `/timed` route is deployed.

## Supabase Auth email (SES SMTP)

Without custom SMTP, Supabase Auth only delivers to members of the project team, a few emails per hour, so sign-up confirmations never reach real users. With `email_from_address` set, `ses_smtp.tf` creates an IAM user that can only send raw email through SES as that sender, plus its SMTP password.

1. `terraform apply`
2. In Supabase > Authentication > Emails > SMTP Settings, enable custom SMTP:
   - Host: `terraform output -raw supabase_smtp_host`, port `587`
   - Username: `terraform output -raw supabase_smtp_username`
   - Password: `terraform output -raw supabase_smtp_password`
   - Sender email: the same address as `email_from_address` (verified in SES)
3. If the SES account is still in the sandbox, it only delivers to verified addresses: request production access in the SES console.
4. Raise the email limit in Supabase > Authentication > Rate Limits if needed.

Rotate the password with `terraform apply -replace='aws_iam_access_key.supabase_smtp[0]'` and paste the new one into Supabase.
