"""Run one named fixture group and require all discovered tests to pass."""

import argparse
import os
from pathlib import Path
import sys
import unittest


ROOT = Path(__file__).resolve().parents[1]
# Minimum counts from the verified Linux runs on 0ad4f57. A dropped module
# inside a wildcard group should be visible even if its siblings still run.
PRIVILEGED = {
    "installer": ("test_ally_deploy_helper.py", 28),
    "whole-dock": ("test_whole_dock*.py", 179),
    "dock-power": ("test_dock_power*.py", 62),
    "recovery": ("test_automatic_recovery_privileged.py", 12),
    "user-delivery": ("test_user_directory.py", 10),
}

# Explicit selection keeps local feedback independent of Linux procfs and root.
PORTABLE = (
    "test_build_profile_policy",
    "test_production_profile_main",
    "test_automatic_transition_consent",
    "test_transition_orchestrator",
    "test_transition_replay",
    "test_sleep_workflow",
    "test_canonical_sleep_replay_integration",
    "test_removal_safety",
    "test_safe_undock_readiness",
    "test_process_release",
    "test_guarded_process_release",
    "test_process_signal_adapter",
    "test_device_authorization_service",
    "test_support_bundle.SupportBundleTests",
    "test_support_submission",
    "test_required_tests",
)


def run_suite(suite, stream, minimum=1):
    expected = suite.countTestCases()
    if expected < minimum:
        print(f"Required at least {minimum} tests, discovered {expected}", file=stream)
        return False
    result = unittest.TextTestRunner(stream=stream, verbosity=2).run(suite)
    if result.testsRun != expected or result.skipped or result.expectedFailures:
        print(f"Required {expected} tests, ran {result.testsRun}, "
              f"skipped {len(result.skipped)}, expected failures {len(result.expectedFailures)}",
              file=stream)
        return False
    return result.wasSuccessful()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("group", choices=["portable", *PRIVILEGED])
    group = parser.parse_args(argv).group
    if group in PRIVILEGED and (sys.platform != "linux" or os.geteuid() != 0):
        raise SystemExit(f"{group} requires Linux root in an isolated CI environment")

    sys.path.insert(0, str(ROOT / "backend"))
    loader = unittest.TestLoader()
    minimum = 1
    if group == "portable":
        sys.path.insert(0, str(ROOT / "tests"))
        suite = loader.loadTestsFromNames(PORTABLE)
    else:
        pattern, minimum = PRIVILEGED[group]
        suite = loader.discover(str(ROOT / "tests"), pattern=pattern)
    return 0 if run_suite(suite, sys.stderr, minimum) else 1


if __name__ == "__main__":
    raise SystemExit(main())
