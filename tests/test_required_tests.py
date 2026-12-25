"""Regressions for the required CI suites and their workflow entry points."""

import io
from pathlib import Path
import re
import subprocess
import sys
import unittest
from unittest.mock import patch

from scripts import run_required_tests as gate


ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"


class RequiredSuiteTests(unittest.TestCase):
    def test_only_complete_success_counts(self):
        class Fixtures(unittest.TestCase):
            def test_pass(self):
                pass

            def test_failure(self):
                self.fail("fixture failure")

            def test_error(self):
                raise RuntimeError("fixture error")

            def test_skip(self):
                self.skipTest("platform unavailable")

            @unittest.expectedFailure
            def test_expected_failure(self):
                self.fail("known failure")

            @unittest.expectedFailure
            def test_unexpected_success(self):
                pass

        for methods in [[], ["failure"], ["error"], ["skip"], ["pass", "skip"],
                        ["expected_failure"], ["unexpected_success"],
                        ["pass"]]:
            with self.subTest(methods=methods):
                suite = unittest.TestSuite(Fixtures("test_" + name) for name in methods)
                self.assertEqual(gate.run_suite(suite, io.StringIO()), methods == ["pass"])

    def test_partial_discovery_and_early_stop_both_fail(self):
        class StopEarly(unittest.TestSuite):
            def run(self, result, debug=False):
                next(iter(self)).run(result)
                result.stop()
                return result

        case = unittest.FunctionTestCase(lambda: None)
        self.assertFalse(gate.run_suite(unittest.TestSuite([case]), io.StringIO(), minimum=2))
        self.assertFalse(gate.run_suite(StopEarly([case, case]), io.StringIO()))

    def test_privileged_groups_refuse_before_discovery_without_linux_root(self):
        for platform, uid in [("darwin", 0), ("linux", 1000)]:
            with patch.object(sys, "platform", platform), \
                    patch.object(gate.os, "geteuid", return_value=uid, create=True), \
                    patch.object(unittest.TestLoader, "discover") as discover:
                for group in gate.PRIVILEGED:
                    with self.subTest(group=group, platform=platform), self.assertRaises(SystemExit):
                        gate.main([group])
                discover.assert_not_called()

    def test_unknown_group_cannot_supply_a_discovery_pattern(self):
        result = subprocess.run(
            [sys.executable, "-m", "scripts.run_required_tests", "test_*.py"],
            cwd=ROOT, capture_output=True, text=True, timeout=15,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("invalid choice", result.stderr)


class WorkflowTests(unittest.TestCase):
    def test_all_required_groups_run_in_their_own_workflow(self):
        for filename, groups in (
            ("ci.yml", ["installer", "whole-dock", "dock-power", "recovery"]),
            ("privileged-user-delivery.yml", ["user-delivery"]),
        ):
            source = (WORKFLOWS / filename).read_text(encoding="utf-8")
            self.assertCountEqual(re.findall(
                r'(?m)^\s*(?:run: )?sudo "\$\(command -v python\)" -m scripts\.run_required_tests (\S+)$',
                source), groups)
            uses = re.findall(r"(?m)^\s*(?:- )?uses:\s*(\S+)", source)
            self.assertTrue(uses)
            for action in uses:
                self.assertRegex(action, r"^[\w.-]+/[\w.-]+@[0-9a-f]{40}$")
            if filename == "ci.yml":
                self.assertTrue(any(item.startswith("actions/upload-artifact@") for item in uses))
                self.assertRegex(source, r"umask 0022\s+python -m unittest discover -s tests -v")
                self.assertIn("--require-hashes -r scripts/requirements-ci.txt", source)
                self.assertIn("pnpm install --frozen-lockfile", source)
