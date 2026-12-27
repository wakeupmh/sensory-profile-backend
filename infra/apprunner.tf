resource "aws_ecr_repository" "backend" {
  name                 = local.backend_name
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "backend" {
  repository = aws_ecr_repository.backend.name

  policy = jsonencode({
    rules = [
      # Images matched here are never expired by the rule below, so the Lambda
      # adapter copy survives however many backend images are pushed after it.
      {
        rulePriority = 1
        description  = "Keep the last 2 Lambda adapter copies"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["lambda-adapter-"]
          countType     = "imageCountMoreThan"
          countNumber   = 2
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 2
        description  = "Keep only the last 10 backend images"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 10
        }
        action = {
          type = "expire"
        }
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "backend" {
  name              = "/aws/lambda/${local.backend_name}"
  retention_in_days = 14
}

locals {
  lambda_environment_variables = merge(
    {
      NODE_ENV                     = "production"
      PORT                         = "3000"
      DB_POOL_MAX                  = "2"
      AWS_LWA_PORT                 = "3000"
      AWS_LWA_READINESS_CHECK_PATH = "/health"
      AWS_S3_BUCKET                = aws_s3_bucket.documents.bucket
      FRONTEND_URL                 = local.frontend_url
      BEDROCK_MODEL_ID             = var.bedrock_model_id
      VAPID_SUBJECT                = var.vapid_subject
      CRON_SECRET                  = local.cron_secret
    },
    local.effective_database_url != null ? {
      DATABASE_URL = local.effective_database_url
    } : {},
    local.has_supabase_url ? {
      SUPABASE_URL = trimsuffix(var.supabase_url, "/")
    } : {},
    local.has_vapid_public_key ? {
      VAPID_PUBLIC_KEY = var.vapid_public_key
    } : {},
    local.has_vapid_private_key ? {
      VAPID_PRIVATE_KEY = var.vapid_private_key
    } : {},
    local.has_email_from_address ? {
      EMAIL_FROM_ADDRESS = var.email_from_address
    } : {},
    local.has_db_ssl_ca ? {
      DB_SSL_CA = var.db_ssl_ca
    } : {},
    local.has_sentry_dsn ? {
      SENTRY_DSN = var.sentry_dsn
    } : {},
    local.has_smart_forms_extract_model_id ? {
      BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID = var.bedrock_smart_forms_extract_model_id
    } : {},
  )
}

resource "aws_lambda_function" "backend" {
  count         = var.enable_backend ? 1 : 0
  function_name = local.backend_name
  role          = aws_iam_role.backend_lambda.arn
  package_type  = "Image"
  image_uri     = "${aws_ecr_repository.backend.repository_url}:${var.backend_image_tag}"
  architectures = ["x86_64"]
  memory_size   = var.lambda_memory_mb
  timeout       = var.lambda_timeout_seconds

  environment {
    variables = local.lambda_environment_variables
  }

  dynamic "vpc_config" {
    for_each = var.provision_rds ? [1] : []
    content {
      subnet_ids         = aws_subnet.private[*].id
      security_group_ids = [aws_security_group.backend_lambda[0].id]
    }
  }

  lifecycle {
    # GitHub Actions publishes the image on every deploy; Terraform only sets the first one.
    ignore_changes = [image_uri]

    precondition {
      condition     = local.effective_database_url != null && local.has_supabase_url
      error_message = "Both database_url (or provision_rds = true) and supabase_url must be provided when enable_backend = true."
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.backend,
    aws_iam_role_policy_attachment.backend_lambda_basic,
    aws_iam_role_policy.backend_lambda,
    aws_ssm_parameter.database_url,
    aws_ssm_parameter.supabase_url,
    aws_ssm_parameter.cron_secret,
  ]
}

resource "aws_lambda_function_url" "backend" {
  count              = var.enable_backend ? 1 : 0
  function_name      = aws_lambda_function.backend[0].function_name
  authorization_type = "NONE"
}

resource "aws_lambda_permission" "backend_url_public" {
  count                  = var.enable_backend ? 1 : 0
  statement_id           = "FunctionURLAllowPublicAccess"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.backend[0].function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "backend_invoke_public" {
  count         = var.enable_backend ? 1 : 0
  statement_id  = "FunctionURLAllowPublicInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.backend[0].function_name
  principal     = "*"
}
