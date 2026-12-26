from __future__ import annotations

import ast
import json
import unittest
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]

from scripts.build_plugin import (  # noqa: E402
    BUILD_INFO_FILENAME,
    OUTPUT,
    PLUGIN_DIRECTORY,
    archive_mode,
    archive_name,
    included_files,
)


class DeckyContractTests(unittest.TestCase):
    def test_publish_image_uses_canonical_svg_listing_derivative(self):
        manifest = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["publish"]["image"], "https://raw.githubusercontent.com/ronnierosal/Re-Gear/main/docs/images/re-gear-listing-icon.png")
        logo = (ROOT / "docs/images/re-gear-listing-icon.png").read_bytes()
        self.assertEqual(logo[:8], b"\x89PNG\r\n\x1a\n")
        width, height = int.from_bytes(logo[16:20], "big"), int.from_bytes(logo[20:24], "big")
        self.assertEqual((width, height), (512, 512))
        self.assertEqual(logo[25], 6)  # RGBA, preserving transparent background.
        import hashlib
        provenance = json.loads((ROOT / "docs/images/re-gear-listing-icon.json").read_text(encoding="utf-8"))
        self.assertEqual(provenance["source"], "src/assets/regear-icon.svg")
        source = (ROOT / provenance["source"]).read_text(encoding="utf-8").replace("\r\n", "\n").encode()
        self.assertEqual(hashlib.sha256(source).hexdigest(), provenance["source_sha256_lf"])
        self.assertEqual(hashlib.sha256(logo).hexdigest(), provenance["output_sha256"])
        self.assertEqual(provenance["renderer"], "@resvg/resvg-js@2.6.2")

    def test_manifest_requests_root_for_observation_and_sleep_guard(self):
        manifest = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["name"], "Re-Gear")
        self.assertEqual(manifest["flags"], ["root"])
        self.assertEqual(manifest["api_version"], 1)
        self.assertIn("sleep safety", manifest["publish"]["description"].lower())

    def test_backend_exposes_only_documented_rpcs(self):
        path = ROOT / "main.py"
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        plugin = next(
            node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "Plugin"
        )
        public_methods = {
            node.name
            for node in plugin.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            and not node.name.startswith("_")
        }
        self.assertEqual(
            public_methods,
            {
                "get_snapshot",
                "get_usb4_native_diagnostic",  # Development-only pure-read RPC; production denies before composition.
                "classify_offline_details",
                "get_tdp_status",
                "set_tdp_enabled",
                "apply_tdp_limit",
                "restore_tdp_limit",
                "get_auto_tdp_status",
                "start_auto_tdp",
                "stop_auto_tdp",
                "get_auto_tdp_benchmark_status",
                "run_auto_tdp_benchmark",
                "cancel_auto_tdp_benchmark",
                "get_auto_tdp_preferences",
                "save_auto_tdp_preference",
                "get_peripheral_status",
                "get_action_history",
                "get_device_authorization_status",
                "acknowledge_device_authorization",
                "decline_device_authorization",
                "confirm_device_authorization",
                "get_automatic_dock_status",
                "set_automatic_dock_enabled",
                "get_link_recovery_status",
                "execute_link_recovery",
                "get_docked_igpu_status",
                "acknowledge_docked_igpu_status",
                "get_diagnostic_logging_status",
                "enable_diagnostic_logging",
                "disable_diagnostic_logging",
                "preview_support_bundle",
                "save_support_bundle",
                "preview_presentation_preparation",
                "approve_presentation_preparation",
                "prepare_presentation_integration",
                "preview_supervised_tv_switch",
                "approve_supervised_tv_switch",
                "execute_supervised_tv_switch",
                "approve_supervised_portable_switch",
                "approve_supervised_portable_vulkan_trial",
                "approve_supervised_portable_graphics_trial",
                "approve_supervised_steam_trial_preparation",
                "prepare_supervised_steam_trial_integration",
                "execute_supervised_portable_switch",
                "approve_safe_disconnect_shutdown",
                "execute_safe_disconnect_shutdown",
                "acknowledge_supervised_tv_switch",
                "get_supervised_tv_switch_status",
                "get_transition_journal_status",
                "acknowledge_sleep_journal",
                "get_process_release_status",
                "preview_process_release",
                "approve_process_release",
                "execute_process_release",
                "acknowledge_process_release",
                "get_egpu_disconnect_status",
                "execute_egpu_disconnect",
                "cancel_egpu_shutdown",
                "remember_game_close_choice",
                "forget_game_close_choice",
                "take_pending_relaunch",
                "get_sleep_readiness",
                "take_pending_sleep",
            },
        )
        source = path.read_text(encoding="utf-8")
        self.assertIn("PosixProcessSignalAdapter", source)
        self.assertIn("ProcessReleaseApprovalStore", source)
        self.assertIn("GuardedProcessReleaseService", source)
        self.assertIn("ProcessReleaseRunner", source)
        self.assertIn("RootOwnedRuntimeState", source)
        self.assertIn("PresentationTransitionMechanism", source)
        self.assertIn("audio=self._audio_handoff_service()", source)
        self.assertIn("PipeWireCommandRunner", source)
        self.assertIn("PortableAudioStateStore", source)
        self.assertIn("SafeDisconnectShutdownService", source)
        self.assertIn("SystemPowerCommandRunner", source)
        self.assertIn("SupervisedPresentationTransitionService", source)
        self.assertIn("TransitionOrchestrator", source)
        self.assertIn("config=PresentationConfigStore(presentation_state_root)", source)
        self.assertNotIn("config=PresentationConfigStore(journal_root)", source)
        promotion_source = (
            ROOT / "backend" / "regear" / "application" / "docked_igpu_promotion.py"
        ).read_text(encoding="utf-8")
        promotion_tree = ast.parse(promotion_source)
        self.assertFalse(
            any(
                isinstance(node, ast.ImportFrom)
                and node.level == 1
                and node.module == "supervised_transition"
                for node in promotion_tree.body
            ),
            "watch-only production import must not load supervised transition code",
        )
        self.assertTrue(
            any(
                isinstance(node, ast.If)
                and isinstance(node.test, ast.Name)
                and node.test.id == "TYPE_CHECKING"
                for node in promotion_tree.body
            )
        )

    def test_no_argument_rpcs_accept_deckys_request_placeholder(self):
        tree = ast.parse((ROOT / "main.py").read_text(encoding="utf-8"))
        plugin = next(
            node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "Plugin"
        )
        no_argument_rpcs = {
            "get_snapshot",
            "get_usb4_native_diagnostic",
            "get_peripheral_status",
            "get_action_history",
            "get_automatic_dock_status",
            "get_link_recovery_status",
            "get_diagnostic_logging_status",
            "disable_diagnostic_logging",
            "get_docked_igpu_status",
            "acknowledge_docked_igpu_status",
            "preview_support_bundle",
            "preview_presentation_preparation",
            "approve_presentation_preparation",
            "preview_supervised_tv_switch",
            "approve_supervised_tv_switch",
            "approve_supervised_portable_switch",
            "approve_safe_disconnect_shutdown",
            "get_supervised_tv_switch_status",
            "get_transition_journal_status",
            "get_process_release_status",
        }
        methods = {
            node.name: node
            for node in plugin.body
            if isinstance(node, ast.AsyncFunctionDef)
        }
        for name in no_argument_rpcs:
            with self.subTest(name=name):
                arguments = methods[name].args
                self.assertEqual([item.arg for item in arguments.args], ["self", "_request"])
                self.assertEqual(len(arguments.defaults), 1)

    def test_frontend_has_explicit_supervised_transition_rpcs(self):
        source = (ROOT / "src" / "backend.ts").read_text(encoding="utf-8")
        self.assertIn('callable<[], SnapshotPayload>("get_snapshot")', source)
        self.assertIn('"get_docked_igpu_status"', source)
        self.assertIn('"acknowledge_docked_igpu_status"', source)
        self.assertIn('"get_diagnostic_logging_status"', source)
        self.assertIn('"get_action_history"', source)
        self.assertIn('"get_automatic_dock_status"', source)
        self.assertIn('"set_automatic_dock_enabled"', source)
        self.assertIn('"enable_diagnostic_logging"', source)
        self.assertIn('"disable_diagnostic_logging"', source)
        self.assertIn('"preview_support_bundle"', source)
        self.assertIn('"preview_presentation_preparation"', source)
        self.assertIn('"approve_presentation_preparation"', source)
        self.assertIn('"prepare_presentation_integration"', source)
        self.assertIn('"preview_supervised_tv_switch"', source)
        self.assertIn('"approve_supervised_tv_switch"', source)
        self.assertIn('"execute_supervised_tv_switch"', source)
        self.assertIn('"approve_supervised_portable_switch"', source)
        self.assertIn('"execute_supervised_portable_switch"', source)
        self.assertIn('"approve_safe_disconnect_shutdown"', source)
        self.assertIn('"execute_safe_disconnect_shutdown"', source)
        self.assertIn('"acknowledge_supervised_tv_switch"', source)
        self.assertIn('"get_supervised_tv_switch_status"', source)
        self.assertIn('"get_transition_journal_status"', source)
        self.assertIn('"acknowledge_sleep_journal"', source)
        ui_source = (ROOT / "src" / "index.tsx").read_text(encoding="utf-8")
        self.assertIn("showPresentationPreparationBlocked", ui_source)
        self.assertIn('title: "Display validation is not ready"', ui_source)
        self.assertIn("Re-Gear will not replace it.", ui_source)
        self.assertIn('"get_process_release_status"', source)
        self.assertIn('"preview_process_release"', source)
        self.assertIn('"approve_process_release"', source)
        self.assertIn('"execute_process_release"', source)
        self.assertIn('"acknowledge_process_release"', source)
        self.assertIn('"save_support_bundle"', source)
        for forbidden in (
            "apply_transition",
            "switch_display",
            "signal_process",
            "force_close",
            "graceful_evidence",
        ):
            self.assertNotIn(forbidden, source.lower())

    def test_support_bundle_save_requires_a_preview_token_and_no_path(self):
        source = (ROOT / "src" / "backend.ts").read_text(encoding="utf-8")
        self.assertIn("callable<[string], SupportBundleSavePayload>", source)
        self.assertNotIn("saveSupportBundle = callable<[string, string]", source)

    def test_verbose_logging_ui_has_only_bounded_confirmed_choices(self):
        source = (ROOT / "src" / "index.tsx").read_text(encoding="utf-8")
        backend = (ROOT / "src" / "backend.ts").read_text(encoding="utf-8")

        self.assertIn('strTitle="Enable verbose Re-Gear diagnostics?"', source)
        self.assertIn('strOKButtonText="Enable"', source)
        self.assertIn("Logs stay on this handheld unless you separately preview", source)
        for duration in ("30_minutes", "1_hour", "2_hours", "until_reboot"):
            self.assertIn(f'"{duration}"', source)
            self.assertIn(f'"{duration}"', backend)
        self.assertNotIn('"forever"', source)
        self.assertNotIn('"forever"', backend)

    def test_disconnect_activation_owns_one_canonical_request(self):
        """Native duplicate presses share one operation and its one-use request.

        Executed same-tick admission and reopen/pending non-replay behavior is
        covered by the native/WholeDock frontend tests; this gate pins the
        production composition rather than the retired legacy launcher.
        """
        source = (ROOT / "src" / "quick-access" / "expanded-command-center" / "native.tsx").read_text(encoding="utf-8")
        # Safe Disconnect, physical-unplug sleep, and shutdown share the
        # verified owner. The owner distinguishes an activation consumed by a
        # mount from a request durably admitted for submission.
        press = source[source.index('  function disconnect(intent: DockIntent = "disconnect_only") {'):source.index("  function View(")]
        self.assertIn("if(stopped||operation||!modal) return", press)
        self.assertLess(press.index("if(stopped||operation||!modal)"), press.index("showModal("))
        self.assertIn('"available"|"consumed"|"submitted"', press)
        self.assertIn('if(startState!=="available")return false', press)
        self.assertIn('startState="consumed"', press)
        self.assertIn('markSubmitted:', press)
        self.assertIn('startState="submitted"', press)
        self.assertLess(press.index('startState="consumed"'), press.index("showModal("))
        self.assertIn("intent={intent}", press)
        self.assertIn('disconnect("sleep")', source)
        self.assertIn('disconnect("shutdown")', source)
        self.assertIn("startRequest={startRequest}", press)
        self.assertIn("operationGeneration!==operationToken", press)
        self.assertIn("fnOnClose:hide", press)

    def test_expanded_menu_refuses_a_payload_this_build_cannot_read(self):
        """A schema the sleep preflight rejects is not a fresh observation.

        ``observationFromSnapshotEvidence`` refuses anything but schema 3 and
        fails closed. Without the same check here, one observation would have
        two gates disagreeing about whether it may be acted on.
        """
        source = (ROOT / "src" / "index.tsx").read_text(encoding="utf-8")
        self.assertIn("const READABLE_SNAPSHOT_SCHEMA = 3;", source)
        self.assertIn(
            "payload?.snapshot.schema_version === READABLE_SNAPSHOT_SCHEMA", source,
        )
        start = source.index("const menuFresh =")
        self.assertIn("menuSchemaReadable", source[start:start + 200])

    def test_performance_readings_do_not_inherit_snapshot_freshness(self):
        """Two transports, and neither may vouch for the other.

        Performance responses carry no device observation timestamp, so their
        owner bounds their lifetime from the request that fetched them and
        reports null on expiry. Publishing them behind the snapshot's age
        gate would render a power limit that expired minutes ago as current,
        because an unrelated GPU sample happened to be recent.
        """
        source = (ROOT / "src" / "index.tsx").read_text(encoding="utf-8")
        start = source.index("publishTiles({")
        end = source.index("});", start)
        published = source[start:end]
        self.assertIn("performanceFresh:", published)
        # Derived from the owner's own readings, not from the snapshot gate.
        self.assertIn(
            "performanceFresh: performance.manual !== null || performance.auto !== null",
            published,
        )
        self.assertNotIn("performance: menuFresh", published)
        # The consumer gates the two independently.
        tile_source = (ROOT / "src" / "quick-access" / "expanded-command-center"
                       / "tile-source.ts").read_text(encoding="utf-8")
        self.assertIn("const performanceFresh = readings.performanceFresh === true;", tile_source)
        self.assertIn("performanceFresh && readings.performance", tile_source)
        self.assertNotIn("fresh && readings.performance", tile_source)

    def test_display_target_is_graded_by_the_shared_mapping(self):
        """The tile may not re-derive a reading the presentation module owns.

        A second copy of the mapping is a second copy of the safety argument,
        and the copy that drifts is the one nobody is reading. The eGPU tab
        grades this field through ``evidence(..., confidence)``; the Quick
        Access tile must not state the same observation as fact.
        """
        source = (ROOT / "src" / "index.tsx").read_text(encoding="utf-8")
        self.assertIn("displayTargetEvidence(snapshot.displays)", source)
        # No local re-derivation of the same reading.
        self.assertNotIn('{ text: "External", known: true }', source)
        mapping = (ROOT / "src" / "quick-access" / "modules" / "egpu-presentation.ts").read_text(
            encoding="utf-8")
        self.assertIn("export function displayTargetEvidence(", mapping)
        self.assertIn('display.confidence === "verified"', mapping)

    def test_attempted_sleep_warning_requires_acknowledgement(self):
        source = (ROOT / "src" / "index.tsx").read_text(encoding="utf-8")
        start = source.index("function showBlockedAttempt(")
        end = source.index("export default definePlugin", start)
        warning = source[start:end]
        # The dialog renders through the shared Re-Gear wrapper. Pinning the
        # call site alone would pass for a wrapper that accepted the props and
        # dropped them, so pin what the wrapper actually does with them: it
        # spreads the rest onto the native dialog, and it renders the
        # description it deliberately intercepts rather than forwarding.
        self.assertIn("<EgpuConfirmModal", warning)
        self.assertIn("strDescription={warning.body}", warning)
        adapter = (ROOT / "src" / "egpu-confirm-modal.tsx").read_text(encoding="utf-8")
        self.assertIn("<ConfirmModal", adapter)
        self.assertIn("{...props}", adapter)
        self.assertIn("{strDescription", adapter)
        self.assertIn('strOKButtonText="OK"', warning)
        self.assertIn("bAlertDialog={true}", warning)
        self.assertIn("bDisableBackgroundDismiss={true}", warning)
        self.assertIn("bHideCloseIcon={true}", warning)
        self.assertIn("BLOCKED_ATTEMPT_MODAL_DELAY_MS", source)
        self.assertIn("window.setTimeout", source)
        self.assertIn("window.clearTimeout", source)
        self.assertIn("bNeverPopOut: true", warning)
        self.assertIn("    window,\n    { strTitle", warning)
        self.assertNotIn("    undefined,\n    { strTitle", warning)

    def test_decky_archive_has_one_top_level_plugin_directory(self):
        self.assertEqual(PLUGIN_DIRECTORY, "Re-Gear")
        self.assertEqual(
            archive_name(ROOT / "plugin.json"),
            f"{PLUGIN_DIRECTORY}/plugin.json",
        )
        if OUTPUT.is_file():
            with zipfile.ZipFile(OUTPUT) as archive:
                top_levels = {name.split("/", 1)[0] for name in archive.namelist()}
                self.assertEqual(top_levels, {PLUGIN_DIRECTORY})
                self.assertIn(f"{PLUGIN_DIRECTORY}/plugin.json", archive.namelist())
                self.assertIn(
                    f"{PLUGIN_DIRECTORY}/{BUILD_INFO_FILENAME}", archive.namelist()
                )

    def test_gamescope_shim_is_packaged_as_executable(self):
        wrapper = ROOT / "bin" / "gamescope"
        self.assertIn(wrapper, included_files())
        self.assertEqual(archive_mode(wrapper) & 0o777, 0o755)

    def test_ci_exposes_only_a_bounded_validation_artifact(self):
        source = (ROOT / ".github" / "workflows" / "ci.yml").read_text(
            encoding="utf-8"
        )
        self.assertRegex(
            source,
            r"(?m)^ +- name: Upload controlled validation artifact\n"
            r" +uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9(?: +#.*)?$",
        )
        self.assertIn("retention-days: 14", source)
        self.assertIn("out/source-revision.txt", source)
        self.assertIn("out/SHA256SUMS.txt", source)
        self.assertIn("scripts/verify_validation_artifact.py", source)
        self.assertNotIn("action-gh-release", source)
        self.assertNotIn("gh release", source.lower())


if __name__ == "__main__":
    unittest.main()
