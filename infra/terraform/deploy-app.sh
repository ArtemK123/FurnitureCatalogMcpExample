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
  if ! value="$(aws ssm get-parameter --region "${region}" --name "${name}" --with-decryption --query 'Parameter.Value' --output text 2>/dev/null)"; then
    echo "sign-in parameters absent"
    exit 1
  fi
  case "${value}" in
    ""|None|placeholder|unset|*$'\n'*)
      echo "sign-in parameters absent"
      exit 1
      ;;
  esac
  printf '%s' "${value}"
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
echo "sign-in parameters present"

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
DB_FILE="${RUNTIME_DIR}/db.env"
if [[ ! -s "${DB_FILE}" ]]; then
  postgres_password="$(openssl rand -hex 24)"
  printf 'POSTGRES_PASSWORD=%s\n' "${postgres_password}" > "${DB_FILE}"
  chmod 600 "${DB_FILE}"
else
  postgres_password="$(sed -n 's/^POSTGRES_PASSWORD=//p' "${DB_FILE}")"
fi
if [[ -z "${postgres_password}" ]]; then
  echo "postgres password file is empty"
  exit 1
fi

docker network inspect furniture-catalog >/dev/null 2>&1 || docker network create furniture-catalog
docker volume create furniture-catalog-pg >/dev/null
if ! docker inspect furniture-catalog-postgres >/dev/null 2>&1; then
  docker run -d --name furniture-catalog-postgres \
    --network furniture-catalog \
    --restart unless-stopped \
    -v furniture-catalog-pg:/var/lib/postgresql/data \
    -e POSTGRES_USER=furniture \
    -e POSTGRES_PASSWORD="${postgres_password}" \
    -e POSTGRES_DB=furniture \
    postgres:16-alpine
else
  docker start furniture-catalog-postgres >/dev/null 2>&1 || true
  docker network connect furniture-catalog furniture-catalog-postgres >/dev/null 2>&1 || true
fi
pg_ready=0
for _ in $(seq 1 30); do
  if docker exec furniture-catalog-postgres pg_isready -U furniture -d furniture >/dev/null 2>&1; then
    pg_ready=1
    break
  fi
  sleep 2
done
if [[ "${pg_ready}" -ne 1 ]]; then
  echo "postgres did not become ready"
  exit 1
fi

{
  printf 'PUBLIC_BASE_URL=%s\n' "${origin}"
  printf 'HOST=0.0.0.0\n'
  printf 'PORT=3000\n'
  printf 'GIT_SHA=%s\n' "${rev}"
  printf 'GITHUB_CLIENT_ID=%s\n' "${github_id}"
  printf 'GITHUB_CLIENT_SECRET=%s\n' "${github_secret}"
  printf 'JWT_SECRET=%s\n' "${jwt_secret}"
  printf 'DATABASE_URL=%s\n' "postgres://furniture:${postgres_password}@furniture-catalog-postgres:5432/furniture"
  printf 'TRUST_CADDY_FORWARDED_FOR=1\n'
} > "${ENV_FILE}"
chmod 600 "${ENV_FILE}"
unset github_id github_secret jwt_secret postgres_password

docker rm -f furniture-catalog-mcp >/dev/null 2>&1 || true
docker run -d --name furniture-catalog-mcp --restart unless-stopped \
  --network furniture-catalog \
  -p 127.0.0.1:3000:3000 \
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
