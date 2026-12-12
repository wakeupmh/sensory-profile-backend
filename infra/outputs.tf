output "apprunner_service_url" {
  description = "HTTPS endpoint URL of the App Runner backend service."
  value       = length(aws_apprunner_service.backend) > 0 ? "https://${aws_apprunner_service.backend[0].service_url}" : null
}

output "apprunner_service_arn" {
  description = "ARN of the App Runner backend service."
  value       = one(aws_apprunner_service.backend[*].arn)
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
