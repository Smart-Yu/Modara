"""Modara manual previews. Launched by the Maya shelf and the two adjacent scripts."""
import hashlib
import json
import locale
import mmap
import os
from pathlib import Path
import re
import stat
import struct
import sys
import uuid


def tr(zh, en):
    """Use the host UI when available. Never change the process-wide locale."""
    bpy = sys.modules.get("bpy")
    if bpy is not None:
        prefs = getattr(getattr(bpy, "context", None), "preferences", None)
        if not getattr(getattr(prefs, "view", None), "use_translate_interface", True):
            return en
        translations = getattr(getattr(bpy, "app", None), "translations", None)
        language = getattr(translations, "locale", "")
    else:
        try:
            language = locale.getlocale()[0]
        except (ValueError, locale.Error):
            language = None
    return zh if (language or "").casefold().startswith(("zh", "chinese")) else en


def _regular(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or getattr(info, "st_file_attributes", 0) & 0x400):
        raise FileExistsError(tr(
            "Modara 只接受独立的普通文件，请检查 ", "Modara needs a regular file without links. Check "
        ) + str(path))
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _require(condition):
    if not condition:
        raise ValueError("invalid preview structure")


def _glb(data):
    # Blender writes one JSON chunk followed by one embedded, 4-byte-aligned BIN.
    magic, version, size, length, kind = struct.unpack_from("<4sIII4s", data)
    offset = 20 + length
    _require((magic, version, size, kind) == (b"glTF", 2, len(data), b"JSON"))
    _require(length % 4 == 0 and offset + 8 < size)
    binary, kind = struct.unpack_from("<I4s", data, offset)
    _require(kind == b"BIN\0" and binary % 4 == 0 and offset + 8 + binary == size)
    doc = json.loads(data[20:offset])
    _require(doc["asset"]["version"] == "2.0" and len(doc["buffers"]) == 1)
    buffer = doc["buffers"][0]
    limit = buffer["byteLength"]
    _require("uri" not in buffer and limit > 0 and 0 <= binary - limit <= 3)
    for view in doc["bufferViews"]:
        start = view.get("byteOffset", 0)
        _require(view["buffer"] == 0 and 0 <= start < start + view["byteLength"] <= limit)

    def accessor(index, shape, widths):
        _require(index >= 0)
        item = doc["accessors"][index]
        _require(item["type"] == shape and item["bufferView"] >= 0)
        view = doc["bufferViews"][item["bufferView"]]
        width = widths[item["componentType"]]
        stride = view.get("byteStride", width)
        start, count = item.get("byteOffset", 0), item["count"]
        _require(start >= 0 and count > 0 and stride >= width)
        _require(start + (count - 1) * stride + width <= view["byteLength"])
        return count

    _require(any(0 <= n.get("mesh", -1) < len(doc["meshes"]) for n in doc["nodes"]))
    for mesh in doc["meshes"]:
        _require(mesh["primitives"])
        for p in mesh["primitives"]:
            count = accessor(p["attributes"]["POSITION"], "VEC3", {5126: 12})
            if "indices" in p:
                count = accessor(p["indices"], "SCALAR", {5121: 1, 5123: 2, 5125: 4})
            if p.get("mode", 4) == 4:
                _require(count % 3 == 0)


def _binary_fbx(data):
    _require(data[-16:] == bytes.fromhex("f85a8c6adef5d97eece90ce3758f290b"))
    version, = struct.unpack_from("<I", data, 23)
    header = struct.Struct("<QQQB" if version >= 7500 else "<IIIB")

    def nodes(start, end):
        while start < end:
            _require(start + header.size <= end)
            stop, _, size, length = header.unpack_from(data, start)
            if stop == 0:
                return
            name = start + header.size
            props = name + length
            _require(props + size <= stop <= end)
            yield data[name:props], props, props + size, stop
            start = stop

    mesh = connected = False
    for name, _, children, end in nodes(27, len(data) - 16):
        if name == b"Connections":
            connected = any(row[0] == b"C" for row in nodes(children, end))
        if name != b"Objects":
            continue
        for obj, _, fields, stop in nodes(children, end):
            if obj != b"Geometry":
                continue
            arrays = {}
            for key, pos, after, _ in nodes(fields, stop):
                if key not in (b"Vertices", b"PolygonVertexIndex"):
                    continue
                kind, count, encoding, size = struct.unpack_from("<cIII", data, pos)
                _require(encoding in (0, 1) and size > 0 and pos + 13 + size == after)
                _require(kind in (b"f", b"d") if key == b"Vertices" else kind == b"i")
                arrays[key] = count
            if b"PolygonVertexIndex" in arrays:
                _require(arrays[b"Vertices"] >= 9 and arrays[b"Vertices"] % 3 == 0)
                _require(arrays[b"PolygonVertexIndex"] >= 3)
                mesh = True
    _require(mesh and connected)


