#!/usr/bin/env bash
set -euo pipefail

# Build linux/amd64 backend image and push to ECR.
# Usage: AWS_PROFILE=personal ./infra/deploy-backend.sh [image_tag]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
IMAGE_TAG="${1:-latest}"
AWS_REGION="${AWS_REGION:-us-east-1}"

ECR_URL="$(terraform -chdir="${SCRIPT_DIR}" output -raw ecr_repository_url)"
REGISTRY_HOST="${ECR_URL%%/*}"

if command -v podman >/dev/null 2>&1; then
  BUILDER="podman"
elif command -v docker >/dev/null 2>&1; then
  BUILDER="docker"
else
  echo "Error: neither podman nor docker is installed." >&2
  exit 1
fi

aws ecr get-login-password --region "${AWS_REGION}" \
  | "${BUILDER}" login --username AWS --password-stdin "${REGISTRY_HOST}"

if [[ "${BUILDER}" == "docker" ]]; then
  docker buildx build --platform linux/amd64 --provenance=false --load -t "${ECR_URL}:${IMAGE_TAG}" "${ROOT_DIR}"
else
  podman build --format docker --platform linux/amd64 -t "${ECR_URL}:${IMAGE_TAG}" "${ROOT_DIR}"
fi

"${BUILDER}" push "${ECR_URL}:${IMAGE_TAG}"
echo "Pushed ${ECR_URL}:${IMAGE_TAG}"

LAMBDA_FN="$(terraform -chdir="${SCRIPT_DIR}" output -raw backend_lambda_function_name 2>/dev/null || true)"
if [[ -n "${LAMBDA_FN}" && "${LAMBDA_FN}" != "null" ]]; then
  echo "Updating Lambda function ${LAMBDA_FN} ..."
  aws lambda update-function-code \
    --function-name "${LAMBDA_FN}" \
    --image-uri "${ECR_URL}:${IMAGE_TAG}" \
    --region "${AWS_REGION}" >/dev/null
  aws lambda wait function-updated \
    --function-name "${LAMBDA_FN}" \
    --region "${AWS_REGION}"
  echo "Lambda function ${LAMBDA_FN} updated."
fi
