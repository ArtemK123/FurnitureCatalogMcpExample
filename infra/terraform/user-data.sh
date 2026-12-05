#!/bin/bash
# Install Docker and Caddy, then build the catalog image for this instance's Elastic IP.
# GitHub client values and the JWT secret are read from SSM by deploy-app.sh. They are not echoed.
set -euo pipefail

LOG=/var/log/furniture-catalog-setup.log
exec > >(tee -a "$LOG") 2>&1
echo "setup start $(date -u +%Y-%m-%dT%H:%M:%SZ)"

fetch_imds() {
  local path="$1"
  local token
  token="$(curl -fsS -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")"
  curl -fsS -H "X-aws-ec2-metadata-token: ${token}" "http://169.254.169.254/latest/meta-data/${path}"
}

expected=""
for _ in $(seq 1 15); do
  if expected="$(fetch_imds tags/instance/ExpectedPublicIp)" && [[ -n "${expected}" ]]; then
    break
  fi
  expected=""
  sleep 2
done

public_ip=""
for _ in $(seq 1 60); do
  if public_ip="$(fetch_imds public-ipv4)" && [[ -n "${public_ip}" ]]; then
    if [[ -z "${expected}" || "${public_ip}" == "${expected}" ]]; then
      break
    fi
  fi
  public_ip=""
  sleep 2
done
if [[ ! "${public_ip}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
  echo "public ipv4 missing"
  exit 1
fi
if [[ -n "${expected}" && "${public_ip}" != "${expected}" ]]; then
  echo "public ipv4 did not match the elastic ip"
  exit 1
fi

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
	reverse_proxy 127.0.0.1:3000 {
		header_up X-Forwarded-For {http.request.remote.host}
	}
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

DATA_DIR=/var/lib/furniture-catalog
install -d -m 1777 "${DATA_DIR}"
data_dev=""
for _ in $(seq 1 30); do
  if [[ -b /dev/nvme1n1 ]]; then
    data_dev=/dev/nvme1n1
    break
  fi
  if [[ -b /dev/sdf ]]; then
    data_dev=/dev/sdf
    break
  fi
  if [[ -b /dev/xvdf ]]; then
    data_dev=/dev/xvdf
    break
  fi
  sleep 2
done
if [[ -n "${data_dev}" ]]; then
  if ! blkid "${data_dev}" >/dev/null 2>&1; then
    mkfs.ext4 -F "${data_dev}"
  fi
  data_uuid="$(blkid -s UUID -o value "${data_dev}")"
  if [[ -n "${data_uuid}" ]] && ! grep -q "${data_uuid}" /etc/fstab; then
    echo "UUID=${data_uuid} ${DATA_DIR} ext4 defaults,nofail 0 2" >> /etc/fstab
  fi
  if ! mountpoint -q "${DATA_DIR}"; then
    mount "${DATA_DIR}"
  fi
  chmod 1777 "${DATA_DIR}"
  echo "data volume mounted"
else
  echo "data volume not attached; project file stays on the root disk"
fi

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

install -d -m 700 /etc/furniture-catalog
printf '%s\n' "${origin}" > /etc/furniture-catalog/origin
chmod 600 /etc/furniture-catalog/origin

cat > /usr/local/bin/furniture-catalog-deploy <<'EOF'
#!/bin/bash
set -euo pipefail
sha="${1:?pass the commit sha}"
if [[ ! "${sha}" =~ ^[0-9a-f]{40}$ ]]; then
  echo "commit sha must be 40 hex characters"
  exit 1
fi
repo=/opt/furniture-catalog-mcp
git -C "${repo}" fetch --depth 1 origin "${sha}"
git -C "${repo}" checkout --detach FETCH_HEAD
exec bash "${repo}/infra/terraform/deploy-app.sh"
EOF
chmod 755 /usr/local/bin/furniture-catalog-deploy

bash "${REPO}/infra/terraform/deploy-app.sh"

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
