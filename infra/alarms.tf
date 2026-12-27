# Minimal CloudWatch alarms for the backend Lambda (stays within AWS Free Tier:
# up to 10 standard alarms at $0/mo). Optional SNS email delivery activates only
# when var.alarm_email is provided.

resource "aws_sns_topic" "alarms" {
  count = var.enable_backend && local.has_alarm_email ? 1 : 0
  name  = "${var.name}-alarms"
}

resource "aws_sns_topic_subscription" "alarm_email" {
  count     = var.enable_backend && local.has_alarm_email ? 1 : 0
  topic_arn = aws_sns_topic.alarms[0].arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

locals {
  alarm_actions = var.enable_backend && local.has_alarm_email ? [aws_sns_topic.alarms[0].arn] : []
}

resource "aws_cloudwatch_metric_alarm" "backend_errors" {
  count               = var.enable_backend ? 1 : 0
  alarm_name          = "${local.backend_name}-errors"
  alarm_description   = "Backend Lambda reported one or more invocation errors in 5 minutes."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = aws_lambda_function.backend[0].function_name
  }

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "backend_url_5xx" {
  count               = var.enable_backend ? 1 : 0
  alarm_name          = "${local.backend_name}-url-5xx"
  alarm_description   = "Backend Lambda Function URL returned one or more HTTP 5xx responses in 5 minutes."
  namespace           = "AWS/Lambda"
  metric_name         = "Url5xxCount"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = aws_lambda_function.backend[0].function_name
  }

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "backend_throttles" {
  count               = var.enable_backend ? 1 : 0
  alarm_name          = "${local.backend_name}-throttles"
  alarm_description   = "Backend Lambda invocations were throttled in 5 minutes."
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = aws_lambda_function.backend[0].function_name
  }

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "backend_duration_high" {
  count               = var.enable_backend ? 1 : 0
  alarm_name          = "${local.backend_name}-duration-high"
  alarm_description   = "Backend Lambda p95 duration exceeded 85% of the configured timeout for 10 minutes."
  namespace           = "AWS/Lambda"
  metric_name         = "Duration"
  extended_statistic  = "p95"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = floor(var.lambda_timeout_seconds * 1000 * 0.85)
  treat_missing_data  = "notBreaching"

  dimensions = {
    FunctionName = aws_lambda_function.backend[0].function_name
  }

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}
