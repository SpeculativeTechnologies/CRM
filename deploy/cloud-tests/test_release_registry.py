import json
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest


WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/check-release-registry.yml"
SHA = "a" * 40
IMAGE = "ghcr.io/example/app@sha256:" + "b" * 64
RUN = "https://github.com/example/app/actions/runs/42"


class RegistryCheckTests(unittest.TestCase):
    def setUp(self):
        self.records = [
            {"id": 3, "sha": SHA, "payload": {"kind": "production-artifact", "sha": SHA, "image": IMAGE}},
            {"id": 2, "sha": SHA, "payload": {}},
        ]
        self.statuses = [{"state": "inactive"}, {"state": "success", "log_url": RUN}]
        self.job = {"state": "success", "log_url": RUN + "/job/123"}

    def verify(self, accepted):
        # Exercise the workflow itself. The read-only job deliberately never checks out PR code.
        script = textwrap.dedent(WORKFLOW.read_text().split("        run: |\n", 1)[1])
        stubs = r"""
gh() {
  case "$2" in
    */git/ref/heads/production-target) printf '{"object":{"sha":"%s"}}' "$TARGET" ;;
    */deployments\?*) echo "$RECORDS" ;;
    */deployments/3/statuses*) echo "$STATUSES" ;;
    */deployments/2/statuses*) echo "$JOB" ;;
    *) exit 99 ;;
  esac | jq -r "${4:-.}"
}
docker() {
  echo "$*" >> "$TMPDIR/calls"
  case "$1" in
    login) cat >/dev/null ;;
    manifest) echo '{"os":"linux","architecture":"amd64"}' ;;
    *) exit 99 ;;
  esac
}
"""
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run(
                ["bash", "-c", stubs + script], capture_output=True, text=True, timeout=10,
                env={"PATH": os.environ["PATH"], "TMPDIR": directory, "GITHUB_REPOSITORY": "example/app",
                     "GITHUB_SERVER_URL": "https://github.com", "GITHUB_ACTOR": "test", "GH_TOKEN": "stub",
                     "TARGET": SHA, "RECORDS": json.dumps(self.records),
                     "STATUSES": json.dumps(self.statuses), "JOB": json.dumps([self.job])},
            )
            calls = Path(directory) / "calls"
            if accepted:
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("manifest inspect --verbose " + IMAGE, calls.read_text())
            else:
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(calls.exists(), "Registry access must follow deployment validation")

    def test_successful_artifact_requires_no_environment_fallback(self):
        self.statuses.pop(0)
        self.records.pop()
        self.verify(True)

    def test_inactive_success_requires_matching_successful_environment_job(self):
        self.verify(True)
        self.job["log_url"] = RUN + "0/job/123"
        self.verify(False)
        self.job.update(log_url=RUN + "/job/123", state="failure")
        self.verify(False)

    def test_never_uses_an_older_success_after_a_failed_or_pending_attempt(self):
        for state in ("failure", "error", "pending", "in_progress"):
            with self.subTest(state=state):
                self.statuses[0]["state"] = state
                self.verify(False)
        self.statuses.insert(0, {"state": "inactive"})
        self.verify(False)

    def test_rejects_unrelated_or_missing_evidence(self):
        self.records[1]["sha"] = "c" * 40
        self.verify(False)
        self.records[1]["sha"] = SHA
        self.records[0]["payload"]["sha"] = "d" * 40
        self.verify(False)
        self.records[0]["payload"]["sha"] = SHA
        self.statuses.pop()
        self.verify(False)

    def test_rejects_an_unpinned_image_even_after_success(self):
        self.statuses.pop(0)
        self.records[0]["payload"]["image"] = "ghcr.io/example/app:latest"
        self.verify(False)

    def test_rejects_a_run_outside_this_repository(self):
        other = "https://github.com/example/other/actions/runs/42"
        self.statuses[1]["log_url"] = other
        self.job["log_url"] = other + "/job/123"
        self.verify(False)
