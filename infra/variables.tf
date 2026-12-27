variable "name" {
  description = "Resource name prefix."
  type        = string
  default     = "sensory-profile"
}

variable "aws_region" {
  description = "AWS region for all resources."
  type        = string
  default     = "us-east-1"
}

variable "aws_profile" {
  description = "Optional AWS CLI profile name (leave null when using AWS_PROFILE env var or OIDC)."
  type        = string
  default     = null
}

variable "enable_backend" {
  description = "Create the backend Lambda container function and HTTPS Function URL. Set to false during initial infra bootstrap before pushing the first backend image to ECR."
  type        = bool
  default     = true
}

variable "backend_image_tag" {
  description = "Docker image tag in the ECR repository."
  type        = string
  default     = "latest"
}

variable "lambda_memory_mb" {
  description = "Backend Lambda memory in MB (512 MB default; CPU scales proportionally)."
  type        = number
  default     = 512
}

variable "lambda_timeout_seconds" {
  description = "Backend Lambda request timeout in seconds (60s allows Bedrock AI calls)."
  type        = number
  default     = 60
}

variable "frontend_url_override" {
  description = "Optional custom frontend origin for CORS. Defaults to the CloudFront distribution HTTPS URL."
  type        = string
  default     = null
}

variable "additional_cors_origins" {
  description = "Optional extra origins allowed by S3 documents CORS."
  type        = list(string)
  default     = []
}

variable "cloudfront_price_class" {
  description = "CloudFront price class."
  type        = string
  default     = "PriceClass_All"
}

variable "bedrock_model_id" {
  description = "AWS Bedrock model or inference profile ID."
  type        = string
  default     = "us.amazon.nova-lite-v1:0"
}

variable "bedrock_smart_forms_extract_model_id" {
  description = "Optional Bedrock model or inference profile ID used exclusively for Smart Forms page extraction. Not a secret: change this default in git via PR so it persists across Terraform applies. Leave null to keep using bedrock_model_id (Nova Lite)."
  type        = string
  default     = null
}

variable "alarm_email" {
  description = "Optional email address subscribed to CloudWatch Lambda alarms via SNS (requires clicking the AWS confirmation link). Stored in SSM /<name>/alarm-email so it stays out of the public repo and persists via infra/tf.sh."
  type        = string
  default     = null
  sensitive   = true
}

variable "vapid_subject" {
  description = "Contact URI for Web Push VAPID claims (mailto: or https://)."
  type        = string
  default     = "mailto:contato@example.com"
}

variable "database_url" {
  description = "PostgreSQL connection URL (IPv4 Supabase Session Pooler port 5432 recommended). Leave null when provision_rds = true."
  type        = string
  default     = null
  sensitive   = true
}

variable "supabase_url" {
  description = "Supabase project URL (e.g. https://<ref>.supabase.co) for JWKS JWT verification."
  type        = string
  default     = null
  sensitive   = true
}

variable "cron_secret" {
  description = "Shared secret for X-Cron-Secret header on scheduled jobs. Generated automatically when null."
  type        = string
  default     = null
  sensitive   = true
}

variable "vapid_public_key" {
  description = "VAPID public key for Web Push notifications."
  type        = string
  default     = null
  sensitive   = true
}

variable "vapid_private_key" {
  description = "VAPID private key for Web Push notifications."
  type        = string
  default     = null
  sensitive   = true
}

variable "email_from_address" {
  description = "Verified SES sender email address for reminder digests."
  type        = string
  default     = null
  sensitive   = true
}

variable "db_ssl_ca" {
  description = "Optional PEM certificate content (e.g. Supabase prod-ca-2021.crt) passed to DB_SSL_CA."
  type        = string
  default     = null
  sensitive   = true
}

variable "sentry_dsn" {
  description = "Optional Sentry DSN for error tracking."
  type        = string
  default     = null
  sensitive   = true
}

variable "provision_rds" {
  description = "Provision an optional 2-AZ VPC + db.t4g.micro PostgreSQL 16 RDS instance + App Runner VPC connector instead of external Supabase Postgres."
  type        = bool
  default     = false
}

variable "rds_instance_class" {
  description = "RDS PostgreSQL instance class when provision_rds = true."
  type        = string
  default     = "db.t4g.micro"
}

variable "rds_db_name" {
  description = "Initial RDS database name when provision_rds = true."
  type        = string
  default     = "sensory_profile"
}

variable "rds_username" {
  description = "Master username for RDS PostgreSQL when provision_rds = true."
  type        = string
  default     = "sensory_admin"
}

variable "rds_allocated_storage" {
  description = "Allocated storage in GB for RDS PostgreSQL when provision_rds = true."
  type        = number
  default     = 20
}

variable "api_origin_override" {
  description = "Origin the frontend calls for the API (e.g. https://api.example.com) when it is not the Lambda Function URL. Used in the CSP connect-src."
  type        = string
  default     = null
}

variable "supabase_smtp_enabled" {
  description = "Create an SES SMTP user for Supabase Auth emails (needs email_from_address)."
  type        = bool
  default     = true
}
