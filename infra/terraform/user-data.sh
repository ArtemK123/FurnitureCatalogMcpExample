#!/bin/bash
# I only install Docker here. No catalog process, no TLS proxy, and no secrets.
set -euo pipefail
dnf install -y docker
systemctl enable --now docker
usermod -aG docker ec2-user
