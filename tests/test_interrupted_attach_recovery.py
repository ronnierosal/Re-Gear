"""Interrupted USB4 startup must stay blocked until verified removal."""
import asyncio
import unittest

from tests import test_automatic_recovery_lifecycle as fixtures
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

    def test_ambiguous_removal_cannot_replenish_either_recovery_budget(self):
        case = fixtures.AutomaticRecoveryLifecycleTests()
        self.addCleanup(case.doCleanups)
        case.setUp()
        plugin = case.plugin
        plugin._connection_readiness = ConnectionReadinessLifecycle(lambda: case.state.now)
        del plugin._observe_connection_readiness  # Exercise the real observation and dispatch paths.
        case.topology.g1_identity = ""
        case.topology.driver_ready = case.topology.link_applicable = case.topology.hdmi_ready = False
        plugin._link_recovery, _ = fixtures.service(case.commands, [], watch=0)

        async def poll(now, present=True, absent=False):
            case.state.now = now
            case.current.sample_id = str(now)
            case.topology.transport_present = present
            case.topology.transport_absent_verified = absent
            case.topology.transport_identity = "transport:known" if present else ""
            await plugin._observe_connection_readiness(case.current)
            await plugin._maybe_automatic_link_recovery(case.current, True)

        async def replay():
            await poll(0, False, True)
            for now in (1, 11, 12, 22):
                await poll(now)
            self.assertEqual(case.commands.calls, [fixtures.RESTART, fixtures.RESTART])
            # An incomplete read must not manufacture a new attachment for any
            # consumer, even when a flag looks truthy or falsy in Python.
            for now, pair in enumerate(((False, 1), (None, True), (False, "unknown"),
                                        (0, True), (1, False)), 23):
                with self.subTest(flags=pair):
                    await poll(now, *pair)
                    observed = plugin._last_readiness_observation
                    self.assertIs(observed.transport_present, False)
                    self.assertIs(observed.transport_absent_verified, False)
                    self.assertTrue(plugin._connection_readiness.requires_verified_absence)
                    self.assertTrue(plugin._link_recovery.attempted)
                    self.assertEqual(plugin._automatic_link_recovery.attempts, 2)
            await poll(28)
            await poll(38)
            self.assertEqual(len(case.commands.calls), 2)
            await poll(39, False, True)
            self.assertFalse(plugin._link_recovery.attempted)
            self.assertEqual(plugin._automatic_link_recovery.attempts, 0)
            await poll(40)
            await poll(50)
            self.assertEqual(case.commands.calls, [fixtures.RESTART] * 3)

        asyncio.run(replay())
