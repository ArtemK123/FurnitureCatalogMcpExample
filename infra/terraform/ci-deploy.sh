#!/bin/bash
# Ask the running instance to check out this commit and rebuild the container.
# Terraform apply does not rebuild the image. This step does, after tests have passed.
set -euo pipefail

ENV_NAME="${1:?environment}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TF="$(cd "$(dirname "$0")" && pwd)"
SHA="$(git -C "${ROOT}" rev-parse HEAD)"
if [[ ! "${SHA}" =~ ^[0-9a-f]{40}$ ]]; then
  echo "refusing to deploy an unexpected revision"
  exit 1
fi

NAME="furniture-catalog-mcp-${ENV_NAME}"
INSTANCE_ID="$(aws ec2 describe-instances \
  --filters "Name=tag:Name,Values=${NAME}" "Name=instance-state-name,Values=running" "Name=tag:Project,Values=furniture-catalog-mcp" \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)"
if [[ -z "${INSTANCE_ID}" || "${INSTANCE_ID}" == "None" ]]; then
  echo "no running instance tagged ${NAME}"
  exit 1
fi

COMMAND_ID="$(aws ssm send-command \
  --instance-ids "${INSTANCE_ID}" \
  --document-name AWS-RunShellScript \
  --timeout-seconds 1800 \
  --comment "deploy ${SHA}" \
  --parameters "{\"commands\":[\"/usr/local/bin/furniture-catalog-deploy ${SHA}\"]}" \
  --query 'Command.CommandId' --output text)"

STATUS="Pending"
for _ in $(seq 1 90); do
  STATUS="$(aws ssm get-command-invocation --command-id "${COMMAND_ID}" --instance-id "${INSTANCE_ID}" --query Status --output text 2>/dev/null || true)"
  case "${STATUS}" in
    Success) break ;;
    Failed|Cancelled|TimedOut)
      echo "deploy command ${STATUS}"
      exit 1
      ;;
  esac
  sleep 10
done
if [[ "${STATUS}" != "Success" ]]; then
  echo "deploy command did not finish"
  exit 1
fi

cd "${TF}"
ORIGIN="$(terraform output -raw https_origin)"
for _ in $(seq 1 30); do
  BODY="$(curl -fsS "${ORIGIN}/health" || true)"
  echo "${BODY}"
  if [[ "${BODY}" == *"\"revision\":\"${SHA}\""* && "${BODY}" == *"\"signInConfigured\":true"* ]]; then
    echo "health revision matches ${SHA}"
    exit 0
  fi
  sleep 10
done
echo "health revision did not match ${SHA}"
exit 1
