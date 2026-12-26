#!/usr/bin/env bash
# Prints image=<ref> for the Lambda adapter the Dockerfile should use: our ECR
# copy when it exists or can be created, otherwise the public image. The copy
# comes from our latest backend image, which already carries the adapter, or
# from the public registry when that image has another version.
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

# Known binaries, so an adapter from another version is never copied under this tag.
case "${SOURCE##*:}" in
  0.9.1) SHA256=f4c9748d551878ddd4e612457bb23b869e0a47a53d14e66ed6cab1fd1f797699 ;;
  *) SHA256="" ;;
esac

mirror_from_latest() {
  local latest="${ECR_REGISTRY}/${ECR_REPOSITORY}:latest" dir container
  dir="$(mktemp -d)"
  docker pull --platform linux/amd64 "${latest}" >&2 || return 1
  container="$(docker create --platform linux/amd64 "${latest}")" || return 1
  docker cp "${container}:/opt/extensions/lambda-adapter" "${dir}/lambda-adapter" >&2 || return 1
  docker rm "${container}" >/dev/null || return 1
  echo "${SHA256}  ${dir}/lambda-adapter" | sha256sum --check --status || return 1
  printf 'FROM scratch\nCOPY lambda-adapter /lambda-adapter\n' > "${dir}/Dockerfile"
  docker buildx build --platform linux/amd64 --provenance=false --push -t "${MIRROR}" "${dir}" >&2
}

if [[ -n "${SHA256}" ]] && mirror_from_latest; then
  echo "Copied the adapter from our latest image to ${MIRROR}" >&2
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
