#!/usr/bin/env bash
set -euo pipefail

# Build frontend SPA and sync to S3 + CloudFront with strict PWA Cache-Control headers.
# Required env vars: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
# Optional env vars: FRONTEND_DIR (auto-probes sibling worktree / repo checkout), VITE_API_URL (defaults to Terraform apprunner_service_url)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ -z "${FRONTEND_DIR:-}" ]]; then
  for candidate in \
    "${ROOT_DIR}/../sensory-profile-front" \
    "${ROOT_DIR}/../../sensory-profile-front/deploy_dark_factory_hub" \
    "${SCRIPT_DIR}/../../sensory-profile-front" \
    "${SCRIPT_DIR}/../../../sensory-profile-front/deploy_dark_factory_hub"; do
    if [[ -f "${candidate}/package.json" ]]; then
      FRONTEND_DIR="$(cd "${candidate}" && pwd)"
      break
    fi
  done
fi

if [[ -z "${FRONTEND_DIR:-}" || ! -f "${FRONTEND_DIR}/package.json" ]]; then
  echo "Error: could not locate sensory-profile-front checkout. Set FRONTEND_DIR explicitly." >&2
  exit 1
fi

: "${VITE_SUPABASE_URL:?Missing VITE_SUPABASE_URL}"
: "${VITE_SUPABASE_ANON_KEY:?Missing VITE_SUPABASE_ANON_KEY}"

if [[ -z "${VITE_API_URL:-}" ]]; then
  VITE_API_URL="$(terraform -chdir="${SCRIPT_DIR}" output -raw apprunner_service_url)"
fi

if [[ -z "${VITE_API_URL}" || "${VITE_API_URL}" == "null" ]]; then
  echo "Error: VITE_API_URL is empty. Ensure App Runner is deployed or export VITE_API_URL." >&2
  exit 1
fi

FRONTEND_BUCKET="$(terraform -chdir="${SCRIPT_DIR}" output -raw frontend_bucket_name)"
DISTRIBUTION_ID="$(terraform -chdir="${SCRIPT_DIR}" output -raw cloudfront_distribution_id)"

echo "Building frontend with VITE_API_URL=${VITE_API_URL} ..."
(
  cd "${FRONTEND_DIR}"
  VITE_API_URL="${VITE_API_URL}" \
  VITE_SUPABASE_URL="${VITE_SUPABASE_URL}" \
  VITE_SUPABASE_ANON_KEY="${VITE_SUPABASE_ANON_KEY}" \
  npm run build
)

DIST_DIR="${FRONTEND_DIR}/dist"

# 1. Hashed immutable assets
if [[ -d "${DIST_DIR}/assets" ]]; then
  aws s3 sync "${DIST_DIR}/assets" "s3://${FRONTEND_BUCKET}/assets" \
    --delete \
    --cache-control "public, max-age=31536000, immutable"
fi

# 2. Root files excluding assets/ (must revalidate on every visit for PWA & fresh CSP/entry hashes)
aws s3 sync "${DIST_DIR}" "s3://${FRONTEND_BUCKET}" \
  --exclude "assets/*" \
  --delete \
  --cache-control "no-cache, no-store, must-revalidate"

# 3. Invalidate CloudFront edge cache
aws cloudfront create-invalidation \
  --distribution-id "${DISTRIBUTION_ID}" \
  --paths "/*"

echo "Frontend deployed to $(terraform -chdir="${SCRIPT_DIR}" output -raw cloudfront_url)"
