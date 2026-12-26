#!/usr/bin/env bash
# Prints image=<ref> for the Lambda adapter the Dockerfile should use: our ECR
# copy when it exists or can be created, otherwise the public image.
# Needs ECR_REGISTRY, ECR_REPOSITORY and a docker login on that registry.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
SOURCE="$(sed -n 's/^ARG LAMBDA_ADAPTER_IMAGE=//p' Dockerfile)"
[[ -n "${SOURCE}" ]] || { echo "LAMBDA_ADAPTER_IMAGE not found in Dockerfile" >&2; exit 1; }
MIRROR="${ECR_REGISTRY}/${ECR_REPOSITORY}:lambda-adapter-${SOURCE##*:}"

if docker buildx imagetools inspect "${MIRROR}" >/dev/null 2>&1; then
  echo "Using ${MIRROR}" >&2
  echo "image=${MIRROR}"
  exit 0
fi

for delay in 0 20 40 80; do
  sleep "${delay}"
  if docker pull --platform linux/amd64 "${SOURCE}" >&2; then
    docker tag "${SOURCE}" "${MIRROR}"
    if docker push "${MIRROR}" >&2; then
      echo "image=${MIRROR}"
      exit 0
    fi
    break
  fi
done

echo "::warning::Could not mirror ${SOURCE}; building from the public image." >&2
echo "image=${SOURCE}"
