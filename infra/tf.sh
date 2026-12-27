#!/usr/bin/env bash
# Safe Terraform wrapper: preloads existing /<name>/* secrets from AWS SSM
# Parameter Store into TF_VAR_* (without printing values) so running
# `./infra/tf.sh plan` or `./infra/tf.sh apply` without a local terraform.tfvars
# never threatens to destroy SSM parameters or the SES SMTP user.
#
# Usage:
#   AWS_PROFILE=personal ./infra/tf.sh plan
#   AWS_PROFILE=personal ./infra/tf.sh apply

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REGION="${AWS_REGION:-us-east-1}"
PREFIX="/${TF_VAR_name:-sensory-profile}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

SSM_FILE="${TMP_DIR}/ssm.json"

aws ssm get-parameters \
  --region "${REGION}" \
  --with-decryption \
  --names \
    "${PREFIX}/database-url" \
    "${PREFIX}/supabase-url" \
    "${PREFIX}/email-from-address" \
    "${PREFIX}/db-ssl-ca" \
    "${PREFIX}/vapid-public-key" \
    "${PREFIX}/vapid-private-key" \
    "${PREFIX}/sentry-dsn" \
  --output json > "${SSM_FILE}"

load_param() {
  local ssm_suffix="$1"
  local env_var="$2"
  # Respect any value already passed explicitly by the caller.
  if [ -n "${!env_var:-}" ]; then
    return 0
  fi
  local full_name="${PREFIX}/${ssm_suffix}"
  if jq -e --arg n "${full_name}" '.Parameters[] | select(.Name == $n)' "${SSM_FILE}" >/dev/null; then
    local val
    val="$(jq -r --arg n "${full_name}" '.Parameters[] | select(.Name == $n) | .Value' "${SSM_FILE}")"
    export "${env_var}=${val}"
    LOADED+=("${ssm_suffix}")
  fi
}

LOADED=()
load_param "database-url"       "TF_VAR_database_url"
load_param "supabase-url"       "TF_VAR_supabase_url"
load_param "email-from-address" "TF_VAR_email_from_address"
load_param "db-ssl-ca"          "TF_VAR_db_ssl_ca"
load_param "vapid-public-key"   "TF_VAR_vapid_public_key"
load_param "vapid-private-key"  "TF_VAR_vapid_private_key"
load_param "sentry-dsn"         "TF_VAR_sentry_dsn"

if [ "${#LOADED[@]}" -gt 0 ]; then
  echo "[tf.sh] Loaded SSM params into TF_VAR_*: ${LOADED[*]}" >&2
else
  echo "[tf.sh] No SSM params found under ${PREFIX}/* (bootstrap run?)." >&2
fi

exec terraform -chdir="${SCRIPT_DIR}" "$@"
