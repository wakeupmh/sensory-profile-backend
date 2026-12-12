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
      {
        rulePriority = 1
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

resource "aws_apprunner_auto_scaling_configuration_version" "backend" {
  auto_scaling_configuration_name = "${local.backend_name}-autoscaling"
  max_concurrency                 = 100
  min_size                        = var.apprunner_min_size
  max_size                        = var.apprunner_max_size
}

resource "aws_apprunner_service" "backend" {
  count        = var.enable_apprunner ? 1 : 0
  service_name = local.backend_name

  source_configuration {
    authentication_configuration {
      access_role_arn = aws_iam_role.apprunner_ecr_access.arn
    }

    auto_deployments_enabled = false

    image_repository {
      image_identifier      = "${aws_ecr_repository.backend.repository_url}:${var.backend_image_tag}"
      image_repository_type = "ECR"

      image_configuration {
        port = "3000"

        runtime_environment_variables = {
          NODE_ENV           = "production"
          PORT               = "3000"
          AWS_REGION         = var.aws_region
          AWS_DEFAULT_REGION = var.aws_region
          AWS_S3_BUCKET      = aws_s3_bucket.documents.bucket
          FRONTEND_URL       = local.frontend_url
          BEDROCK_MODEL_ID   = var.bedrock_model_id
          VAPID_SUBJECT      = var.vapid_subject
        }

        runtime_environment_secrets = local.apprunner_runtime_secrets
      }
    }
  }

  instance_configuration {
    cpu               = var.apprunner_cpu
    memory            = var.apprunner_memory
    instance_role_arn = aws_iam_role.apprunner_instance.arn
  }

  health_check_configuration {
    protocol            = "HTTP"
    path                = "/ready"
    interval            = 10
    timeout             = 5
    healthy_threshold   = 1
    unhealthy_threshold = 5
  }

  network_configuration {
    egress_configuration {
      egress_type       = var.provision_rds ? "VPC" : "DEFAULT"
      vpc_connector_arn = var.provision_rds ? aws_apprunner_vpc_connector.rds[0].arn : null
    }
  }

  auto_scaling_configuration_arn = aws_apprunner_auto_scaling_configuration_version.backend.arn

  lifecycle {
    precondition {
      condition     = local.effective_database_url != null && local.has_supabase_url
      error_message = "Both database_url (or provision_rds = true) and supabase_url must be provided when enable_apprunner = true."
    }
  }

  depends_on = [
    aws_iam_role_policy_attachment.apprunner_ecr_access,
    aws_iam_role_policy.apprunner_instance,
    aws_ssm_parameter.database_url,
    aws_ssm_parameter.supabase_url,
    aws_ssm_parameter.cron_secret,
    aws_ssm_parameter.vapid_public_key,
    aws_ssm_parameter.vapid_private_key,
    aws_ssm_parameter.email_from_address,
    aws_ssm_parameter.db_ssl_ca,
    aws_ssm_parameter.sentry_dsn,
  ]
}
