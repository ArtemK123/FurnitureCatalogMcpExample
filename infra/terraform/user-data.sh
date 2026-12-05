#!/bin/bash
# Build the public image, run node dist/index.js, and serve it with Caddy.
# The certificate name is this instance's public IP on sslip.io. No GitHub secret is set.
set -euo pipefail

LOG=/var/log/furniture-catalog-setup.log
exec > >(tee -a "$LOG") 2>&1
echo "setup start $(date -u +%Y-%m-%dT%H:%M:%SZ)"

dnf install -y docker git tar gzip
systemctl enable --now docker
usermod -aG docker ec2-user || true

for _ in $(seq 1 30); do
  if docker info >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

if ! swapon --show | grep -q '/swapfile'; then
  dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
fi
if ! grep -q '/swapfile' /etc/fstab; then
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

fetch_imds() {
  local path="$1"
  local token
  token="$(curl -fsS -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")"
  curl -fsS -H "X-aws-ec2-metadata-token: ${token}" "http://169.254.169.254/latest/meta-data/${path}"
}

public_ip=""
for _ in $(seq 1 30); do
  if public_ip="$(fetch_imds public-ipv4)" && [[ -n "${public_ip}" ]]; then
    break
  fi
  public_ip=""
  sleep 2
done
if [[ ! "${public_ip}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
  echo "public ipv4 missing"
  exit 1
fi

host="${public_ip//./-}.sslip.io"
origin="https://${host}"
echo "PUBLIC_ORIGIN=${origin}"

CADDY_VERSION=2.11.9
CADDY_SHA512=9e5e76d7888542924de2c25353ae87c5f77e2a22c5b1198633cae13688922282e05383d142599205c88d8d80eee5e967d291214d7abce4835329a191b20dd6e0
if ! /usr/local/bin/caddy version 2>/dev/null | grep -q "${CADDY_VERSION}"; then
  tmp="$(mktemp)"
  curl -fsSL -o "${tmp}" "https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_linux_arm64.tar.gz"
  echo "${CADDY_SHA512}  ${tmp}" | sha512sum -c -
  tar -C /usr/local/bin -xzf "${tmp}" caddy
  chmod 755 /usr/local/bin/caddy
  rm -f "${tmp}"
fi

install -d -m 755 /etc/caddy /var/lib/caddy
cat > /etc/caddy/Caddyfile <<EOF
{
	acme_ca https://acme-v02.api.letsencrypt.org/directory
}

${host} {
	reverse_proxy 127.0.0.1:3000
}
EOF

cat > /etc/systemd/system/caddy.service <<'EOF'
[Unit]
Description=Caddy
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=XDG_DATA_HOME=/var/lib/caddy
Environment=XDG_CONFIG_HOME=/var/lib/caddy
ExecStart=/usr/local/bin/caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
TimeoutStopSec=5s
LimitNOFILE=1048576
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload

REPO=/opt/furniture-catalog-mcp
rm -rf "${REPO}"
clone_ok=0
for _ in $(seq 1 5); do
  if git clone --depth 1 --branch main https://github.com/ArtemK123/FurnitureCatalogMcpExample.git "${REPO}"; then
    clone_ok=1
    break
  fi
  rm -rf "${REPO}"
  sleep 5
done
if [[ "${clone_ok}" -ne 1 ]]; then
  echo "git clone failed"
  exit 1
fi
echo "cloned $(git -C "${REPO}" rev-parse HEAD)"

build_ok=0
for _ in $(seq 1 3); do
  if docker build -t furniture-catalog-mcp "${REPO}" > /var/log/furniture-catalog-docker-build.log 2>&1; then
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

docker rm -f furniture-catalog-mcp >/dev/null 2>&1 || true
docker run -d --name furniture-catalog-mcp --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -e "PUBLIC_BASE_URL=${origin}" \
  -e HOST=0.0.0.0 \
  -e PORT=3000 \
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

systemctl enable caddy
systemctl restart caddy

https_ok=0
for _ in $(seq 1 60); do
  if curl -fsS "${origin}/health"; then
    echo
    https_ok=1
    break
  fi
  sleep 10
done
if [[ "${https_ok}" -ne 1 ]]; then
  echo "https health failed for ${origin}"
  systemctl status caddy --no-pager || true
  journalctl -u caddy --no-pager -n 160 || true
  exit 1
fi

echo "setup done ${origin}"