def _ascii_fbx(data):
    _require(data[:32].lstrip().startswith(b"; FBX "))
    _require(re.search(rb"\bFBXVersion:\s*7\d{3}\b", data))
    # Ignore braces in quoted names and comments. Only count arrays inside a mesh.
    stack = []
    mesh = connected = False
    arrays = {}
    for token in re.finditer(rb';[^\r\n]*|"[^"]*"|[{}"]', data):
        i = token.start()
        marker = data[i:i + 1]
        if marker == b"{":
            line = data[data.rfind(b"\n", 0, i) + 1:i].strip()
            name, _, value = line.partition(b":")
            stack.append((name, value.strip(), i + 1))
        elif marker == b"}":
            name, value, start = stack.pop()
            if name == b"Connections" and not stack:
                connected = bool(re.search(rb'(?m)^\s*C:\s*"OO",\s*-?\d+,\s*-?\d+', data[start:i]))
            if name == b"Geometry" and stack and stack[-1][0] == b"Objects":
                if value.endswith(b'"Mesh"'):
                    _require(arrays[b"Vertices"] >= 9 and arrays[b"Vertices"] % 3 == 0)
                    _require(arrays[b"PolygonVertexIndex"] >= 3)
                    mesh = True
                arrays.clear()
            if (name in (b"Vertices", b"PolygonVertexIndex") and stack
                    and stack[-1][0] == b"Geometry"):
                payload = data[start:i].strip()
                _require(value.startswith(b"*") and payload.startswith(b"a:"))
                count = int(value[1:])
                _require(payload.count(b",") + 1 == count)
                if name == b"PolygonVertexIndex":
                    _require(int(payload.rsplit(b",", 1)[-1]) < 0)
                arrays[name] = count
    _require(not stack and mesh and connected)


