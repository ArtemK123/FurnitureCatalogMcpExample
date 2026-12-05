#!/bin/bash
# Rebuild and restart the catalog container from the checkout already at HEAD.
# GitHub and JWT values come from SSM. This script does not print those values.
set -euo pipefail

REPO=/opt/furniture-catalog-mcp
RUNTIME_DIR=/etc/furniture-catalog
ORIGIN_FILE="${RUNTIME_DIR}/origin"
ENV_FILE="${RUNTIME_DIR}/runtime.env"
DATA_DIR=/var/lib/furniture-catalog

fetch_imds() {
  local path="$1"
  local token
  token="$(curl -fsS -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")"
  curl -fsS -H "X-aws-ec2-metadata-token: ${token}" "http://169.254.169.254/latest/meta-data/${path}"
}

read_param() {
  local name="$1"
  local value
  value="$(aws ssm get-parameter --region "${region}" --name "${name}" --with-decryption --query 'Parameter.Value' --output text 2>/dev/null || true)"
  case "${value}" in
    ""|None|placeholder|unset) printf '' ;;
    *)
      case "${value}" in
        *$'\n'*) printf '' ;;
        *) printf '%s' "${value}" ;;
      esac
      ;;
  esac
}

if [[ ! -f "${ORIGIN_FILE}" ]]; then
  echo "missing ${ORIGIN_FILE}"
  exit 1
fi
origin="$(tr -d '\r\n' < "${ORIGIN_FILE}")"
region="$(fetch_imds placement/region)"
environment="$(fetch_imds tags/instance/Environment)"
prefix="/furniture-catalog-mcp/${environment}"

github_id="$(read_param "${prefix}/github-client-id")"
github_secret="$(read_param "${prefix}/github-client-secret")"
jwt_secret="$(read_param "${prefix}/jwt-secret")"

if [[ -n "${github_id}" && -n "${github_secret}" ]]; then
  echo "sign-in parameters present"
else
  echo "sign-in parameters absent"
fi

rev="$(git -C "${REPO}" rev-parse HEAD)"
echo "revision ${rev}"

build_ok=0
for _ in $(seq 1 3); do
  if docker build --build-arg "GIT_SHA=${rev}" -t furniture-catalog-mcp "${REPO}" > /var/log/furniture-catalog-docker-build.log 2>&1; then
    build_ok=1
    break
  fi
  echo "docker build attempt failed"
  tail -n 40 /var/log/furniture-catalog-docker-build.log
  sleep 15
done
if [[ "${build_ok}" -ne 1 ]]; then
  echo "docker build failed"
  tail -n 80 /var/log/furniture-catalog-docker-build.log
  exit 1
fi

install -d -m 700 "${RUNTIME_DIR}"
install -d -m 1777 "${DATA_DIR}"
umask 077
{
  printf 'PUBLIC_BASE_URL=%s\n' "${origin}"
  printf 'HOST=0.0.0.0\n'
  printf 'PORT=3000\n'
  printf 'GIT_SHA=%s\n' "${rev}"
  printf 'PROJECT_STORE_PATH=%s\n' "${DATA_DIR}/projects.json"
  if [[ -n "${github_id}" && -n "${github_secret}" ]]; then
    printf 'GITHUB_CLIENT_ID=%s\n' "${github_id}"
    printf 'GITHUB_CLIENT_SECRET=%s\n' "${github_secret}"
  fi
  if [[ -n "${jwt_secret}" ]]; then
    printf 'JWT_SECRET=%s\n' "${jwt_secret}"
  fi
} > "${ENV_FILE}"
chmod 600 "${ENV_FILE}"
unset github_id github_secret jwt_secret

docker rm -f furniture-catalog-mcp >/dev/null 2>&1 || true
docker run -d --name furniture-catalog-mcp --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -v "${DATA_DIR}:${DATA_DIR}" \
  --env-file "${ENV_FILE}" \
  furniture-catalog-mcp

cmd_json="$(docker inspect --format '{{json .Config.Cmd}}' furniture-catalog-mcp)"
echo "container cmd ${cmd_json}"
if [[ "${cmd_json}" != '["node","dist/index.js"]' ]]; then
  echo "unexpected container command"
  exit 1
fi

healthy=0
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:3000/health" >/dev/null; then
    healthy=1
    break
  fi
  sleep 2
done
if [[ "${healthy}" -ne 1 ]]; then
  echo "container health failed"
  docker logs --tail 80 furniture-catalog-mcp || true
  exit 1
fi

echo "container ready ${rev}"
