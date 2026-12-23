#!/usr/bin/env bash
# Separate entry point for an environment-approved, synthetic host. This login
# cannot invoke the release account. Only the host can choose what code runs.
set +x
set -euo pipefail
umask 077
[[ $# == 0 && "$GITHUB_REPOSITORY" == SpeculativeTechnologies/CRM ]] || exit 1
[[ "$GITHUB_REF" == refs/heads/codex/aws-release-rehearsal ]] || exit 1
[[ "$GITHUB_WORKFLOW" == 'Rehearse AWS release' ]] || exit 1
[[ "$GITHUB_EVENT_NAME" == push || "$GITHUB_EVENT_NAME" == workflow_dispatch ]] || exit 1
[[ "$SHA" =~ ^[0-9a-f]{40}$ && "$IMAGE" =~ ^ghcr\.io/speculativetechnologies/twenty@sha256:[0-9a-f]{64}$ ]] || exit 1
[[ "$GITHUB_ACTOR" =~ ^[A-Za-z0-9_-]+$ ]] || exit 1
[[ "$REGISTRY_TOKEN" =~ ^[A-Za-z0-9_.-]+$ ]] || exit 1
token=$REGISTRY_TOKEN
config=$CRM_REHEARSAL_CONFIG
unset REGISTRY_TOKEN CRM_REHEARSAL_CONFIG

field() { jq -er --arg name "$1" '.[$name] | strings | select(length > 0)' <<<"$config"; }
[[ "$(field purpose)" == synthetic-rehearsal ]] || exit 1
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ && "$(field workflowSha)" == "$GITHUB_SHA" ]] || exit 1
[[ "$(field region)" == "$AWS_REGION" ]] || exit 1
instance=$(field instanceId)
zone=$(field zone)
endpoint=$(field endpointId)
dns=$(field endpointDns)
address=$(field privateIp)
PINNED_FINGERPRINT=$(field fingerprint)
export PINNED_FINGERPRINT
unset config
# ProxyCommand runs via a shell. Never substitute arbitrary secret fields.
[[ "$instance" =~ ^i-[a-f0-9]{17}$ && "$endpoint" =~ ^eice-[a-f0-9]{17}$ ]] || exit 1
[[ "$AWS_REGION" =~ ^[a-z]{2}-[a-z]+-[0-9]+$ && "$zone" == "$AWS_REGION"[a-z] ]] || exit 1
[[ "$dns" =~ ^[a-z0-9.-]+$ && "$dns" == "$endpoint".*.ec2-instance-connect-endpoint."$AWS_REGION".amazonaws.com ]] || exit 1
[[ "$address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || exit 1
[[ "$PINNED_FINGERPRINT" =~ ^SHA256:[A-Za-z0-9+/]{43}$ ]] || exit 1

rehearsal=$(sha256sum deploy/cloud-rehearse.sh | cut -d' ' -f1)
verification=$(sha256sum deploy/cloud-verify.sh | cut -d' ' -f1)
dir=$(mktemp -d)
trap 'rm -f "$dir/key" "$dir/key.pub"; rmdir "$dir"' EXIT
ssh-keygen -q -t ed25519 -N '' -f "$dir/key"
proxy="aws ec2-instance-connect open-tunnel --instance-connect-endpoint-id $endpoint"
proxy+=" --instance-connect-endpoint-dns-name $dns --private-ip-address $address"
proxy+=" --remote-port 22 --max-tunnel-duration 2400"
aws ec2-instance-connect send-ssh-public-key --instance-id "$instance" --availability-zone "$zone" \
  --instance-os-user crmrehearse --ssh-public-key "file://$dir/key.pub" --output json \
  | jq -e '.Success == true' >/dev/null

# The host accepts six data fields through a forced command. No remote shell
# argument, code, personal access token or static AWS key crosses this boundary.
printf '%s\n' "$SHA" "$IMAGE" "$rehearsal" "$verification" "$GITHUB_ACTOR" "$token" |
  ssh -F /dev/null -T -i "$dir/key" -o BatchMode=yes -o IdentitiesOnly=yes \
    -o ClearAllForwardings=yes -o ForwardAgent=no -o ConnectTimeout=30 \
    -o HostKeyAlgorithms=ssh-ed25519 -o FingerprintHash=sha256 \
    -o StrictHostKeyChecking=yes -o CheckHostIP=no -o UpdateHostKeys=no \
    -o GlobalKnownHostsFile=/dev/null -o UserKnownHostsFile=/dev/null \
    -o "KnownHostsCommand=/bin/bash deploy/cloud-ec2-release.sh known-hosts %I %f %t %K" \
    -o "ProxyCommand=$proxy" crmrehearse@crm-release
