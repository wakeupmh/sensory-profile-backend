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
  docker buildx build --platform linux/amd64 --load -t "${ECR_URL}:${IMAGE_TAG}" "${ROOT_DIR}"
else
  podman build --format docker --platform linux/amd64 -t "${ECR_URL}:${IMAGE_TAG}" "${ROOT_DIR}"
fi

"${BUILDER}" push "${ECR_URL}:${IMAGE_TAG}"
echo "Pushed ${ECR_URL}:${IMAGE_TAG}"

APPRUNNER_ARN="$(terraform -chdir="${SCRIPT_DIR}" output -raw apprunner_service_arn 2>/dev/null || true)"
if [[ -n "${APPRUNNER_ARN}" && "${APPRUNNER_ARN}" != "null" ]]; then
  echo "Starting App Runner deployment for ${APPRUNNER_ARN} ..."
  aws apprunner start-deployment --service-arn "${APPRUNNER_ARN}" --region "${AWS_REGION}"
fi
