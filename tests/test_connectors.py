"""DCC contracts on real files. Set MODARA_TEST_BLENDER for the optional host test."""
import hashlib
import io
import json
import os
from pathlib import Path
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
TOOLS = ROOT / "scripts"
PYTHON = TOOLS / "modara-preview.py"
BLENDER = TOOLS / "modara-blender.py"
SCRATCH = ROOT / ".build/connectors"
HOST = os.environ.get("MODARA_TEST_BLENDER")
FBX = (ROOT / "assets/studio/SK_RedKnight.fbx").read_bytes()


def snapshot(folder):
    return {p.name: p.read_bytes() if p.is_file() else None for p in folder.iterdir()}


class Connectors(unittest.TestCase):
    def setUp(self):
        SCRATCH.mkdir(parents=True, exist_ok=True)
        tmp = tempfile.TemporaryDirectory(dir=SCRATCH)
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / "美术 test"
        self.folder.mkdir()
        self.scene = self.folder / "角色.v2.ma"
        self.scene.write_bytes(b"saved scene")
        self.out = self.scene.with_suffix(".preview.fbx")
        self.receipt = self.out.with_suffix(".fbx.modara.json")
        self.content = FBX
        self.exports = []

    def write_preview(self, filename):
        path = Path(filename)
        self.assertEqual(path.parent.resolve(), self.folder.resolve())
        self.exports.append(path)
        path.write_bytes(self.content)
        return filename

    def maya(self, scene=None, *, cancelled=False):
        def file(*args, **kwargs):
            if kwargs == {"query": True, "sceneName": True}:
                return str(self.scene) if scene is None else scene
            self.assertTrue(kwargs["exportAll"])
            self.assertEqual(kwargs["type"], "FBX export")
            self.assertFalse(kwargs.get("save"))
            result = self.write_preview(args[0])
            return "" if cancelled else result

        cmds = SimpleNamespace(file=file, pluginInfo=lambda *args, **kwargs: False,
                               loadPlugin=lambda name: self.assertEqual(name, "fbxmaya"))
        with patch.dict(sys.modules, {"maya": SimpleNamespace(cmds=cmds), "pymxs": None}):
            runpy.run_path(str(PYTHON), run_name="__main__")

    def test_maya_repeat_preserves_source_and_relative_texture_paths(self):
        self.maya()
        self.assertEqual(self.out.read_bytes(), FBX)
        self.assertTrue(self.receipt.is_file(), "missing provenance receipt")
        first = self.out.stat().st_mtime_ns
        self.maya()
        self.assertEqual(self.out.stat().st_mtime_ns, first)
        self.content = FBX.replace(b"Knight", b"Hero01")
        self.assertNotEqual(self.content, FBX)
        self.maya()
        self.assertEqual(self.out.read_bytes(), self.content)
        record = json.loads(self.receipt.read_text(encoding="utf-8"))
        self.assertEqual(record["source"], self.scene.name)
        self.assertEqual(record["output"], self.out.name)
        self.assertEqual(record["sha256"], hashlib.sha256(self.content).hexdigest())
        self.assertNotIn(str(self.folder), str(record))
        self.assertEqual(self.scene.read_bytes(), b"saved scene")
        self.assertEqual(len(snapshot(self.folder)), 3)
        for path in self.exports:
            self.assertEqual(path.parent, self.folder)
            self.assertTrue(path.name.startswith("."))
            self.assertEqual(path.suffix, ".fbx")

    def test_maya_cancel_leaves_no_preview(self):
        before = snapshot(self.folder)
        with self.assertRaises(RuntimeError):
            self.maya(cancelled=True)
        self.assertEqual(snapshot(self.folder), before)

    def test_console_locale_cannot_break_publication(self):
        with io.TextIOWrapper(io.BytesIO(), encoding="ascii") as console:
            with patch.object(sys, "stdout", console):
                try:
                    self.maya()
                except UnicodeEncodeError:
                    self.fail("the console rejected a valid path after publication")
        self.assertEqual(self.out.read_bytes(), FBX)

    def test_foreign_files_created_during_export_are_not_removed(self):
        publish = runpy.run_path(str(PYTHON))["publish"]
        lock = self.folder / ("." + self.out.name + ".modara")
        foreign = lock / "new.json"

        def export(path):
            self.write_preview(path)
            foreign.write_bytes(b"other file")

        with self.assertRaises((FileExistsError, RuntimeError)):
            publish(self.scene, (".ma",), ".fbx", export)
        self.assertTrue(foreign.exists())
        self.assertEqual(foreign.read_bytes(), b"other file")
        self.assertFalse(self.receipt.exists())
        self.assertFalse(self.out.exists())

    def test_rejects_unsaved_missing_wrong_type_and_relative_sources(self):
        wrong = self.folder / "notes.txt"
        wrong.write_bytes(b"notes")
        before = snapshot(self.folder)
        for source in ("", str(self.folder / "missing.mb"), "relative.ma", str(wrong)):
            with self.subTest(source=source), self.assertRaises((OSError, RuntimeError)):
                self.maya(source)
        self.assertEqual(self.exports, [])
        self.assertEqual(snapshot(self.folder), before)

    def test_refuses_unmanaged_or_edited_files_and_other_same_stem_sources(self):
        self.out.write_bytes(b"artist file")
        before = snapshot(self.folder)
        with self.assertRaises(FileExistsError):
            self.maya()
        self.assertEqual(snapshot(self.folder), before)
        self.out.unlink()
        self.receipt.write_bytes(b"notes")
        with self.assertRaises(FileExistsError):
            self.maya()
        self.assertEqual(self.receipt.read_bytes(), b"notes")
        self.receipt.unlink()
        self.maya()
        other = self.scene.with_suffix(".mb")
        other.write_bytes(b"another scene")
        with self.assertRaises(FileExistsError):
            self.maya(str(other))
        self.out.write_bytes(b"artist edit")
        before = snapshot(self.folder)
        with self.assertRaises(FileExistsError):
            self.maya()
        self.assertEqual(snapshot(self.folder), before)
        self.assertEqual(len(self.exports), 1)

    def test_exporter_failure_and_truncated_fbx_preserve_both_files(self):
        self.maya()
        before = snapshot(self.folder)

        def fail(path):
            path.write_bytes(b"partial")
            raise RuntimeError("Exporter failed")

        publish = runpy.run_path(str(PYTHON))["publish"]
        for export in [fail, lambda path: None, lambda path: path.write_bytes(b""),
                       lambda path: path.write_bytes(FBX[:-200])]:
            with self.subTest(export=export), self.assertRaises(RuntimeError):
                publish(self.scene, (".ma",), ".fbx", export)
            self.assertEqual(snapshot(self.folder), before)

    def test_ascii_fbx_requires_closed_mesh_faces_and_connections(self):
        self.content = b"""; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXVersion: 7400
}
Objects:  {
\tGeometry: 11, "Geometry::Triangle", "Mesh" {
\t\tVertices: *9 {
\t\t\ta: 0,0,0,1,0,0,0,1,0
\t\t}
\t\tPolygonVertexIndex: *3 {
\t\t\ta: 0,1,-3
\t\t}
\t}
\tModel: 12, "Model::Triangle", "Mesh" {
\t}
}
Connections:  {
\tC: "OO",11,12
\tC: "OO",12,0
}
"""
        self.maya()
        before = snapshot(self.folder)
        good = self.content
        for label, broken in (
            ("ends at vertices", good.split(b"PolygonVertexIndex")[0].rstrip()),
            ("missing faces", good.replace(b"PolygonVertexIndex", b"NoIndex")),
            ("truncated indices", good.replace(b"0,1,-3", b"0,1")),
            ("no connections", good.split(b"Connections:")[0]),
            ("open geometry", good.replace(b"\t}\n\tModel", b"\tModel")),
            ("broken binary", FBX[:50000] + FBX[-16:]),
        ):
            with self.subTest(label=label):
                self.content = broken
                with self.assertRaises(RuntimeError):
                    self.maya()
                self.assertEqual(snapshot(self.folder), before)

    def test_missing_glb_binary_and_out_of_bounds_geometry_preserve_previous_pair(self):
        publish = runpy.run_path(str(PYTHON))["publish"]
        scene = self.scene.with_suffix(".blend")
        scene.write_bytes(b"saved blend")
        self.content = (ROOT / "assets/studio/SK_RedKnight.glb").read_bytes()
        publish(scene, (".blend",), ".glb", self.write_preview)
        before = snapshot(self.folder)

        def glb(doc, chunk):
            metadata = json.dumps(doc).encode()
            metadata += b" " * (-len(metadata) % 4)
            header = struct.pack("<4sIII4s", b"glTF", 2, 20 + len(metadata) + len(chunk),
                                 len(metadata), b"JSON")
            return header + metadata + chunk

        attrs = {"POSITION": 0}
        meshes = [{"primitives": [{"attributes": attrs}]}]
        view = {"buffer": 0, "byteLength": 36}
        doc = {"asset": {"version": "2.0"}, "meshes": meshes, "nodes": [{"mesh": 0}],
               "scenes": [{"nodes": [0]}], "buffers": [{"byteLength": 36}], "bufferViews": [view],
               "accessors": [{"bufferView": 0, "componentType": 5126, "type": "VEC3", "count": 3}]}
        binary = struct.pack("<I4s9f", 36, b"BIN\0", 0, 0, 0, 1, 0, 0, 0, 1, 0)
        broken = [glb({"meshes": meshes}, b"\0\0\0\0"), glb(doc, b""), glb(doc, binary[:-4]),
                  glb(doc, binary.replace(b"BIN\0", b"NOTE"))]
        view["byteLength"] = 40
        broken.append(glb(doc, binary))
        view["byteLength"] = 32
        broken.append(glb(doc, binary))
        view["byteLength"] = 36
        attrs["POSITION"] = 99
        broken.append(glb(doc, binary))
        for i, self.content in enumerate(broken):
            with self.subTest(case=i):
                with self.assertRaises(RuntimeError):
                    publish(scene, (".blend",), ".glb", self.write_preview)
                self.assertEqual(snapshot(self.folder), before)

    def test_refuses_while_locked_or_when_published_file_is_linked(self):
        lock = self.folder / ("." + self.out.name + ".modara")
        lock.mkdir()
        with self.assertRaises(FileExistsError):
            self.maya()
        lock.rmdir()
        self.maya()
        other = self.folder / "other.fbx"
        os.link(self.out, other)
        before = snapshot(self.folder)
        with self.assertRaises(FileExistsError):
            self.maya()
        self.assertEqual(snapshot(self.folder), before)

    def test_racing_edits_are_preserved(self):
        self.maya()
        publish = runpy.run_path(str(PYTHON))["publish"]

        def edited(path):
            self.out.write_bytes(b"artist edit")
            path.write_bytes(FBX)

        with self.assertRaises(FileExistsError):
            publish(self.scene, (".ma",), ".fbx", edited)
        self.assertEqual(self.out.read_bytes(), b"artist edit")
        self.out.write_bytes(FBX)

        def resaved(path):
            self.scene.write_bytes(b"artist saves during export")
            path.write_bytes(FBX)

        before = self.receipt.read_bytes()
        with self.assertRaises(FileExistsError):
            publish(self.scene, (".ma",), ".fbx", resaved)
        self.assertEqual(self.scene.read_bytes(), b"artist saves during export")
        self.assertEqual(self.receipt.read_bytes(), before)
        self.assertEqual(self.out.read_bytes(), FBX)

    def test_publication_failure_rolls_back_fresh_and_updated_pair(self):
        publish = runpy.run_path(str(PYTHON))["publish"]
        move = publish.__globals__["_move_new"]

        def deny_new_output(src, dst):
            if src.parent == self.folder and dst == self.out:
                raise PermissionError("output unavailable")
            move(src, dst)

        for existing in (False, True):
            if existing:
                self.maya()
            before = snapshot(self.folder)
            self.content = FBX.replace(b"Knight", b"Hero02")
            with patch.dict(publish.__globals__, _move_new=deny_new_output):
                with self.assertRaises(PermissionError):
                    publish(self.scene, (".ma",), ".fbx", self.write_preview)
            self.assertEqual(snapshot(self.folder), before)
            self.content = FBX

    def test_external_change_just_before_rename_is_preserved(self):
        self.maya()
        publish = runpy.run_path(str(PYTHON))["publish"]
        move = publish.__globals__["_move_new"]
        previous = self.receipt.read_bytes()
        self.content = FBX.replace(b"Knight", b"Hero01")

        def edit_before_move(src, dst):
            if src == self.out:
                src.write_bytes(b"artist edit")
            move(src, dst)

        with patch.dict(publish.__globals__, _move_new=edit_before_move):
            with self.assertRaises(FileExistsError):
                publish(self.scene, (".ma",), ".fbx", self.write_preview)
        self.assertEqual(self.out.read_bytes(), b"artist edit")
        self.assertEqual(self.receipt.read_bytes(), previous)

    def test_max_script_uses_its_sibling_and_exports_full_scene_with_pymxs(self):
        entry = (TOOLS / "modara-preview.ms").read_text(encoding="utf-8")
        self.assertIn("getSourceFileName()", entry)
        self.assertRegex(entry, r"(?m)^\s*python\.ExecuteFile\s+helper\b[^\n]*\bclearUndoBuffer:false\b")
        self.assertIn("modara-preview.py", entry)
        scene = self.scene.with_suffix(".max")
        scene.write_bytes(b"max scene")

        def export_file(path, prompt, *, selectedOnly, using):
            self.assertFalse(selectedOnly)
            self.assertEqual(prompt, "noPrompt")
            self.assertEqual(using, "fbx")
            self.write_preview(path)
            return self.content == FBX

        rt = SimpleNamespace(maxFilePath=str(self.folder) + os.sep, maxFileName=scene.name,
                             exportFile=export_file, Name=str, FBXEXP="fbx")
        with patch.dict(sys.modules, {"pymxs": SimpleNamespace(runtime=rt), "maya": None}):
            runpy.run_path(str(PYTHON), run_name="__main__")
            self.assertEqual(self.out.read_bytes(), FBX)
            self.assertEqual(json.loads(self.receipt.read_text(encoding="utf-8"))["source"], scene.name)
            before = snapshot(self.folder)
            self.content = FBX.replace(b"Knight", b"Hero01")
            with self.assertRaises(RuntimeError):
                runpy.run_path(str(PYTHON), run_name="__main__")
            rt.maxFileName = ""
            with self.assertRaises(RuntimeError):
                runpy.run_path(str(PYTHON), run_name="__main__")
            self.assertEqual(snapshot(self.folder), before)

    def test_blender_follows_host_language_for_menu_and_unsaved_scene(self):
        for locale, enabled, menu, warning in [
            ("en_US", True, "Sync preview", "Save the current project"),
            ("zh_HANS", True, "同步预览", "请先将当前工程保存为"),
            ("zh_CN", False, "Sync preview", "Save the current project"),
        ]:
            registered = []
            host = SimpleNamespace(
                app=SimpleNamespace(translations=SimpleNamespace(locale=locale)),
                context=SimpleNamespace(preferences=SimpleNamespace(
                    view=SimpleNamespace(use_translate_interface=enabled))),
                types=SimpleNamespace(Operator=object, TOPBAR_MT_file_export=[]),
                utils=SimpleNamespace(register_class=registered.append),
                data=SimpleNamespace(filepath=""),
            )
            with self.subTest(locale=locale, enabled=enabled), patch.dict(sys.modules, {"bpy": host}):
                script = runpy.run_path(str(BLENDER))
                script["register"]()
                self.assertIn(menu, registered[0].bl_label)
                self.assertIn("Modara", registered[0].bl_label)
                with self.assertRaisesRegex(RuntimeError, warning):
                    script["export_preview"]()

    def test_blender_rejects_cancelled_and_incomplete_glb(self):
        self.assertTrue(BLENDER.is_file(), "Blender connector required")
        scene = self.scene.with_suffix(".blend")
        scene.write_bytes(b"saved")
        before = snapshot(self.folder)
        sample = (ROOT / "assets/studio/SK_RedKnight.glb").read_bytes()

        def gltf(**kwargs):
            self.assertTrue(kwargs.get("use_active_scene"))
            self.assertTrue(kwargs["export_skins"] and kwargs["export_animations"])
            self.assertEqual(kwargs["export_format"], "GLB")
            self.assertFalse(kwargs.get("will_save_settings"))
            self.write_preview(kwargs["filepath"])
            return result

        host = SimpleNamespace(data=SimpleNamespace(filepath=str(scene)),
                               ops=SimpleNamespace(export_scene=SimpleNamespace(gltf=gltf)))
        with patch.dict(sys.modules, {"bpy": host}):
            for result, self.content in [({"CANCELLED"}, sample), ({"FINISHED"}, sample[:-1])]:
                with self.assertRaises(RuntimeError):
                    runpy.run_path(str(BLENDER), run_name="__main__")
                self.assertEqual(snapshot(self.folder), before)
            self.content = sample
            runpy.run_path(str(BLENDER), run_name="__main__")
            self.assertEqual(scene.with_suffix(".preview.glb").read_bytes(), sample)

    @unittest.skipUnless(HOST, "set MODARA_TEST_BLENDER to exercise Blender")
    def test_real_blender_script_and_menu_in_isolated_project(self):
        self.assertTrue(BLENDER.is_file(), "Blender connector required")
        scene = self.folder / "RedKnight.blend"
        shutil.copyfile(ROOT / "assets/studio/RedKnight.blend", scene)
        for texture in (ROOT / "assets/knight").glob("*.png"):
            shutil.copyfile(texture, self.folder / texture.name)
        output = scene.with_suffix(".preview.glb")
        receipt = output.with_suffix(".glb.modara.json")
        original = snapshot(self.folder)

        def run(*args, code=0, load_scene=True):
            env = dict(os.environ, BLENDER_USER_RESOURCES=str(self.folder.parent / "blender"),
                       TEMP=str(self.folder.parent), TMP=str(self.folder.parent))
            proc = subprocess.run([HOST, "--background", "--factory-startup", "--offline-mode",
                                   "--disable-autoexec", "--python-exit-code", "9",
                                   *([str(scene)] if load_scene else []), *args],
                                  cwd=self.folder, env=env, capture_output=True, timeout=120,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            log = (proc.stdout + proc.stderr).decode("utf-8", "replace")
            self.assertEqual(proc.returncode, code, log)
            return log

        def check():
            data = output.read_bytes()
            header = struct.unpack_from("<4sIII4s", data)
            self.assertEqual(header[:3], (b"glTF", 2, len(data)))
            self.assertEqual(header[4], b"JSON")
            doc = json.loads(data[20:20 + header[3]])
            self.assertEqual([s["name"] for s in doc["scenes"]], ["Modara Active"])
            self.assertNotIn("Excluded", json.dumps(doc))
            triangles = sum(doc["accessors"][p["indices"]]["count"] // 3
                            for mesh in doc["meshes"] for p in mesh["primitives"])
            clips = [a["name"] for a in doc["animations"] if a["channels"]]
            joints = len(doc["skins"][0]["joints"])
            self.assertEqual(triangles, 9044)
            self.assertCountEqual(clips, ["Guard", "Salute"])
            self.assertEqual(joints, 16)
            self.assertTrue(any("bufferView" in image for image in doc["images"]))
            meta = json.loads(receipt.read_text(encoding="utf-8"))
            self.assertEqual(meta["sha256"], hashlib.sha256(data).hexdigest())
            self.assertEqual(meta["source"], scene.name)
            for name, value in original.items():
                self.assertEqual((self.folder / name).read_bytes(), value)
            print(f"Blender: {triangles} triangles, {joints} joints, clips {clips}, "
                  f"{len(doc['images'])} images, {len(data)} bytes")
            return data

        # Add an independent mesh to another scene in memory. Its name sorts first.
        setup = ("import bpy; bpy.context.scene.name = 'Modara Active'; "
                 "other = bpy.data.scenes.new('A Excluded Scene'); "
                 "mesh = bpy.data.meshes.new('Excluded Mesh'); "
                 "mesh.from_pydata([(0,0,0), (1,0,0), (0,1,0)], [], [(0,1,2)]); "
                 "other.collection.objects.link(bpy.data.objects.new('Excluded Object', mesh)); "
                 "assert bpy.context.scene != other and len(other.objects) == 1")
        run("--python-expr", setup, "--python", str(BLENDER))
        first = check()
        # Change an active-scene mesh name without saving, then invoke the registered menu.
        run("--python-expr", setup, "--python-expr", "import bpy, runpy; "
            f"runpy.run_path({str(BLENDER)!r})['register'](); "
            "next(o.data for o in bpy.context.scene.objects if o.type == 'MESH').name = 'Modara Test'; "
            "assert 'FINISHED' in bpy.ops.export_scene.modara_preview()")
        self.assertNotEqual(first, check())
        run("--python-expr", "import bpy; bpy.ops.wm.read_factory_settings(use_empty=True); "
            f"bpy.ops.import_scene.gltf(filepath={str(output)!r}); "
            # The importer also creates an Icosphere for the armature display.
            "assert len(bpy.data.meshes['Modara Test'].polygons) == 9044; "
            "assert any(len(a.bones) == 16 for a in bpy.data.armatures); "
            "assert all(any(c in a.name for a in bpy.data.actions) for c in ['Guard', 'Salute'])",
            load_scene=False)
        output.write_bytes(b"artist changed preview")
        before = snapshot(self.folder)
        self.assertIn("FileExistsError", run("--python", str(BLENDER), code=9))
        self.assertEqual(snapshot(self.folder), before)


if __name__ == "__main__":
    unittest.main()