def _validate_preview(path):
    message = tr(
        "导出器没有生成完整的网格预览，请检查插件及导出设置",
        "Incomplete mesh preview. Check the exporter plug-in and export settings.",
    )
    info = _regular(path)
    if not info or info[2] < 32:
        raise RuntimeError(message)
    with path.open("rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        try:
            if path.suffix == ".glb":
                _glb(data)
            elif data[:23] == b"Kaydara FBX Binary  \x00\x1a\x00":
                _binary_fbx(data)
            else:
                _ascii_fbx(data)
        except (ValueError, LookupError, TypeError, AttributeError, struct.error) as error:
            raise RuntimeError(message) from error


def _record(source, output, content):
    digest = hashlib.sha256()
    with content.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    data = dict(schema="modara.preview/1", source=source.name, output=output.name,
                sha256=digest.hexdigest())
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def _managed(source, output, receipt):
    model, metadata = _regular(output), _regular(receipt)
    if model is None and metadata is None:
        return None
    if model and metadata and metadata[2] <= 4096:
        record = _record(source, output, output)
        if receipt.read_bytes() == record:
            return record
    raise FileExistsError(tr(
        "预览或记录已更改，或属于其他工程。请先备份并移走这两个文件",
        "The preview or receipt changed or belongs to another project. Back up and move both files.",
    ) + f"\n{output}\n{receipt}")


def _move_new(src, dst):
    # Never let an unexpected arrival at the destination be overwritten.
    if os.name == "nt":
        src.rename(dst)
    else:
        os.link(src, dst, follow_symlinks=False)
        src.unlink()


def _install(source, output, receipt, staged, record, previous, lock):
    new = lock / "new.json"
    saved = []
    stream = new.open("xb")
    try:
        with stream:
            stream.write(record)
        if previous:
            for path in (output, receipt):
                backup = lock / path.name
                _move_new(path, backup)
                saved.append((backup, path))
            # A user may have changed either file after preflight, even just before rename.
            if _managed(source, lock / output.name, lock / receipt.name) != previous:
                raise FileExistsError(tr("导出期间文件已更改，请检查 ", "File changed during export. Check ") + str(output))
        _move_new(new, receipt)
        try:
            _move_new(staged, output)
        except BaseException:
            if _regular(receipt) and receipt.read_bytes() == record:
                _move_new(receipt, new)
            raise
    except BaseException:
        for backup, path in saved:
            _move_new(backup, path)
        raise
    else:
        for backup, _ in saved:
            backup.unlink()
    finally:
        new.unlink(missing_ok=True)


def publish(filename, extensions, suffix, export):
    source = Path(filename or "")
    if (not source.is_absolute() or source.suffix.lower() not in extensions
            or not (initial := _regular(source))):
        raise RuntimeError(tr("请先将当前工程保存为 ", "Save the current project first as ") + " / ".join(extensions))
    output = source.with_suffix(".preview" + suffix)
    receipt = output.with_name(output.name + ".modara.json")
    lock = output.with_name("." + output.name + ".modara")
    # Keep FBX in the final directory so relative texture paths survive publication.
    staged = source.parent / (".modara-" + uuid.uuid4().hex + suffix)
    if _regular(staged):
        raise FileExistsError(str(staged))
    lock.mkdir()
    try:
        previous = _managed(source, output, receipt)
        export(staged)
        _validate_preview(staged)
        record = _record(source, output, staged)
        if _regular(source) != initial:
            raise FileExistsError(tr(
                "导出期间工程已更改，请重新同步 ", "Project changed during export. Sync again from "
            ) + str(source))
        if record != previous:
            _install(source, output, receipt, staged, record, previous, lock)
        elif _managed(source, output, receipt) != previous:
            raise FileExistsError(tr("导出期间文件已更改，请检查 ", "File changed during export. Check ") + str(output))
    finally:
        staged.unlink(missing_ok=True)
        try:
            lock.rmdir()
        except OSError as error:
            raise RuntimeError(tr(
                "同步未完成。请保留并检查恢复目录 ", "Sync incomplete. Keep and inspect the recovery folder "
            ) + str(lock)) from error
    try:
        print(f"Modara {output}")
    except UnicodeEncodeError:
        print("Modara", ascii(str(output)))
    return output


def export_maya():
    from maya import cmds

    def export(path):
        if not cmds.pluginInfo("fbxmaya", query=True, loaded=True):
            cmds.loadPlugin("fbxmaya")
        if not cmds.file(path.as_posix(), type="FBX export", exportAll=True):
            raise RuntimeError(tr(
                "Maya 未完成 FBX 导出，请检查 fbxmaya 和当前预设",
                "Maya could not export the FBX. Check fbxmaya and the active preset.",
            ))

    return publish(cmds.file(query=True, sceneName=True), (".ma", ".mb"), ".fbx", export)


def export_max(rt):
    def export(path):
        if not rt.exportFile(str(path), rt.Name("noPrompt"), selectedOnly=False, using=rt.FBXEXP):
            raise RuntimeError(tr(
                "3ds Max 未完成 FBX 导出，请检查导出器和当前预设",
                "3ds Max could not export the FBX. Check the exporter and the active preset.",
            ))

    scene = Path(rt.maxFilePath) / rt.maxFileName if rt.maxFilePath and rt.maxFileName else ""
    return publish(scene, (".max",), ".fbx", export)


if __name__ == "__main__":
    try:
        from pymxs import runtime
    except ModuleNotFoundError:
        runtime = None
    if runtime is None:
        export_maya()
    else:
        export_max(runtime)
