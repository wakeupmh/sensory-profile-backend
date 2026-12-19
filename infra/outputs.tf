output "backend_url" {
  description = "HTTPS Function URL of the backend Lambda service (without trailing slash)."
  value       = length(aws_lambda_function_url.backend) > 0 ? trimsuffix(aws_lambda_function_url.backend[0].function_url, "/") : null
}

output "backend_lambda_function_name" {
  description = "Name of the backend Lambda function."
  value       = one(aws_lambda_function.backend[*].function_name)
}

output "cloudfront_url" {
  description = "HTTPS CloudFront URL for the frontend SPA."
  value       = "https://${aws_cloudfront_distribution.frontend.domain_name}"
}

output "cloudfront_distribution_id" {
  description = "CloudFront distribution ID for cache invalidations."
  value       = aws_cloudfront_distribution.frontend.id
}

output "frontend_bucket_name" {
  description = "Private S3 bucket holding the built frontend static assets."
  value       = aws_s3_bucket.frontend.bucket
}

output "documents_bucket_name" {
  description = "Private S3 bucket for document uploads, voice notes, and exports."
  value       = aws_s3_bucket.documents.bucket
}

output "ecr_repository_url" {
  description = "ECR repository URL for pushing linux/amd64 backend Docker images."
  value       = aws_ecr_repository.backend.repository_url
}

output "rds_endpoint" {
  description = "Optional RDS PostgreSQL endpoint (null when provision_rds = false)."
  value       = one(aws_db_instance.postgres[*].endpoint)
}

output "cron_secret" {
  description = "Effective CRON_SECRET for GitHub Actions reminder-digest & retention-cleanup workflows."
  value       = local.cron_secret
  sensitive   = true
}

output "github_deploy_role_arn" {
  description = "IAM role ARN assumed by GitHub Actions via OIDC for automatic main-branch deployments."
  value       = aws_iam_role.github_deploy.arn
}

output "supabase_smtp_host" {
  description = "SES SMTP host for Supabase Auth custom SMTP (port 587, STARTTLS)."
  value       = length(aws_iam_access_key.supabase_smtp) > 0 ? "email-smtp.${var.aws_region}.amazonaws.com" : null
}

output "supabase_smtp_username" {
  description = "SES SMTP username for Supabase Auth."
  value       = one(aws_iam_access_key.supabase_smtp[*].id)
}

output "supabase_smtp_password" {
  description = "SES SMTP password for Supabase Auth. Read with: terraform output -raw supabase_smtp_password"
  value       = one(aws_iam_access_key.supabase_smtp[*].ses_smtp_password_v4)
  sensitive   = true
}
