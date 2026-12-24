"""Interrupted USB4 startup must stay blocked until verified removal."""
import unittest

from tests.test_connection_readiness import ConnectionReadinessLifecycle, ConnectionReadinessObservation


class InterruptedAttachTests(unittest.TestCase):
    def test_only_positive_absence_clears_the_interrupted_attach(self):
        lifecycle = ConnectionReadinessLifecycle()
        def sample(number, *, present=True, absent=False):
            lifecycle.update(ConnectionReadinessObservation(
                sample_id=str(number), transport_present=present,
                transport_identity="transport:known" if present else "",
                transport_absent_verified=absent))

        sample(1)
        self.assertFalse(lifecycle.requires_verified_absence)
        sample(2, present=False)
        self.assertTrue(lifecycle.requires_verified_absence)
        sample(3)
        self.assertTrue(lifecycle.requires_verified_absence)
        for i, (present, absent) in enumerate(((False, 1), (None, True), (False, None)), 4):
            sample(i, present=present, absent=absent)
            self.assertTrue(lifecycle.requires_verified_absence)
        sample(7, present=False, absent=True)
        self.assertFalse(lifecycle.requires_verified_absence)
