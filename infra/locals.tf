locals {
  account_id            = data.aws_caller_identity.current.account_id
  backend_name          = "${var.name}-backend"
  documents_bucket_name = "${var.name}-documents-${local.account_id}"
  frontend_bucket_name  = "${var.name}-front-${local.account_id}"

  frontend_url = trimsuffix(
    coalesce(var.frontend_url_override, "https://${aws_cloudfront_distribution.frontend.domain_name}"),
    "/",
  )

  # Origem da API que o app chama (CSP connect-src). Usa o wildcard regional
  # da Lambda Function URL por padrão para evitar ciclo no grafo do Terraform
  # (CloudFront -> Response Headers Policy -> Lambda URL -> Lambda -> CloudFront).
  api_origin = trimsuffix(coalesce(
    var.api_origin_override,
    "https://*.lambda-url.${var.aws_region}.on.aws",
  ), "/")

  cors_origins = distinct(compact(concat([local.frontend_url], var.additional_cors_origins)))

  cron_secret = coalesce(var.cron_secret, random_password.cron_secret.result)

  has_explicit_database_url = var.database_url != null && var.database_url != ""
  effective_database_url = (
    local.has_explicit_database_url
    ? var.database_url
    : (
      var.provision_rds
      ? "postgresql://${var.rds_username}:${urlencode(random_password.rds_password[0].result)}@${aws_db_instance.postgres[0].endpoint}/${var.rds_db_name}?sslmode=require"
      : null
    )
  )

  has_supabase_url                 = var.supabase_url != null && var.supabase_url != ""
  has_vapid_public_key             = var.vapid_public_key != null && var.vapid_public_key != ""
  has_vapid_private_key            = var.vapid_private_key != null && var.vapid_private_key != ""
  has_email_from_address           = var.email_from_address != null && var.email_from_address != ""
  has_db_ssl_ca                    = var.db_ssl_ca != null && var.db_ssl_ca != ""
  has_sentry_dsn                   = var.sentry_dsn != null && var.sentry_dsn != ""
  has_smart_forms_extract_model_id = var.bedrock_smart_forms_extract_model_id != null && var.bedrock_smart_forms_extract_model_id != ""
  has_alarm_email                  = var.alarm_email != null && var.alarm_email != ""
}
