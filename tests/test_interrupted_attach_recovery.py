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

    def test_inconclusive_transport_cannot_continue_pre_pci_startup(self):
        for present in (None, 1, "unknown"):
            with self.subTest(present=present):
                lifecycle = ConnectionReadinessLifecycle()
                lifecycle.update(ConnectionReadinessObservation(
                    sample_id="start", transport_present=True, transport_identity="transport:known"))
                status = lifecycle.update(ConnectionReadinessObservation(
                    sample_id="ambiguous", transport_present=present, transport_identity="transport:known"))
                self.assertEqual(status.code, "connection.transport_dropped_before_pci")
                self.assertTrue(lifecycle.requires_verified_absence)

    def test_partial_probe_can_interrupt_but_never_rearm_startup(self):
        lifecycle = ConnectionReadinessLifecycle()
        lifecycle.update(ConnectionReadinessObservation(
            sample_id="start", transport_present=True, transport_identity="transport:known"))
        lifecycle.observe_transport_gap()
        self.assertEqual(lifecycle.status().code, "connection.transport_dropped_before_pci")
        for sample in ("first", "second"):
            status = lifecycle.update(ConnectionReadinessObservation(
                sample_id=sample, transport_present=True, transport_identity="transport:known",
                pci_complete=True, g1_identity="gpu"))
            self.assertEqual(status.code, "connection.verified_absence_required")
            self.assertTrue(lifecycle.requires_verified_absence)
        lifecycle.update(ConnectionReadinessObservation(
            sample_id="absent", transport_absent_verified=True))
        self.assertFalse(lifecycle.requires_verified_absence)

    def test_gap_after_enumeration_does_not_invent_a_pre_pci_failure(self):
        lifecycle = ConnectionReadinessLifecycle()
        lifecycle.update(ConnectionReadinessObservation(
            sample_id="ready", transport_present=True, transport_identity="transport:known",
            pci_complete=True, g1_identity="gpu", link_up=True, driver_ready=True))
        lifecycle.observe_transport_gap()
        self.assertEqual(lifecycle.status().code, "connection.transport_unknown")
        self.assertEqual(lifecycle.status().topology_samples, 0)
        self.assertFalse(lifecycle.requires_verified_absence)
