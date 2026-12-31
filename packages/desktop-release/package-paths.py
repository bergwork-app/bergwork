"""Search built packages for paths of the build computer (see build-paths.mjs, which calls this).

    python3 -I package-paths.py [--own FOLDER]... <file or folder> ...

Reads .deb, .AppImage, NSIS setups (.exe), .apk and .app.tar.gz (macOS) down to the single files, a folder as it is. Prints one JSON object:
{"parts": <files searched>, "findings": [{"package", "file", "path", "count"}]}. A package that cannot be read is an error
(exit 2), never "nothing found". `--own`: this computer's folders (home, build folder). They, and the name of the home
folder anywhere in a path, always count; HARMLESS never applies to them. Python because its standard library unpacks all of these formats, Node has no LZMA.
"""
import collections
import io
import json
import lzma
import os
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import zipfile

# Names that appear in third-party libraries, in documentation examples and in the invented sample data
HARMLESS = {
    "web_user",  # Emscripten's virtual home folder
    "jimmac", "sam",  # icon sources named inside GTK
    "User",  # example in a path library's documentation
    "alex.weber", "alex.webb", "jana.hoffmann", "jane.hartley",  # Projects: sample data
}
# What build-paths.mjs puts in place of the real folders
NEUTRAL = re.compile(rb"/bau/(?:quelle|\.cargo|\.rustup|\.cache/cargo-xwin)(?![A-Za-z0-9_-])")
TAIL = rb"[^\x00-\x1f\"'<>|`]{0,140}"
UNIX = re.compile(rb"/home/([A-Za-z0-9._-]+)" + TAIL)
# Only in Mac packages. "runner": the build computers of GitHub, where PDFium and our packages come from
MAC = re.compile(rb"/Users/(?!runner/)([A-Za-z0-9._-]+)" + TAIL)
WINDOWS = re.compile(rb"[A-Za-z]:[\\/]{1,8}Users[\\/]{1,8}([A-Za-z0-9._-]+)" + TAIL)
REPLACED = re.compile(rb"/bau/" + TAIL)
WIDE = re.compile(rb"(?:[\x20-\x7e]\x00){6,}")


def folder(root):
    for base, _, names in os.walk(root):
        for name in names:
            file = os.path.join(base, name)
            if os.path.isfile(file) and not os.path.islink(file):
                with open(file, "rb") as handle:
                    yield os.path.relpath(file, root), handle.read()


def deb(data):
    if not data.startswith(b"!<arch>\n"):
        raise ValueError("not a .deb archive")
    at, seen = 8, False
    while at + 60 <= len(data):
        name = data[at:at + 16].decode("latin1").strip().rstrip("/")
        size = int(data[at + 48:at + 58])
        if ".tar" in name:
            seen = seen or name.startswith("data.tar")
            with tarfile.open(fileobj=io.BytesIO(data[at + 60:at + 60 + size])) as tar:
                for entry in tar:
                    if entry.isfile():
                        yield entry.name, tar.extractfile(entry).read()
        at += 60 + size + size % 2
    if not seen:
        raise ValueError("no data.tar in the .deb")


def mac_app(data):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for entry in tar:
            if entry.isfile():
                yield entry.name, tar.extractfile(entry).read()


def lzma_stream(data):
    props, size = data[0], struct.unpack("<I", data[1:5])[0]
    chain = [{"id": lzma.FILTER_LZMA1, "dict_size": size, "lc": props % 9, "lp": props // 9 % 5, "pb": props // 45}]
    decoder = lzma.LZMADecompressor(lzma.FORMAT_RAW, filters=chain)
    content = decoder.decompress(data[5:])
    if not decoder.eof:
        raise ValueError("NSIS data incomplete")
    return content


def nsis(data):
    at = data.find(b"\xef\xbe\xad\xdeNullsoftInst")
    if at < 0:
        raise ValueError("not an NSIS setup")
    yield "setup program", data[:at]
    body = data[at + 24:]
    if body[:3] == b"\x5d\x00\x00":  # one solid LZMA stream, what Tauri builds
        yield "setup content", lzma_stream(body)
        return
    raise ValueError("NSIS setup with an unknown compression")


def appimage(file):
    with tempfile.TemporaryDirectory(prefix="package-paths-") as target:
        # A copy, because a downloaded or copied AppImage may lack the permission to run
        program = shutil.copyfile(file, os.path.join(target, "package"))
        os.chmod(program, 0o700)
        subprocess.run([program, "--appimage-extract"], cwd=target, check=True, stdout=subprocess.DEVNULL, timeout=300)
        yield from folder(os.path.join(target, "squashfs-root"))


def parts(file):
    if os.path.isdir(file):
        return folder(file)
    if file.endswith(".AppImage"):
        return appimage(file)
    with open(file, "rb") as handle:
        data = handle.read()
    if file.endswith(".deb"):
        return deb(data)
    if file.endswith(".exe"):
        return nsis(data)
    if file.endswith(".apk"):
        archive = zipfile.ZipFile(io.BytesIO(data))
        return ((entry.filename, archive.read(entry)) for entry in archive.infolist())
    if file.endswith(".app.tar.gz"):
        return mac_app(data)
    raise ValueError("unknown package type")


def own_pattern(folders):
    """The given folders in any spelling of the separators, and the user name as part of a path"""
    words = [rb"[\\/]{1,8}".join(re.escape(part.encode()) for part in re.split(r"[\\/]", folder.rstrip("\\/"))) for folder in folders]
    user = re.split(r"[\\/]", folders[0].rstrip("\\/"))[-1] if folders else ""
    if user:
        words.append(rb"[\\/]" + re.escape(user.encode()) + rb"(?=[\\/])")
    return re.compile(rb"(?:" + rb"|".join(words) + rb")" + TAIL) if words else None


def search(data, own, patterns=(UNIX, WINDOWS)):
    """Paths in `data`, also in UTF-16 text"""
    for text in (data, b"\n".join(hit.group().replace(b"\x00", b"") for hit in WIDE.finditer(data))):
        seen = set()
        for hit in own.finditer(text) if own else ():
            seen.add(hit.start())
            yield hit.group()
        for pattern in patterns:
            for hit in pattern.finditer(text):
                if hit.start() not in seen and hit.group(1).decode("latin1") not in HARMLESS:
                    yield hit.group()
        for hit in REPLACED.finditer(text):
            if not NEUTRAL.match(hit.group()):
                yield hit.group()


def main(args):
    folders, files = [], []
    while args:
        if args[0] == "--own":
            folders.append(args[1])
            args = args[2:]
        else:
            files.append(args[0])
            args = args[1:]
    own = own_pattern(folders)
    count, found = 0, collections.Counter()
    for file in files:
        before = count
        for name, data in parts(file):
            count += 1
            for path in search(data, own, (UNIX, MAC, WINDOWS) if file.endswith(".app.tar.gz") else (UNIX, WINDOWS)):
                found[(os.path.basename(file), name, path.decode("latin1"))] += 1
        if count == before:
            raise ValueError(f"{os.path.basename(file)}: empty")
    print(json.dumps({"parts": count, "findings": [{"package": p, "file": f, "path": s, "count": n} for (p, f, s), n in found.most_common()]}))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception as error:  # noqa: BLE001 - anything unreadable stops the release
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(2)
