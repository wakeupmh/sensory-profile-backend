# Reminders on time. GitHub Actions cron runs hours late, so EventBridge calls
# the same /api/system endpoints, with the same X-Cron-Secret header:
#   every minute     reminders that have a time and just came due
#   11:00 UTC daily  the digest (08:00 in São Paulo)
#
# EventBridge gives up on a response after 5 seconds and may call again. That
# is safe: the backend keeps working, and each notice is reserved in
# reminder_notifications before it is sent, so nothing goes out twice.

locals {
  scheduled_jobs = var.enable_backend ? {
    timed-reminders = {
      schedule = "rate(1 minute)"
      path     = "api/system/reminder-digest/timed"
    }
    reminder-digest = {
      schedule = "cron(0 11 * * ? *)"
      path     = "api/system/reminder-digest"
    }
  } : {}
}

resource "aws_cloudwatch_event_connection" "cron" {
  count              = var.enable_backend ? 1 : 0
  name               = "${var.name}-cron"
  authorization_type = "API_KEY"

  auth_parameters {
    api_key {
      key   = "X-Cron-Secret"
      value = local.cron_secret
    }
  }
}

resource "aws_cloudwatch_event_api_destination" "job" {
  for_each                         = local.scheduled_jobs
  name                             = "${var.name}-${each.key}"
  connection_arn                   = aws_cloudwatch_event_connection.cron[0].arn
  invocation_endpoint              = "${aws_lambda_function_url.backend[0].function_url}${each.value.path}"
  http_method                      = "POST"
  invocation_rate_limit_per_second = 1
}

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "scheduler" {
  count = var.enable_backend ? 1 : 0
  statement {
    actions   = ["events:InvokeApiDestination"]
    resources = [for d in aws_cloudwatch_event_api_destination.job : d.arn]
  }
}

resource "aws_iam_role" "scheduler" {
  count              = var.enable_backend ? 1 : 0
  name               = "${var.name}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

resource "aws_iam_role_policy" "scheduler" {
  count  = var.enable_backend ? 1 : 0
  name   = "call-backend-jobs"
  role   = aws_iam_role.scheduler[0].id
  policy = data.aws_iam_policy_document.scheduler[0].json
}

resource "aws_cloudwatch_event_rule" "job" {
  for_each            = local.scheduled_jobs
  name                = "${var.name}-${each.key}"
  schedule_expression = each.value.schedule
}

resource "aws_cloudwatch_event_target" "job" {
  for_each = local.scheduled_jobs
  rule     = aws_cloudwatch_event_rule.job[each.key].name
  arn      = aws_cloudwatch_event_api_destination.job[each.key].arn
  role_arn = aws_iam_role.scheduler[0].arn
  input    = "{}"

  retry_policy {
    maximum_retry_attempts       = 1
    maximum_event_age_in_seconds = 300
  }
}
