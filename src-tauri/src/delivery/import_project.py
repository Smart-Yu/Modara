"""Modara portable receiver. Use only with packages and projects from trusted sources."""
import argparse
from contextlib import contextmanager, suppress
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import tempfile
import unicodedata
import uuid

ROOT = Path(__file__).resolve().parent
IDENTITY = ("libraryId", "assetId", "projectId", "target", "entry")
RECEIPT = "modara.receipt/1"


class Conflict(ValueError):
    """A local change, collision, or unsafe version transition."""


class RecoveryRequired(RuntimeError):
    """Leave the lock and recovery files for manual review."""


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return obj


def _load(path):
    value = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique)
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value


def _fold(name):
    return unicodedata.normalize("NFC", name).casefold()


def _safe(root, *parts):
    """Every existing component must be a real, unambiguous local name."""
    path = root
    for i in range(len(parts) + 1):
        try:
            meta = path.lstat()
        except FileNotFoundError:
            return path.joinpath(*parts[i:])
        if (stat.S_ISLNK(meta.st_mode) or
                getattr(meta, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT or
                not (stat.S_ISREG(meta.st_mode) or stat.S_ISDIR(meta.st_mode))):
            raise Conflict("Linked or special path: " + str(path))
        if i == len(parts):
            return path
        if not stat.S_ISDIR(meta.st_mode):
            raise Conflict("Expected directory: " + str(path))
        name = parts[i]
        if any(p.name != name and _fold(p.name) == _fold(name) for p in path.iterdir()):
            raise Conflict("Conflicting file name: " + name)
        path = path / name


def _positive(value):
    return type(value) is int and 0 < value <= 2**63 - 1


def _records(manifest):
    valid_models = (".fbx",) if manifest["target"] in ("unity", "unreal") else (".glb", ".fbx")
    files, seen = {}, set()
    if not isinstance(manifest.get("files"), list):
        raise ValueError("Missing files")
    for item in manifest["files"]:
        raw = item["path"]
        rel = PurePosixPath(raw)
        if (not raw.startswith("payload/") or raw != rel.as_posix() or ".." in rel.parts or
                _fold(raw) in seen or re.search(r'[\\:<>"|?*\x00-\x1f\x7f]', raw) or
                any(p.rstrip(". ") != p or
                    re.fullmatch(r"CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]",
                                 p.partition(".")[0].rstrip().upper()) for p in rel.parts)):
            raise ValueError("Invalid path: " + raw)
        seen.add(_fold(raw))
        if item["role"] == "model":
            if raw != manifest["entry"] or rel.suffix.lower() not in valid_models:
                raise ValueError("Wrong model: " + raw)
        elif item["role"] != "texture" or rel.suffix.lower() not in (
            ".png", ".jpeg", ".jpg", ".bmp", ".webp", ".dds", ".tga", ".exr",
            ".hdr", ".tif", ".tiff", ".ktx2", ".psd"
        ):
            raise ValueError("Unexpected extra file: " + raw)
        if not _positive(item["bytes"]) or not re.fullmatch("[0-9a-f]{64}", item["sha256"]):
            raise ValueError("Invalid file record: " + raw)
        files[raw] = {k: item[k] for k in ("path", "role", "bytes", "sha256")}
    if files.get(manifest.get("entry"), {}).get("role") != "model":
        raise ValueError("No main model")
    return files


def read_manifest():
    try:
        manifest = _load(_safe(ROOT, "manifest.json"))
        if manifest.get("schema") != "modara.delivery/1":
            raise ValueError("Unsupported manifest version")
        if manifest.get("target") not in ("unity", "unreal", "godot", "custom"):
            raise ValueError("Unsupported target")
        files = {}
        for raw, item in _records(manifest).items():
            source = _safe(ROOT, *PurePosixPath(raw).parts)
            check(source, item)
            files[raw] = (source, item)
        return manifest, files
    except (Conflict, KeyError, TypeError) as exc:
        raise ValueError("Invalid delivery: " + str(exc)) from exc


def _digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def check(path, record):
    if not path.is_file() or path.stat().st_size != record["bytes"]:
        raise ValueError("Missing file or wrong length: " + record["path"])
    if _digest(path) != record["sha256"]:
        raise ValueError("Wrong SHA-256: " + record["path"])


def _project(path, target):
    if not str(path).strip():
        raise ValueError("Choose a project root")
    project = Path(path).expanduser().resolve(strict=True)
    unity = _safe(project, "ProjectSettings", "ProjectVersion.txt").is_file()
    godot = _safe(project, "project.godot").is_file()
    if target == "unity" and unity:
        root = _safe(project, "Assets")
    elif target == "godot" and godot:
        root = project
    elif target == "custom" and not unity and not godot and not any(project.glob("*.uproject")):
        root = project
    else:
        raise ValueError("Choose the matching project root for " + target)
    if not root.is_dir() or root == ROOT or ROOT in root.parents:
        raise ValueError("Invalid project folder")
    return project, root


def copy_to_project(manifest, files, path):
    if manifest["target"] not in ("unity", "godot"):
        raise ValueError("Choose the matching Unity or Godot project root")
    _, root = _project(path, manifest["target"])
    base = _safe(root, "Modara")
    base.mkdir(exist_ok=True)
    # Create only a new subtree. Never merge, replace .meta files or modify source projects.
    out = Path(tempfile.mkdtemp(prefix="MD_", dir=base))
    try:
        for rel, (src, info) in files.items():
            dest = out.joinpath(*PurePosixPath(rel).parts[1:])
            dest.parent.mkdir(parents=True, exist_ok=True)
            with src.open("rb") as reader, dest.open("xb") as writer:
                shutil.copyfileobj(reader, writer)
            check(dest, info)
    except Exception:
        shutil.rmtree(out)
        raise
    print(out.joinpath(*PurePosixPath(manifest["entry"]).parts[1:]))


def _version(manifest):
    if (not isinstance(manifest.get("libraryId"), str) or
            not isinstance(manifest.get("assetId"), str) or
            not re.fullmatch(r"[0-9a-f]{32}", manifest["libraryId"]) or
            not all(_positive(manifest.get(k)) for k in ("projectId", "versionNumber", "versionId")) or
            not re.fullmatch(rf"P{manifest['projectId']}_[AM][1-9][0-9]{{0,18}}",
                             manifest["assetId"])):
        raise Conflict("Sync requires a published snapshot with a valid library and version")


def _plan(project, root, manifest, files):
    _version(manifest)
    key = manifest["assetId"]
    receipt = _safe(project, ".modara", key + ".json")
    if _safe(project, ".modara", key + ".lock").exists():
        raise Conflict("Sync active or interrupted. Inspect " + str(receipt.with_suffix(".lock")))
    dest = _safe(root, "Modara", key)
    previous, old = None, {}
    if receipt.exists():
        try:
            previous = _load(receipt)
            _version(previous)
            if previous["schema"] != RECEIPT or any(previous[k] != manifest[k] for k in IDENTITY):
                raise Conflict("Different library, asset, target or entry path")
            old = _records(previous)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            raise Conflict("Incompatible project receipt: " + str(exc)) from exc
        if not dest.is_dir():
            raise Conflict("Managed folder missing")
    elif dest.exists():
        raise Conflict("Unmanaged destination already exists: " + str(dest))

    current = {raw: item for raw, (_, item) in files.items()}
    status = "create"
    if previous:
        version = manifest["versionNumber"]
        if version < previous["versionNumber"]:
            raise Conflict("Downgrade blocked")
        same = version == previous["versionNumber"]
        if same != (manifest["versionId"] == previous["versionId"]) or (same and old != current):
            raise Conflict("Version identity or contents disagree")
        status = "unchanged" if same else "update"
        if status == "update" and not receipt.stat().st_mode & stat.S_IWRITE:
            raise Conflict("Read-only project receipt: " + str(receipt))

    added = sorted(current.keys() - old.keys())
    changed = sorted(p for p in current.keys() & old.keys() if current[p] != old[p])
    retained = sorted(old.keys() - current.keys())
    record = {k: manifest[k] for k in (*IDENTITY, "versionNumber", "versionId")}
    record.update(schema=RECEIPT, files=list(current.values()),
                  added=[p.removeprefix("payload/") for p in added],
                  changed=[p.removeprefix("payload/") for p in changed],
                  retained=[p.removeprefix("payload/") for p in retained],
                  retainedFiles=[old[p] for p in retained])
    return receipt, dest, previous, record, status


def _report(receipt, record, status, entry, dry_run):
    return dict(status=status, dryRun=dry_run, entry=str(entry), receipt=str(receipt),
                **{k: record[k] for k in ("target", "libraryId", "assetId", "versionNumber",
                                          "versionId", "added", "changed", "retained")})


@contextmanager
def _transaction(receipt, previous, record):
    new_parent = not receipt.parent.exists()
    receipt.parent.mkdir(exist_ok=True)
    work = receipt.with_suffix(".lock")
    try:
        work.mkdir()
    except FileExistsError as exc:
        raise Conflict("Sync already running or interrupted") from exc
    try:
        if (_load(receipt) if receipt.exists() else None) != previous:
            raise Conflict("Receipt changed while planning")
        # Write the proposed paths and digests before any project file can be installed.
        (work / "pending.json").write_text(json.dumps(record, indent=2), encoding="utf-8")
        yield work
    except RecoveryRequired:
        raise
    # An interrupt can land between a filesystem operation and its journal update.
    # Leave the lock and backups intact if normal exception handling cannot finish.
    except Exception:
        shutil.rmtree(work)
        if new_parent:
            with suppress(OSError):
                receipt.parent.rmdir()
        raise
    else:
        shutil.rmtree(work)


def _install_new(source, dest):
    # os.rename refuses existing names on Windows. POSIX link gives the same no-clobber guarantee.
    if os.name == "nt":
        os.rename(source, dest)
    else:
        os.link(source, dest)


def _commit(work, receipt, previous, record):
    staged = work / "receipt.json"
    staged.write_text(json.dumps(record, indent=2), encoding="utf-8")
    if previous:
        if _load(receipt) != previous:
            raise Conflict("Receipt changed during import")
        os.replace(staged, receipt)
    else:
        _install_new(staged, receipt)


def _check_local(dest, previous, record):
    try:
        changed = set(record["changed"])
        for info in previous["files"] if previous else ():
            path = _safe(dest, *PurePosixPath(info["path"]).parts[1:])
            check(path, info)
            if info["path"].removeprefix("payload/") in changed and not path.stat().st_mode & stat.S_IWRITE:
                raise Conflict("Read-only file: " + info["path"])
        for name in record["added"]:
            path = _safe(dest, *PurePosixPath(name).parts)
            if path.exists():
                raise Conflict("Unmanaged file already exists: " + name)
            # A missing Unity folder can still have a GUID in its old .meta file.
            while not path.exists() and path != dest.parent.parent:
                for ext in (".meta", ".import"):
                    if _safe(path.parent, path.name + ext).exists():
                        raise Conflict("Unmanaged import settings: " + path.name + ext)
                path = path.parent
    except (ValueError, OSError) as exc:
        raise Conflict("Local change: " + str(exc)) from exc


def _apply(work, receipt, dest, previous, record, files):
    old = _records(previous) if previous else {}
    changes = record["added"] + record["changed"]
    # Journal only validated relative paths so an interrupted update can be reviewed offline.
    plan = {f"{i}.old": name for i, name in enumerate(changes) if "payload/" + name in old}
    (work / "plan.json").write_text(json.dumps(plan, indent=2), encoding="utf-8")
    # Stage and verify all new bytes outside engine asset folders before touching local files.
    for i, name in enumerate(changes):
        source, info = files["payload/" + name]
        staged = work / f"{i}.new"
        shutil.copyfile(source, staged)
        check(staged, info)
    project = receipt.parent.parent
    _safe(project, *dest.relative_to(project).parts)
    _check_local(dest, previous, record)
    installed, created = [], []
    try:
        if not previous:
            if not dest.parent.exists():
                dest.parent.mkdir()
                created.append(dest.parent)
            dest.mkdir()
            created.append(dest)
        for i, name in enumerate(changes):
            raw = "payload/" + name
            path = _safe(dest, *PurePosixPath(name).parts)
            staged, backup = work / f"{i}.new", None
            if raw in old:
                backup = work / f"{i}.old"
                shutil.copy2(path, backup)
                try:
                    check(backup, old[raw])
                    check(_safe(project, *path.relative_to(project).parts), old[raw])
                except (ValueError, OSError) as exc:
                    raise Conflict("File changed during backup: " + name) from exc
                os.replace(staged, path)
            else:
                parent = dest
                for part in PurePosixPath(name).parts[:-1]:
                    parent = parent / part
                    if not parent.exists():
                        parent.mkdir()
                        created.append(parent)
                _install_new(staged, path)
            installed.append((path, backup, files[raw][1]))
        # An earlier install may have changed while a later file was being backed up.
        for path, _, info in installed:
            check(_safe(project, *path.relative_to(project).parts), info)
        _commit(work, receipt, previous, record)
    except Exception:
        failures = []
        for path, backup, info in reversed(installed):
            try:
                check(_safe(project, *path.relative_to(project).parts), info)
                if backup:
                    os.replace(backup, path)
                else:
                    path.unlink()
            except (ValueError, OSError):
                failures.append(str(path))
        for directory in reversed(created):
            try:
                directory.rmdir()  # Never recursively delete a project subtree.
            except OSError:
                pass
        if failures:
            raise RecoveryRequired("Inspect backups in " + str(work) + ": " + ", ".join(failures))
        raise


def sync_project(path, dry_run=False):
    manifest, files = read_manifest()
    project, root = _project(path, manifest["target"])
    receipt, dest, previous, record, status = _plan(project, root, manifest, files)
    _check_local(dest, previous, record)
    if not dry_run and status != "unchanged":
        with _transaction(receipt, previous, record) as work:
            _apply(work, receipt, dest, previous, record, files)
    entry = dest.joinpath(*PurePosixPath(record["entry"]).parts[1:])
    return _report(receipt, record, status, entry, dry_run)


def _import_task(unreal, source, dest, replace):
    task = unreal.AssetImportTask()
    for key, value in (("filename", str(source)), ("destination_path", dest),
                       ("automated", True), ("replace_existing", replace), ("save", True),
                       ("replace_existing_settings", False), ("async_", False)):
        task.set_editor_property(key, value)
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    imported = [str(p) for p in task.get_editor_property("imported_object_paths")]
    if not imported:
        raise RuntimeError("No assets imported. Check the editor's import log.")
    return sorted(imported)


def import_unreal(manifest, files):
    import unreal

    dest = "/Game/Modara/MD_" + uuid.uuid4().hex[:16]
    imported = _import_task(unreal, files[manifest["entry"]][0], dest, False)
    unreal.log("Modara: " + ", ".join(imported))


def _editor_inventory(unreal, dest, folder):
    prefix = folder + "/"
    for package in unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages():
        if str(package.get_path_name()).casefold().startswith(prefix.casefold()):
            raise Conflict("Unsaved Unreal changes in " + folder)
    library = unreal.EditorAssetLibrary
    objects = sorted(str(p) for p in library.list_assets(folder, recursive=True, include_folder=False))
    if any(not p.startswith(prefix) for p in objects):
        raise Conflict("Unexpected Unreal registry path")
    content = {}

    def visit(directory):
        for child in directory.iterdir():
            path = _safe(directory, child.name)
            if path.is_dir():
                visit(path)
            elif path.suffix.lower() in (".uasset", ".uexp", ".ubulk", ".uptnl"):
                content[path.relative_to(dest).as_posix()] = _digest(path)
            else:
                raise Conflict("Unmanaged Unreal content: " + str(path))

    if dest.exists():
        visit(dest)
    packages = {prefix + p[:-7] for p in content if p.endswith(".uasset")}
    if {p.split(".", 1)[0] for p in objects} != packages:
        raise Conflict("Unreal registry and saved packages disagree. Check the editor.")
    return objects, content


def sync_unreal(dry_run=True):
    """Explicit editor-only import. Let Unreal manage its packages and saves."""
    import unreal

    manifest, files = read_manifest()
    if manifest["target"] != "unreal":
        raise ValueError("Choose an Unreal delivery")
    paths = unreal.Paths
    project = Path(paths.convert_relative_path_to_full(paths.project_dir())).resolve(strict=True)
    content = _safe(project, "Content")
    if not content.is_dir() or content != Path(
            paths.convert_relative_path_to_full(paths.project_content_dir())).resolve(strict=True):
        raise ValueError("Expected the editor project's local Content directory")
    receipt, dest, previous, record, status = _plan(project, content, manifest, files)
    folder = "/Game/Modara/" + record["assetId"]
    objects, stored = _editor_inventory(unreal, dest, folder)
    if previous:
        if (not objects or previous.get("objects") != objects or
                previous.get("imported") != objects or previous.get("contentFiles") != stored):
            raise Conflict("Local Unreal packages changed or unknown content found")
    elif objects or unreal.EditorAssetLibrary.does_directory_exist(folder):
        raise Conflict("Unmanaged Unreal directory: " + folder)
    if not dry_run and status != "unchanged":
        with _transaction(receipt, previous, record) as work:
            if not (record["added"] or record["changed"] or record["retained"]):
                record.update(objects=objects, imported=objects, contentFiles=stored)
                _commit(work, receipt, previous, record)
            else:
                try:
                    source = files[manifest["entry"]][0]
                    imported = _import_task(unreal, source, folder, bool(previous))
                    current, hashes = _editor_inventory(unreal, dest, folder)
                    if imported != current or not set(objects).issubset(current):
                        raise RuntimeError("Editor did not update the managed object paths")
                    record.update(objects=current, imported=imported, contentFiles=hashes)
                    _commit(work, receipt, previous, record)
                    objects = current
                except Exception as exc:
                    # Never restore live Unreal packages by manipulating files behind the editor.
                    raise RecoveryRequired(f"Review {folder} and {work} before retrying: {exc}") from exc
    report = _report(receipt, record, status, folder, dry_run)
    report["objects"] = objects
    unreal.log("Modara: " + json.dumps(report))
    return report


def main():
    # Editor runners can supply their own argv. Explicit validation must never import anything.
    if "unreal" in sys.modules and not {"--verify", "--sync", "--dry-run"}.intersection(sys.argv[1:]):
        manifest, files = read_manifest()
        if manifest["target"] == "unreal":
            import_unreal(manifest, files)
            return
    parser = argparse.ArgumentParser(allow_abbrev=False)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--project", help="Unity, Godot or custom project root")
    action.add_argument("--verify", action="store_true", help="Validate only")
    parser.add_argument("--sync", action="store_true", help="Apply a published snapshot in place")
    parser.add_argument("--dry-run", action="store_true", help="Preview --sync without writing")
    args = parser.parse_args()
    if args.dry_run and not args.sync:
        parser.error("--dry-run requires --sync")
    if args.sync and args.project is None:
        parser.error("--sync requires --project")
    if args.sync:
        try:
            result = sync_project(args.project, dry_run=args.dry_run)
        except (OSError, ValueError, RuntimeError, TypeError, KeyError) as exc:
            conflict = isinstance(exc, Conflict)
            print(json.dumps(dict(status="conflict" if conflict else "error",
                                  dryRun=args.dry_run, message=str(exc))))
            raise SystemExit(2 if conflict else 1)
        print(json.dumps(result))
        return
    manifest, files = read_manifest()
    if args.project:
        copy_to_project(manifest, files, args.project)
    elif manifest["target"] == "unreal" and not args.verify:
        import_unreal(manifest, files)
    else:
        print(json.dumps({"target": manifest["target"], "entry": manifest["entry"],
                          "verified": len(files)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
