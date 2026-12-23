import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "deploy/cloud-ec2-release.sh"
FINGERPRINT = "SHA256:" + "A" * 43


class ReleaseEnvironmentTests(unittest.TestCase):
    def test_caller_names_the_protected_configuration(self):
        workflows = ROOT / ".github/workflows"
        caller = (workflows / "deploy-production.yml").read_text()
        callee = (workflows / "production-ec2.yml").read_text()
        ec2_job = caller.split("  promote_ec2:", 1)[1].split("\n  promote:", 1)[0]
        self.assertIn("uses: ./.github/workflows/production-ec2.yml", ec2_job)
        self.assertIn("CRM_EC2_CONFIG: ${{ secrets.CRM_EC2_CONFIG }}", ec2_job)
        self.assertNotIn("secrets: inherit", ec2_job)
        self.assertIn("CRM_EC2_CONFIG:\n        required: true", callee)
        self.assertLess(callee.index("environment: production"), callee.index("secrets.CRM_EC2_CONFIG"))
        self.assertLess(callee.index("CONFIG:?"), callee.index("aws-actions/configure-aws-credentials"))


class ReleaseTransportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        endpoint = "eice-" + "a" * 17
        self.config = {
            "instanceId": "i-" + "1" * 17,
            "zone": "us-west-2b",
            "endpointId": endpoint,
            "endpointDns": endpoint + ".abcdefab.ec2-instance-connect-endpoint.us-west-2.amazonaws.com",
            "privateIp": "192.0.2.8",
            "fingerprint": FINGERPRINT,
        }
        self.environment = {
            "PATH": str(self.directory) + ":" + os.environ["PATH"],
            "TMPDIR": str(self.directory),
            "GITHUB_ACTOR": "example-user",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_EVENT_NAME": "workflow_dispatch",
            "AWS_REGION": "us-west-2",
            "SHA": "b" * 40,
            "IMAGE": "ghcr.io/example/app@sha256:" + "c" * 64,
            "REGISTRY_TOKEN": "test-only-value",
        }
        self.stub("aws", 'echo "$*" > "$TMPDIR/request"\necho \'{"Success":true}\'')
        self.stub("ssh", 'echo "$*" > "$TMPDIR/args"\ncat > "$TMPDIR/fields"')

    def stub(self, name, body):
        path = self.directory / name
        path.write_text('#!/bin/bash\nset -eu\n[[ -z "${REGISTRY_TOKEN:-}" ]]\n' + body + "\n")
        path.chmod(0o700)

    def invoke(self, **changes):
        return subprocess.run(
            ["bash", str(SCRIPT)], cwd=ROOT, text=True, timeout=10, capture_output=True,
            env={**self.environment, "CRM_EC2_CONFIG": json.dumps(self.config), **changes},
        )

    def test_uses_locked_transport_and_streams_only_values(self):
        result = self.invoke()
        self.assertEqual(result.returncode, 0, result.stderr)
        request = (self.directory / "request").read_text()
        self.assertIn("--instance-os-user crmrelease", request)
        args = (self.directory / "args").read_text()
        for option in ("StrictHostKeyChecking=yes", "KnownHostsCommand=", "ClearAllForwardings=yes",
                       "open-tunnel", "--remote-port 22", "crmrelease@crm-release"):
            self.assertIn(option, args)
        self.assertNotIn(self.environment["REGISTRY_TOKEN"], request + args + result.stdout + result.stderr)
        fields = (self.directory / "fields").read_text().splitlines()
        hashes = [hashlib.sha256((ROOT / "deploy" / name).read_bytes()).hexdigest()
                  for name in ("cloud-rehearse.sh", "cloud-verify.sh")]
        self.assertEqual(fields, [self.environment["SHA"], self.environment["IMAGE"], *hashes,
                                  self.environment["GITHUB_ACTOR"], self.environment["REGISTRY_TOKEN"]])
        self.assertFalse(any(self.directory.rglob("key")))

    def test_invalid_target_or_trigger_never_sends_a_key(self):
        for bad in ({"SHA": "main"}, {"IMAGE": "ghcr.io/example/app:latest"},
                    {"GITHUB_EVENT_NAME": "pull_request"}, {"GITHUB_REF": "refs/heads/topic"},
                    {"GITHUB_ACTOR": "two\nlines"}, {"REGISTRY_TOKEN": ""}):
            with self.subTest(change=bad):
                self.assertNotEqual(self.invoke(**bad).returncode, 0)
        for field in self.config:
            with self.subTest(field=field):
                bad = {**self.config, field: "bad;false"}
                self.assertNotEqual(self.invoke(CRM_EC2_CONFIG=json.dumps(bad)).returncode, 0)
        self.assertFalse((self.directory / "request").exists())

    def test_refused_key_or_failed_host_command_fails_closed(self):
        self.stub("ssh", "exit 23")
        self.assertEqual(self.invoke().returncode, 23)
        self.stub("aws", 'echo \'{"Success":false}\'')
        self.assertEqual(self.invoke().returncode, 1)
        self.assertFalse(any(self.directory.rglob("key")))

    def test_only_known_ed25519_key_generates_trust(self):
        for operation, offered, kind, expected in [
            ("ORDER", "NONE", "NONE", ""),
            ("HOSTNAME", "SHA256:wrong", "ssh-ed25519", ""),
            ("HOSTNAME", FINGERPRINT, "ssh-rsa", ""),
            ("HOSTNAME", FINGERPRINT, "ssh-ed25519", "crm-release ssh-ed25519 publickey\n"),
        ]:
            with self.subTest(operation=operation, offered=offered, kind=kind):
                result = subprocess.run(
                    ["bash", str(SCRIPT), "known-hosts", operation, offered, kind, "publickey"],
                    env={**self.environment, "PINNED_FINGERPRINT": FINGERPRINT},
                    text=True, timeout=5, capture_output=True,
                )
                self.assertEqual(result.stdout, expected)
