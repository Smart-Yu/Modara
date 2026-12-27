"""Portable receiver regression suite. All generated packages/projects stay in .build/receiver."""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import struct
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
RECEIVER = ROOT / "src-tauri/src/delivery/import_project.py"
SCRATCH = ROOT / ".build/receiver"
GODOT = os.environ.get("MODARA_TEST_GODOT")
ASSET = "P1_A1"
LIBRARY = "a" * 32


def save(path, obj):
    path.write_text(json.dumps(obj), encoding="utf-8")


def snapshot(directory):
    return {p.relative_to(directory): p.read_bytes() if p.is_file() else None
            for p in directory.rglob("*")}


class Receiver(unittest.TestCase):
    def setUp(self):
        SCRATCH.mkdir(parents=True, exist_ok=True)
        scratch = tempfile.TemporaryDirectory(dir=SCRATCH)
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.project = self.root / "项目 folder"
        self.project.mkdir()
        self.receipt = self.project / ".modara" / (ASSET + ".json")
        self.out = self.project / "Modara" / ASSET

    def unity(self):
        (self.project / "Assets").mkdir()
        (self.project / "ProjectSettings").mkdir()
        (self.project / "ProjectSettings/ProjectVersion.txt").write_text("m_EditorVersion: 6000")
        self.out = self.project / "Assets/Modara" / ASSET

    def godot(self):
        (self.project / "project.godot").write_text(
            'config_version=5\n[application]\nconfig/name="Modara Receiver Test"\n'
            '[rendering]\nrenderer/rendering_method="gl_compatibility"\n', encoding="utf-8")

    def package(self, version, target="custom", *, data=None, texture=b"rgb", **fields):
        package = Path(tempfile.mkdtemp(dir=self.root))
        shutil.copyfile(RECEIVER, package / RECEIVER.name)
        model = "payload/hero." + ("fbx" if target in ("unity", "unreal") else "glb")
        payload = {model: data if data is not None else str(version).encode()}
        if texture:
            payload["payload/T/base.png"] = texture
        files = []
        for name, content in payload.items():
            dest = package / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(content)
            files.append(dict(path=name, role="model" if name == model else "texture",
                              bytes=len(content), sha256=hashlib.sha256(content).hexdigest()))
        manifest = dict(schema="modara.delivery/1", libraryId=LIBRARY, assetId=ASSET,
                        projectId=1, revision=100 - version, versionNumber=version,
                        versionId=200 + version, target=target, entry=model, files=files)
        manifest.update(fields)
        save(package / "manifest.json", manifest)
        return package

    def cli(self, package, *args, code=0):
        proc = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8",
                               str(package / RECEIVER.name), *args],
                              capture_output=True, text=True, encoding="utf-8", timeout=30)
        self.assertEqual(proc.returncode, code, proc.stdout + proc.stderr)
        return proc.stdout.strip()

    def sync(self, package, status, *, dry=False):
        args = ["--sync", "--project", self.project] + (["--dry-run"] if dry else [])
        before = snapshot(self.project)
        code = {"conflict": 2, "error": 1}.get(status, 0)
        result = json.loads(self.cli(package, *args, code=code))
        self.assertEqual(result["status"], status, result)
        self.assertIs(result["dryRun"], dry)
        if dry or status in ("unchanged", "conflict", "error"):
            self.assertEqual(snapshot(self.project), before)
        return result

    def test_create_dry_run_update_and_repeat(self):
        one = self.package(1)
        two = self.package(2)
        self.sync(one, "create", dry=True)
        first = self.sync(one, "create")
        entry = self.out / "hero.glb"
        self.assertEqual(Path(first["entry"]), entry)
        self.assertEqual(Path(first["receipt"]), self.receipt)
        self.assertEqual(entry.read_bytes(), b"1")
        self.assertEqual(json.loads(self.receipt.read_text())["versionNumber"], 1)
        self.sync(one, "unchanged")
        stamp = (self.out / "T/base.png").stat().st_mtime_ns
        self.sync(two, "update", dry=True)
        second = self.sync(two, "update")
        self.assertEqual(second["changed"], ["hero.glb"])
        self.assertEqual(second["entry"], first["entry"])
        receipt = json.loads(self.receipt.read_text())
        self.assertEqual(receipt["changed"], second["changed"])
        self.assertEqual(receipt["files"][0]["sha256"], hashlib.sha256(b"2").hexdigest())
        self.assertNotIn(str(self.root), json.dumps(receipt))
        self.assertEqual((self.out / "T/base.png").stat().st_mtime_ns, stamp)
        self.assertEqual(entry.read_bytes(), b"2")
        self.sync(two, "unchanged")
        self.sync(one, "conflict")

    def test_legacy_packages_still_verify_and_create_fresh_folders(self):
        self.unity()
        pack = self.package(1, "unity")
        path = pack / "manifest.json"
        old = json.loads(path.read_text())
        for key in ("versionId", "versionNumber", "libraryId"):
            del old[key]
        save(path, old)
        self.assertEqual(json.loads(self.cli(pack, "--verify"))["verified"], 2)
        self.sync(pack, "conflict")
        first = Path(self.cli(pack, "--project", self.project))
        second = Path(self.cli(pack, "--project", self.project))
        self.assertTrue(first.is_file() and second.is_file())
        self.assertNotEqual(first.parent, second.parent)
        self.assertFalse(self.receipt.exists())
        self.assertEqual(json.loads(self.cli(self.package(1)))["target"], "custom")

    def test_wrong_project_and_invalid_modes(self):
        pack = self.package(1, "unity")
        self.sync(pack, "error")
        self.unity()
        self.sync(self.package(1, "godot"), "error")
        self.sync(self.package(1, "custom"), "error")
        self.sync(self.package(1, "unreal"), "error")
        self.cli(pack, "--dry-run", "--project", self.project, code=2)
        self.cli(pack, "--sync", "--verify", code=2)
        self.assertFalse(self.out.parent.exists())

    def test_fresh_folder_collision_and_missing_receipt(self):
        one = self.package(1)
        self.out.mkdir(parents=True)
        (self.out / "other.txt").write_bytes(b"mine")
        self.sync(one, "conflict")
        self.out.rename(self.out.with_name("UserFolder"))
        self.sync(one, "create")
        self.receipt.unlink()
        self.sync(self.package(2), "conflict")

    def test_stale_unversioned_foreign_and_divergent_snapshots(self):
        self.sync(self.package(1), "create")
        for bad in [dict(libraryId="b" * 32), dict(versionNumber=True),
                    dict(versionNumber=0), dict(versionId=None), dict(versionId=201),
                    dict(libraryId=None), dict(assetId="../outside"), dict(projectId=5)]:
            with self.subTest(bad=bad):
                self.sync(self.package(2, **bad), "conflict")
        self.sync(self.package(1, data=b"other"), "conflict")
        self.sync(self.package(1, versionId=399), "conflict")
        self.sync(self.package(1, revision=1000), "unchanged")
        self.sync(self.package(2, data=b"1"), "update")
        self.sync(self.package(1), "conflict")
        self.sync(self.package(3, assetId="P1_M7"), "create")

    def test_modified_deleted_and_replaced_local_files(self):
        one, two = self.package(1), self.package(2)
        self.sync(one, "create")
        texture = self.out / "T/base.png"
        texture.write_bytes(b"new")
        self.sync(one, "conflict")
        self.sync(two, "conflict", dry=True)
        self.sync(two, "conflict")
        texture.unlink()
        self.sync(two, "conflict")
        texture.mkdir()
        self.sync(two, "conflict")

    def test_unity_preserves_meta_users_files_and_removed_textures(self):
        self.unity()
        self.sync(self.package(1, "unity"), "create")
        for path in ("hero.fbx.meta", "T/base.png.meta", "T.meta", "custom.prefab"):
            (self.out / path).write_bytes(b"mine")
        self.sync(self.package(2, "unity", texture=b"red"), "update")
        self.assertEqual((self.out / "T/base.png").read_bytes(), b"red")
        report = self.sync(self.package(3, "unity", texture=None), "update")
        self.assertEqual(report["retained"], ["T/base.png"])
        self.assertEqual(json.loads(self.receipt.read_text())["retained"], ["T/base.png"])
        self.assertEqual((self.out / "T/base.png").read_bytes(), b"red")
        self.assertEqual((self.out / "hero.fbx").read_bytes(), b"3")
        for path in ("hero.fbx.meta", "T/base.png.meta", "T.meta", "custom.prefab"):
            self.assertEqual((self.out / path).read_bytes(), b"mine")
        self.sync(self.package(4, "unity"), "conflict")

    def test_new_dependency_collision_and_orphan_meta(self):
        self.unity()
        self.sync(self.package(1, "unity", texture=None), "create")
        (self.out / "T").mkdir()
        tex = self.out / "T/base.png"
        tex.write_bytes(b"user")
        two = self.package(2, "unity")
        self.sync(two, "conflict")
        tex.rename(tex.with_suffix(".png.meta"))
        self.sync(two, "conflict")
        tex.with_suffix(".png.meta").unlink()
        self.assertEqual(self.sync(two, "update")["added"], ["T/base.png"])

    def sync_godot(self, package, status):
        config = self.project / "project.godot"
        original = config.read_bytes()
        self.sync(package, status)
        self.assertEqual(config.read_bytes(), original, "Receiver changed project.godot during " + status)

    def test_godot_preserves_import_settings_and_rejects_renamed_entry(self):
        self.godot()
        self.sync_godot(self.package(1, "godot"), "create")
        sidecar = self.out / "hero.glb.import"
        sidecar.write_bytes(b"settings")
        self.sync_godot(self.package(2, "godot"), "update")
        self.assertEqual(sidecar.read_bytes(), b"settings")
        three = self.package(3, "godot")
        (three / "payload/hero.glb").rename(three / "payload/renamed.glb")
        path = three / "manifest.json"
        path.write_text(path.read_text().replace("hero.glb", "renamed.glb"))
        self.sync(three, "conflict")

    def test_untrusted_paths_and_tampering(self):
        pack = self.package(1)
        (pack / "payload/hero.glb").write_bytes(b"x")
        self.sync(pack, "error")
        self.cli(pack, "--verify", code=1)
        (pack / "payload/hero.glb").write_bytes(b"1")
        manifest = pack / "manifest.json"
        spec = json.loads(manifest.read_text())
        for raw in ("payload/../x.png", "payload//x.png", "payload/foo./x.png",
                    "payload/C:/x.png", "payload/T\\x.png", "payload/CON.png",
                    "payload/bad?.png", "payload/T/extra.py", "payload/GODOT.gd",
                    "payload/base.png:stream.png", "payload/T/base.png"):
            with self.subTest(raw=raw):
                extra = dict(spec["files"][1], path=raw)
                save(manifest, dict(spec, files=spec["files"] + [extra]))
                self.sync(pack, "error")
        save(manifest, spec)
        self.sync(pack, "create")
        receipt = json.loads(self.receipt.read_text())
        receipt["files"][1]["path"] = "payload/../outside.png"
        save(self.receipt, receipt)
        self.sync(self.package(2), "conflict")
        self.receipt.write_text("{")
        self.sync(self.package(2), "conflict")

    def test_parallel_or_interrupted_sync_stops(self):
        self.sync(self.package(1), "create")
        lock = self.receipt.with_suffix(".lock")
        lock.mkdir()
        (lock / "backup").write_bytes(b"user")
        self.sync(self.package(2), "conflict")
        self.sync(self.package(2), "conflict", dry=True)

    def test_failed_receipt_commit_restores_every_previous_file(self):
        self.sync(self.package(1), "create")
        (self.out / "mine.txt").write_bytes(b"local")
        before = snapshot(self.project)
        package = self.package(2, texture=b"replacement")
        receiver = runpy.run_path(str(package / RECEIVER.name))
        replace = os.replace

        def fail_receipt(source, dest):
            if Path(dest) == self.receipt:
                raise PermissionError("simulated receipt failure")
            return replace(source, dest)

        with patch.object(os, "replace", fail_receipt):
            with self.assertRaisesRegex(PermissionError, "simulated receipt failure"):
                receiver["sync_project"](self.project)
        self.assertEqual(snapshot(self.project), before)
        self.sync(package, "update")

    def link(self, link, elsewhere):
        try:
            link.symlink_to(elsewhere, target_is_directory=True)
        except OSError:
            if os.name != "nt":
                raise
            subprocess.run(["powershell.exe", "-NoProfile", "-Command",
                            "New-Item -ItemType Junction -Path $env:MD_LINK -Target $env:MD_DEST"],
                           env=dict(os.environ, MD_LINK=str(link), MD_DEST=str(elsewhere)),
                           capture_output=True, check=True)

    def test_recheck_earlier_install_before_committing_receipt(self):
        self.sync(self.package(1), "create")
        previous = self.receipt.read_bytes()
        package = self.package(2, texture=b"red")
        receiver = runpy.run_path(str(package / RECEIVER.name))
        copy = shutil.copy2
        texture = self.out / "T/base.png"

        def edit_earlier_file(source, dest):
            if Path(source) == self.out / "hero.glb":
                self.assertEqual(texture.read_bytes(), b"red")
                texture.write_bytes(b"new")
            copy(source, dest)

        with patch.object(shutil, "copy2", edit_earlier_file):
            with self.assertRaisesRegex(RuntimeError, "backups"):
                receiver["sync_project"](self.project)
        lock = self.receipt.with_suffix(".lock")
        self.assertEqual((lock / "0.old").read_bytes(), b"rgb")
        self.assertEqual(texture.read_bytes(), b"new")
        self.assertEqual((self.out / "hero.glb").read_bytes(), b"1")
        self.assertEqual(self.receipt.read_bytes(), previous)
        self.sync(package, "conflict")

    def test_read_only_receipt_allows_unchanged_but_blocks_updates(self):
        one, two = self.package(1), self.package(2)
        self.sync(one, "create")
        self.receipt.chmod(0o444)
        self.addCleanup(self.receipt.chmod, 0o666)
        self.sync(one, "unchanged")
        for dry in (True, False):
            with self.subTest(dry_run=dry):
                result = self.sync(two, "conflict", dry=dry)
                self.assertIn("receipt", result["message"])

    def test_interrupt_after_first_file_keeps_proposed_receipt(self):
        package = self.package(1, texture=None)
        receiver = runpy.run_path(str(package / RECEIVER.name))
        install = receiver["_install_new"]

        def interrupt(source, dest):
            install(source, dest)
            raise KeyboardInterrupt

        apply = receiver["sync_project"]
        with patch.dict(apply.__globals__, _install_new=interrupt):
            with self.assertRaises(KeyboardInterrupt):
                apply(self.project)
        lock = self.receipt.with_suffix(".lock")
        self.assertTrue((lock / "pending.json").is_file())
        self.assertEqual(json.loads((lock / "plan.json").read_text()), {})
        pending = json.loads((lock / "pending.json").read_text())
        self.assertEqual(pending["added"], ["hero.glb"])
        self.assertEqual(pending["versionNumber"], 1)
        self.assertEqual(pending["files"][0]["sha256"], hashlib.sha256(b"1").hexdigest())
        self.assertEqual((self.out / "hero.glb").read_bytes(), b"1")
        self.assertFalse(self.receipt.exists())
        self.sync(package, "conflict")

    def test_interrupt_after_replace_keeps_recovery_files(self):
        self.sync(self.package(1), "create")
        previous = self.receipt.read_bytes()
        package = self.package(2)
        receiver = runpy.run_path(str(package / RECEIVER.name))
        replace = os.replace

        def interrupt(source, dest):
            replace(source, dest)
            if Path(dest) == self.out / "hero.glb":
                raise KeyboardInterrupt

        with patch.object(os, "replace", interrupt):
            with self.assertRaises(KeyboardInterrupt):
                receiver["sync_project"](self.project)
        lock = self.receipt.with_suffix(".lock")
        self.assertTrue(lock.is_dir())
        self.assertEqual((lock / "0.old").read_bytes(), b"1")
        self.assertEqual(json.loads((lock / "plan.json").read_text()), {"0.old": "hero.glb"})
        self.assertEqual(json.loads((lock / "pending.json").read_text())["versionNumber"], 2)
        self.assertEqual((self.out / "hero.glb").read_bytes(), b"2")
        self.assertEqual(self.receipt.read_bytes(), previous)
        self.sync(package, "conflict")

    def test_interrupt_during_rollback_keeps_recovery_files(self):
        self.sync(self.package(1), "create")
        previous = self.receipt.read_bytes()
        package = self.package(2)
        receiver = runpy.run_path(str(package / RECEIVER.name))
        replace = os.replace

        def interrupt(source, dest):
            if Path(dest) == self.receipt:
                raise OSError("cannot commit")
            if Path(source).suffix == ".old":
                raise KeyboardInterrupt
            replace(source, dest)

        with patch.object(os, "replace", interrupt):
            with self.assertRaises(KeyboardInterrupt):
                receiver["sync_project"](self.project)
        lock = self.receipt.with_suffix(".lock")
        self.assertTrue(lock.is_dir())
        self.assertEqual((lock / "0.old").read_bytes(), b"1")
        self.assertEqual(json.loads((lock / "plan.json").read_text()), {"0.old": "hero.glb"})
        self.assertEqual(self.receipt.read_bytes(), previous)
        self.sync(package, "conflict")

    def test_editor_interrupt_keeps_lock_and_proposed_receipt(self):
        self.editor()

        def interrupt(tasks):
            raise KeyboardInterrupt

        self.tools.import_asset_tasks = interrupt
        with self.assertRaises(KeyboardInterrupt):
            self.ue(self.package(1, "unreal"))
        pending = self.receipt.with_suffix(".lock") / "pending.json"
        self.assertEqual(json.loads(pending.read_text())["target"], "unreal")
        self.assertFalse(self.receipt.exists())

    def test_read_only_model_is_a_conflict_before_staging(self):
        self.sync(self.package(1), "create")
        model = self.out / "hero.glb"
        model.chmod(0o444)
        self.addCleanup(model.chmod, 0o666)
        self.sync(self.package(2), "conflict", dry=True)

    def test_local_edit_during_backup_is_not_overwritten(self):
        self.sync(self.package(1), "create")
        model = self.out / "hero.glb"
        previous = self.receipt.read_bytes()
        receiver = runpy.run_path(str(self.package(2) / RECEIVER.name))
        copy = shutil.copy2

        def edit_during_copy(source, dest):
            copy(source, dest)
            model.write_bytes(b"local")

        with patch.object(shutil, "copy2", edit_during_copy):
            with self.assertRaises(ValueError):
                receiver["sync_project"](self.project)
        self.assertEqual(model.read_bytes(), b"local")
        self.assertEqual(self.receipt.read_bytes(), previous)

    def test_new_version_does_not_follow_a_replaced_directory(self):
        self.sync(self.package(1), "create")
        receiver = runpy.run_path(str(self.package(2) / RECEIVER.name))
        outside = self.root / "outside"
        shutil.copytree(self.out, outside)
        copy = shutil.copyfile

        def replace_with_junction(source, dest, **kwargs):
            copy(source, dest, **kwargs)
            if Path(dest).suffix == ".new":
                self.out.rename(self.out.with_name("original"))
                self.link(self.out, outside)

        with patch.object(shutil, "copyfile", replace_with_junction):
            with self.assertRaises(ValueError):
                receiver["sync_project"](self.project)
        self.assertEqual((outside / "hero.glb").read_bytes(), b"1")

    def test_linked_folder_is_rejected(self):
        self.sync(self.package(1, texture=None), "create")
        elsewhere = self.root / "elsewhere"
        elsewhere.mkdir()
        link = self.out / "T"
        self.link(link, elsewhere)
        self.sync(self.package(2), "conflict")
        self.assertEqual(list(elsewhere.iterdir()), [])

    def test_folder_meta_and_file_parent_collisions(self):
        self.unity()
        one = self.package(1, "unity", texture=None)
        meta = self.out.parent.with_suffix(".meta")
        meta.write_bytes(b"folder guid")
        self.sync(one, "conflict", dry=True)
        meta.unlink()
        self.sync(one, "create")
        orphan = self.out / "T.meta"
        orphan.write_bytes(b"folder guid")
        two = self.package(2, "unity")
        self.sync(two, "conflict")
        orphan.rename(self.out / "T")
        self.sync(two, "conflict", dry=True)

    def test_unity_guid_and_prefab_reference_remain_byte_identical(self):
        self.unity()
        data = (ROOT / "assets/studio/SK_RedKnight.fbx").read_bytes()
        first = self.sync(self.package(1, "unity", data=data, texture=None), "create")
        entry = Path(first["entry"])
        guid = "1234567890abcdef" * 2
        meta = entry.with_suffix(".fbx.meta")
        meta.write_text(f"fileFormatVersion: 2\nguid: {guid}\nModelImporter:\n  globalScale: 2\n")
        prefab = self.project / "Assets/Scene.prefab"
        prefab.write_text(f"m_SourcePrefab: {{fileID: 100100000, guid: {guid}, type: 3}}\n")
        before = meta.read_bytes(), prefab.read_bytes()
        updated = self.sync(self.package(2, "unity", data=data + b"\0", texture=None), "update")
        self.assertEqual(updated["entry"], first["entry"])
        self.assertEqual((meta.read_bytes(), prefab.read_bytes()), before)
        self.assertEqual(entry.read_bytes(), data + b"\0")

    def test_failed_first_commit_cleans_new_files_without_deleting_existing_files(self):
        one = self.package(1)
        self.out.parent.mkdir()
        (self.out.parent / "local").write_bytes(b"mine")
        before = snapshot(self.project)
        receiver = runpy.run_path(str(one / RECEIVER.name))
        apply = receiver["sync_project"]
        with patch.dict(apply.__globals__, _commit=unittest.mock.Mock(side_effect=OSError("full"))):
            with self.assertRaisesRegex(OSError, "full"):
                apply(self.project)
        self.assertEqual(snapshot(self.project), before)

    def test_rolls_back_first_write_after_second_file_fails(self):
        self.sync(self.package(1, texture=None), "create")
        before = snapshot(self.project)
        package = self.package(2)
        receiver = runpy.run_path(str(package / RECEIVER.name))
        replace = os.replace

        def fail_model(source, dest):
            if Path(dest) == self.out / "hero.glb":
                raise PermissionError("locked model")
            return replace(source, dest)

        with patch.object(os, "replace", fail_model):
            with self.assertRaisesRegex(PermissionError, "locked model"):
                receiver["sync_project"](self.project)
        self.assertEqual(snapshot(self.project), before)

    def test_stage_corruption_leaves_every_local_file_intact(self):
        self.sync(self.package(1), "create")
        before = snapshot(self.project)
        package = self.package(2)
        receiver = runpy.run_path(str(package / RECEIVER.name))

        def bad_copy(source, dest):
            Path(dest).write_bytes(b"x")

        with patch.object(shutil, "copyfile", bad_copy):
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                receiver["sync_project"](self.project)
        self.assertEqual(snapshot(self.project), before)

    def test_interrupted_rollback_keeps_backups_and_concurrent_edits(self):
        self.sync(self.package(1), "create")
        previous = self.receipt.read_bytes()
        package = self.package(2, texture=b"red")
        receiver = runpy.run_path(str(package / RECEIVER.name))
        replace = os.replace

        def concurrent_change(source, dest):
            if Path(dest) == self.receipt:
                (self.out / "hero.glb").write_bytes(b"local")
                raise OSError("failed to write receipt")
            return replace(source, dest)

        with patch.object(os, "replace", concurrent_change):
            with self.assertRaisesRegex(RuntimeError, "backups"):
                receiver["sync_project"](self.project)
        self.assertEqual((self.out / "hero.glb").read_bytes(), b"local")
        self.assertEqual((self.out / "T/base.png").read_bytes(), b"rgb")
        self.assertEqual(self.receipt.read_bytes(), previous)
        self.assertIn(b"1", [f.read_bytes() for f in self.receipt.with_suffix(".lock").glob("*.old")])
        plan = json.loads((self.receipt.with_suffix(".lock") / "plan.json").read_text())
        self.assertEqual(plan["0.old"], "T/base.png")
        self.assertEqual(plan["1.old"], "hero.glb")
        self.sync(package, "conflict")

    def test_editor_receipt_incomplete_stops_before_import(self):
        self.editor()
        self.ue(self.package(1, "unreal"))
        original = json.loads(self.receipt.read_text())
        for imported in (None, [], ["/Game/Unmanaged.Other"]):
            save(self.receipt, dict(original, imported=imported))
            with self.assertRaises(ValueError):
                self.ue(self.package(2, "unreal"))
            self.assertEqual(len(self.calls), 1)

    def test_editor_identical_bytes_only_advance_receipt(self):
        self.editor()
        self.ue(self.package(1, "unreal"))
        report = self.ue(self.package(2, "unreal", data=b"1"))
        self.assertEqual(report["status"], "update")
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(json.loads(self.receipt.read_text())["versionNumber"], 2)

    def test_editor_unreported_object_is_not_adopted(self):
        self.editor()
        perform = self.tools.import_asset_tasks

        def unexpected(tasks):
            perform(tasks)
            self.paths.append(self.dest + "/other.other")
            (self.assets / "other.uasset").write_bytes(b"local")

        self.tools.import_asset_tasks = unexpected
        with self.assertRaises(RuntimeError):
            self.ue(self.package(1, "unreal"))
        self.assertFalse(self.receipt.exists())
        self.assertEqual((self.assets / "other.uasset").read_bytes(), b"local")

    def editor(self):
        content = self.project / "Content"
        content.mkdir()
        self.assets = content / "Modara" / ASSET
        self.asset_file = self.assets / "hero.uasset"
        self.dest = "/Game/Modara/" + ASSET
        self.dirty = []
        self.calls = []
        self.paths = []

        class Task:
            def set_editor_property(self, key, value):
                setattr(self, key, value)

            def get_editor_property(self, key):
                return getattr(self, key)

        def do_import(tasks):
            task, = tasks
            self.calls.append(task)
            self.assets.mkdir(parents=True, exist_ok=True)
            self.asset_file.write_bytes(Path(task.filename).read_bytes())
            self.paths[:] = [task.destination_path + "/hero.hero"]
            task.imported_object_paths = self.paths[:]

        self.tools = SimpleNamespace(import_asset_tasks=do_import)
        self.unreal = SimpleNamespace(
            Paths=SimpleNamespace(convert_relative_path_to_full=str,
                                  project_dir=lambda: str(self.project),
                                  project_content_dir=lambda: str(content)),
            EditorAssetLibrary=SimpleNamespace(list_assets=lambda *args, **kwargs: self.paths,
                                               does_directory_exist=lambda path: self.assets.is_dir()),
            EditorLoadingAndSavingUtils=SimpleNamespace(get_dirty_content_packages=lambda: self.dirty),
            AssetImportTask=Task, AssetToolsHelpers=SimpleNamespace(get_asset_tools=lambda: self.tools),
            log=lambda message: None)
        modules = patch.dict(sys.modules, unreal=self.unreal)
        modules.start()
        self.addCleanup(modules.stop)

    def ue(self, pack, dry=False):
        namespace = runpy.run_path(str(pack / RECEIVER.name))
        self.assertTrue("sync_unreal" in namespace, "Missing managed Unreal receiver")
        return namespace["sync_unreal"](dry_run=dry)

    def test_editor_managed_import_preserves_directory_and_settings(self):
        self.editor()
        one, two = self.package(1, "unreal"), self.package(2, "unreal")
        self.assertEqual(self.ue(one, dry=True)["status"], "create")
        self.assertFalse(self.calls)
        self.assertEqual(self.ue(one)["status"], "create")
        self.assertEqual(self.ue(two, dry=True)["status"], "update")
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.ue(two)["status"], "update")
        self.assertEqual(self.ue(two)["status"], "unchanged")
        first, second = self.calls
        self.assertFalse(first.replace_existing)
        self.assertEqual(first.destination_path, self.dest)
        self.assertEqual(second.destination_path, first.destination_path)
        self.assertTrue(second.replace_existing)
        self.assertFalse(second.replace_existing_settings)
        self.assertTrue(second.automated and second.save)
        self.assertEqual(self.asset_file.read_bytes(), b"2")
        self.assertEqual(json.loads(self.receipt.read_text())["versionNumber"], 2)
        with self.assertRaises(ValueError):
            self.ue(one)
        self.assertEqual(len(self.calls), 2)

    def test_editor_refuses_existing_unknown_dirty_or_modified_content(self):
        self.editor()
        one, two = self.package(1, "unreal"), self.package(2, "unreal")
        self.assets.mkdir(parents=True)
        with self.assertRaises(ValueError):
            self.ue(one)
        self.assertFalse(self.calls)
        self.assets.rmdir()
        self.ue(one)
        self.dirty.append(SimpleNamespace(get_path_name=lambda: self.dest + "/hero"))
        with self.assertRaises(ValueError):
            self.ue(two)
        self.dirty.clear()
        self.paths.append(self.dest + "/unrelated.unrelated")
        with self.assertRaises(ValueError):
            self.ue(two)
        self.paths.pop()
        (self.assets / "local.uasset").write_bytes(b"user")
        with self.assertRaises(ValueError):
            self.ue(two)
        (self.assets / "local.uasset").unlink()
        self.asset_file.write_bytes(b"local")
        with self.assertRaises(ValueError):
            self.ue(two)
        self.assertEqual(self.asset_file.read_bytes(), b"local")
        self.assertEqual(len(self.calls), 1)

    def test_editor_partial_failure_never_advances_receipt(self):
        self.editor()
        self.ue(self.package(1, "unreal"))
        before = self.receipt.read_bytes()

        def fail(tasks):
            tasks[0].imported_object_paths = []

        self.tools.import_asset_tasks = fail
        with self.assertRaises(RuntimeError):
            self.ue(self.package(2, "unreal"))
        self.assertEqual(self.receipt.read_bytes(), before)

    def test_editor_legacy_import_and_explicit_verify(self):
        self.editor()
        pack = self.package(1, "unreal")
        with patch.object(sys, "argv", [str(pack / RECEIVER.name), "--verify"]):
            runpy.run_path(str(pack / RECEIVER.name), run_name="__main__")
        self.assertFalse(self.calls)
        with patch.object(sys, "argv", [str(pack / RECEIVER.name)]):
            runpy.run_path(str(pack / RECEIVER.name), run_name="__main__")
        self.assertEqual(len(self.calls), 1)
        self.assertTrue(self.calls[0].destination_path.startswith("/Game/Modara/MD_"))
        self.assertFalse(self.calls[0].replace_existing)

    @unittest.skipUnless(GODOT, "Set MODARA_TEST_GODOT to run the real Godot 4 check")
    def test_real_godot_reimports_through_existing_scene_reference(self):
        self.godot()
        original = (ROOT / "assets/studio/SK_RedKnight.glb").read_bytes()
        end = 20 + struct.unpack_from("<I", original, 12)[0]
        edited = original[:end].replace(b"Salute", b"Signal") + original[end:]
        self.assertNotEqual(edited, original)
        entry = self.out / "hero.glb"
        sidecar = self.out / "hero.glb.import"
        scene = self.project / "reference.tscn"
        shutil.copyfile(ROOT / "tests/godot-smoke.gd", self.project / "check.gd")

        def godot(*args):
            proc = subprocess.run([GODOT, "--headless", "--path", self.project, *args],
                                  text=True, encoding="utf-8", errors="replace",
                                  capture_output=True, timeout=150,
                                  env=dict(os.environ, APPDATA=str(self.root),
                                           LOCALAPPDATA=str(self.root), HOME=str(self.root)),
                                  creationflags=0x08000000 if os.name == "nt" else 0)
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            return proc.stdout

        uid, settings = None, None
        for version, data, name in ((1, original, "Salute"), (2, edited, "Signal")):
            package = self.package(version, "godot", data=data, texture=None)
            self.sync_godot(package, "create" if version == 1 else "update")
            if version == 2:
                self.assertEqual(sidecar.read_bytes(), settings)
            godot("--import")
            current = re.search(r'uid="(uid://[^"]+)"', sidecar.read_text()).group(1)
            if version == 1:
                uid = current
                settings = sidecar.read_bytes()
                scene.write_text('[gd_scene load_steps=2 format=3]\n'
                                 f'[ext_resource type="PackedScene" uid="{uid}" '
                                 f'path="res://{entry.relative_to(self.project).as_posix()}" id="1"]\n'
                                 '[node name="Reference" instance=ExtResource("1")]\n')
            self.assertEqual(current, uid)
            status = godot("--script", "res://check.gd", "--", "res://reference.tscn")
            self.assertIn(name, status)
            print(status.strip().splitlines()[-1], uid)


if __name__ == "__main__":
    unittest.main()
