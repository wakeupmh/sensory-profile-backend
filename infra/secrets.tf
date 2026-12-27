resource "random_password" "cron_secret" {
  length  = 48
  special = false
}

resource "aws_ssm_parameter" "database_url" {
  count = local.effective_database_url != null ? 1 : 0
  name  = "/${var.name}/database-url"
  type  = "SecureString"
  tier  = "Standard"
  value = local.effective_database_url
}

resource "aws_ssm_parameter" "supabase_url" {
  count = local.has_supabase_url ? 1 : 0
  name  = "/${var.name}/supabase-url"
  type  = "SecureString"
  tier  = "Standard"
  value = trimsuffix(var.supabase_url, "/")
}

resource "aws_ssm_parameter" "cron_secret" {
  name  = "/${var.name}/cron-secret"
  type  = "SecureString"
  tier  = "Standard"
  value = local.cron_secret
}

resource "aws_ssm_parameter" "vapid_public_key" {
  count = local.has_vapid_public_key ? 1 : 0
  name  = "/${var.name}/vapid-public-key"
  type  = "SecureString"
  tier  = "Standard"
  value = var.vapid_public_key
}

resource "aws_ssm_parameter" "vapid_private_key" {
  count = local.has_vapid_private_key ? 1 : 0
  name  = "/${var.name}/vapid-private-key"
  type  = "SecureString"
  tier  = "Standard"
  value = var.vapid_private_key
}

resource "aws_ssm_parameter" "email_from_address" {
  count = local.has_email_from_address ? 1 : 0
  name  = "/${var.name}/email-from-address"
  type  = "SecureString"
  tier  = "Standard"
  value = var.email_from_address
}

resource "aws_ssm_parameter" "db_ssl_ca" {
  count = local.has_db_ssl_ca ? 1 : 0
  name  = "/${var.name}/db-ssl-ca"
  type  = "SecureString"
  tier  = "Standard"
  value = var.db_ssl_ca
}

resource "aws_ssm_parameter" "sentry_dsn" {
  count = local.has_sentry_dsn ? 1 : 0
  name  = "/${var.name}/sentry-dsn"
  type  = "SecureString"
  tier  = "Standard"
  value = var.sentry_dsn
}

resource "aws_ssm_parameter" "alarm_email" {
  count = local.has_alarm_email ? 1 : 0
  name  = "/${var.name}/alarm-email"
  type  = "SecureString"
  tier  = "Standard"
  value = var.alarm_email
}

locals {
  apprunner_runtime_secrets = merge(
    {
      CRON_SECRET = aws_ssm_parameter.cron_secret.arn
    },
    local.effective_database_url != null ? {
      DATABASE_URL = aws_ssm_parameter.database_url[0].arn
    } : {},
    local.has_supabase_url ? {
      SUPABASE_URL = aws_ssm_parameter.supabase_url[0].arn
    } : {},
    local.has_vapid_public_key ? {
      VAPID_PUBLIC_KEY = aws_ssm_parameter.vapid_public_key[0].arn
    } : {},
    local.has_vapid_private_key ? {
      VAPID_PRIVATE_KEY = aws_ssm_parameter.vapid_private_key[0].arn
    } : {},
    local.has_email_from_address ? {
      EMAIL_FROM_ADDRESS = aws_ssm_parameter.email_from_address[0].arn
    } : {},
    local.has_db_ssl_ca ? {
      DB_SSL_CA = aws_ssm_parameter.db_ssl_ca[0].arn
    } : {},
    local.has_sentry_dsn ? {
      SENTRY_DSN = aws_ssm_parameter.sentry_dsn[0].arn
    } : {},
  )
}
