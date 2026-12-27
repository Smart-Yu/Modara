"""Validate a freshly generated set of studio smoke-test packages, with optional headless Godot."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import runpy

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = Path(sys.argv[1]).resolve()
assert DIRECTORY.name == "Deliveries" and DIRECTORY.parent.name == "Forma-data"
assert DIRECTORY.parent.parent.name.startswith("verify-")
assert DIRECTORY.parent.parent.parent == ROOT / ".build"
expected = (ROOT / "src-tauri/src/delivery/import_project.py").read_bytes()
packages = {}
for manifest in DIRECTORY.glob("MD_*/manifest.json"):
    package = manifest.parent
    assert (package / "import_project.py").read_bytes() == expected
    plan = json.loads(manifest.read_text(encoding="utf-8"))
    assert plan["workflow"] == "character"
    target = plan["target"]
    assert target not in packages
    packages[target] = package
    assert len(plan["files"]) == 2
    for item in plan["files"]:
        name = item["path"]
        assert name.startswith("payload/") and ".." not in name and "\\" not in name
        data = (package / name).read_bytes()
        assert item["sha256"] == hashlib.sha256(data).hexdigest()
    assert plan["entry"].endswith(".fbx" if target in ("unity", "unreal") else ".glb")
assert set(packages) == {"unity", "unreal", "godot", "custom"}


def run(*args, succeeds=True):
    proc = subprocess.run([str(v) for v in args], text=True, capture_output=True,
                          encoding="utf-8", errors="replace", timeout=150,
                          creationflags=0x08000000 if os.name == "nt" else 0)
    assert (proc.returncode == 0) == succeeds, proc.stdout[-1200:] + proc.stderr[-1800:]
    return proc.stdout.strip()


def receive(pack, *args, succeeds=True):
    return run(sys.executable, "-I", "-X", "utf8", pack / "import_project.py",
               *args, succeeds=succeeds)


for target, path in packages.items():
    assert json.loads(receive(path, "--verify"))["target"] == target
print("PASS four verified manifests, scripts and binary matches")

with tempfile.TemporaryDirectory(prefix="md-test-", dir=DIRECTORY.parent.parent) as scratch:
    root = Path(scratch)
    unity = root / "Unity 试验"
    (unity / "Assets").mkdir(parents=True)
    (unity / "ProjectSettings").mkdir()
    (unity / "ProjectSettings/ProjectVersion.txt").write_text("m_EditorVersion: 6000.0.0f1")
    sentinel = unity / "Assets/model.fbx.meta"
    sentinel.write_bytes(b"preserve")
    first = Path(receive(packages["unity"], "--project", unity))
    second = Path(receive(packages["unity"], "--project", unity))
    assert first.parent != second.parent and first.is_file() and second.is_file()
    assert first.parent.parent == unity / "Assets/Modara"
    assert sentinel.read_bytes() == b"preserve"
    assert len(list(first.parent.iterdir())) == 2
    receive(packages["godot"], "--project", unity, succeeds=False)
    print("PASS Unity folder contract, repeated handoff, wrong target, preserved meta")

    # Verify editor API calls with a test double. This does not substitute for running Unreal.
    calls = []
    class FakeTask:
        def set_editor_property(self, k, v):
            setattr(self, k, v)
        def get_editor_property(self, k):
            assert k == "imported_object_paths"
            return [self.destination_path]
    tools = SimpleNamespace(import_asset_tasks=calls.extend)
    sys.modules["unreal"] = SimpleNamespace(AssetImportTask=FakeTask,
        AssetToolsHelpers=SimpleNamespace(get_asset_tools=lambda: tools), log=lambda *args: None)
    runpy.run_path(str(packages["unreal"] / "import_project.py"), run_name="__main__")
    del sys.modules["unreal"]
    assert len(calls) == 1
    task = calls[0]
    assert Path(task.filename).is_file() and task.destination_path.startswith("/Game/Modara/")
    assert task.automated and task.save and not task.replace_existing
    print("PASS Unreal editor import task contract (mock)")
    assert json.loads(receive(packages["custom"]))["verified"] == 2
    bad = root / "damaged"
    shutil.copytree(packages["custom"], bad)
    manifest = bad / "manifest.json"
    spec = json.loads(manifest.read_text(encoding="utf-8"))
    primary = bad / spec["entry"]
    content = primary.read_bytes()
    primary.write_bytes(bytes([content[0] ^ 1]) + content[1:])
    receive(bad, "--verify", succeeds=False)
    primary.write_bytes(content)
    spec["files"][0]["path"] = "payload/../../model.glb"
    manifest.write_text(json.dumps(spec), encoding="utf-8")
    receive(bad, "--verify", succeeds=False)
    print("PASS custom package parsing, rejected tamper and traversal")

    godot = root / "Godot 测试"
    godot.mkdir()
    (godot / "project.godot").write_text(
        'config_version=5\n[application]\nconfig/name="Modara Smoke"\n'
        '[rendering]\nrenderer/rendering_method="gl_compatibility"\n', encoding="utf-8")
    entry = Path(receive(packages["godot"], "--project", godot))
    assert entry.is_file() and entry.parent.parent == godot / "Modara"
    print("PASS Godot handoff")
    if len(sys.argv) > 2:
        binary = Path(sys.argv[2]).resolve(strict=True)
        shutil.copyfile(ROOT / "tests/godot-smoke.gd", godot / "check.gd")
        run(binary, "--headless", "--path", godot, "--import")
        status = run(binary, "--headless", "--path", godot,
                     "--script", "res://check.gd", "--", "res://" + entry.relative_to(godot).as_posix())
        assert "Godot check:" in status
        print(status[-480:])
