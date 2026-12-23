import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "deploy/cloud-ec2-rehearsal.sh"
WORKFLOW = ROOT / ".github/workflows/rehearsal-ec2.yml"


class RehearsalTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        for program, body in [
            ("aws", 'echo "$*" > "$TMPDIR/aws-request"\necho \'{"Success":true}\''),
            ("ssh", 'echo "$*" > "$TMPDIR/ssh-request"\ncat > "$TMPDIR/fields"'),
        ]:
            command = self.path / program
            command.write_text('#!/bin/bash\nset -eu\n[[ -z "${REGISTRY_TOKEN:-}${CRM_REHEARSAL_CONFIG:-}" ]]\n' + body + '\n')
            command.chmod(0o700)
        endpoint = "eice-" + "0" * 17
        self.config = dict(
            purpose="synthetic-rehearsal", workflowSha="a" * 40, region="us-west-2",
            instanceId="i-" + "1" * 17, zone="us-west-2a", endpointId=endpoint,
            endpointDns=endpoint + ".abc.ec2-instance-connect-endpoint.us-west-2.amazonaws.com",
            privateIp="192.0.2.7", fingerprint="SHA256:" + "A" * 43,
            roleArn="arn:aws:iam::123456789012:role/Test",
        )
        self.env = dict(
            PATH=str(self.path) + ":" + os.environ["PATH"], TMPDIR=str(self.path),
            GITHUB_REF="refs/heads/codex/aws-release-rehearsal", GITHUB_EVENT_NAME="push",
            GITHUB_WORKFLOW="Rehearse AWS release", GITHUB_REPOSITORY="SpeculativeTechnologies/CRM",
            GITHUB_SHA="a" * 40, AWS_REGION="us-west-2", GITHUB_ACTOR="sample-user",
            SHA="b" * 40, IMAGE="ghcr.io/speculativetechnologies/twenty@sha256:" + "c" * 64,
            REGISTRY_TOKEN="dummy-token", CRM_REHEARSAL_CONFIG=json.dumps(self.config),
        )

    def run_client(self, **changes):
        return subprocess.run(["bash", str(SCRIPT)], cwd=ROOT, env={**self.env, **changes},
                              capture_output=True, text=True, timeout=10)

    def test_rejects_wrong_context_before_aws(self):
        for key, value in [
            ("GITHUB_REF", "refs/heads/main"), ("GITHUB_SHA", "f" * 40),
            ("GITHUB_REPOSITORY", "other/CRM"), ("GITHUB_WORKFLOW", "Deploy to production"),
            ("GITHUB_EVENT_NAME", "pull_request"), ("IMAGE", "example:latest"),
            ("AWS_REGION", "us-east-1"), ("REGISTRY_TOKEN", ""),
            ("CRM_REHEARSAL_CONFIG", json.dumps({**self.config, "purpose": "production"})),
        ]:
            with self.subTest(key=key):
                self.assertNotEqual(self.run_client(**{key: value}).returncode, 0)
                self.assertFalse((self.path / "aws-request").exists())

    def test_dedicated_login_and_read_only_registry_transport(self):
        result = self.run_client()
        self.assertEqual(result.returncode, 0, result.stderr)
        aws = (self.path / "aws-request").read_text()
        ssh = (self.path / "ssh-request").read_text()
        self.assertIn("--instance-os-user crmrehearse", aws)
        self.assertIn("crmrehearse@crm-release", ssh)
        self.assertIn("StrictHostKeyChecking=yes", ssh)
        self.assertIn("deploy/cloud-ec2-release.sh known-hosts", ssh)
        self.assertNotIn("dummy-token", aws + ssh + result.stdout + result.stderr)
        self.assertEqual((self.path / "fields").read_text().splitlines()[-1], "dummy-token")
        self.assertFalse(any(self.path.rglob("key")))

    def test_rehearsal_config_is_passed_by_name_after_review(self):
        caller = WORKFLOW.with_name("rehearse-aws.yml").read_text()
        callee = WORKFLOW.read_text()
        self.assertIn("CRM_REHEARSAL_CONFIG: ${{ secrets.CRM_REHEARSAL_CONFIG }}", caller)
        self.assertIn("CRM_REHEARSAL_CONFIG:\n        required: true", callee)
        self.assertLess(callee.index("environment: ec2-rehearsal"), callee.index("secrets.CRM_REHEARSAL_CONFIG"))
        self.assertLess(callee.index("CONFIG:?"), callee.index("aws-actions/configure-aws-credentials"))

    def test_workflow_cannot_promote_or_write_release_records(self):
        workflow = WORKFLOW.with_name("rehearse-aws.yml").read_text() + WORKFLOW.read_text()
        self.assertIn("environment: ec2-rehearsal", workflow)
        self.assertIn("packages: read", workflow)
        self.assertIn("CRM_REHEARSAL_CONFIG", workflow)
        self.assertIn("artifact", workflow)
        for forbidden in ("environment: production", "CRM_EC2_CONFIG", "secrets: inherit",
                          "deployments: write", "contents: write", "packages: write",
                          "SLACK", "release-record.mjs publish", "release-record.mjs promote"):
            self.assertNotIn(forbidden, workflow)
