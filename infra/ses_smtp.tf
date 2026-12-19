# SMTP credentials for Supabase Auth (confirmation, magic-link and password
# reset emails). Without custom SMTP, Supabase only delivers to members of the
# project's team, a few emails an hour. This user can do one thing: send raw
# email through SES, and only as the app's verified sender.
#
# After apply, paste these in Supabase > Authentication > Emails > SMTP:
#   host     terraform output -raw supabase_smtp_host     (port 587)
#   user     terraform output -raw supabase_smtp_username
#   password terraform output -raw supabase_smtp_password
# The password lives only in the Terraform state; rotate it by tainting
# aws_iam_access_key.supabase_smtp and applying again.

locals {
  supabase_smtp_enabled = var.supabase_smtp_enabled && local.has_email_from_address
}

resource "aws_iam_user" "supabase_smtp" {
  count = local.supabase_smtp_enabled ? 1 : 0
  name  = "${var.name}-supabase-smtp"
  path  = "/smtp/"
}

data "aws_iam_policy_document" "supabase_smtp" {
  statement {
    sid       = "SendAsAppSenderOnly"
    actions   = ["ses:SendRawEmail"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = [var.email_from_address]
    }
  }
}

resource "aws_iam_user_policy" "supabase_smtp" {
  count  = local.supabase_smtp_enabled ? 1 : 0
  name   = "ses-send-as-app-sender"
  user   = aws_iam_user.supabase_smtp[0].name
  policy = data.aws_iam_policy_document.supabase_smtp.json
}

resource "aws_iam_access_key" "supabase_smtp" {
  count = local.supabase_smtp_enabled ? 1 : 0
  user  = aws_iam_user.supabase_smtp[0].name
}
