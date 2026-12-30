// Kein Pfad des Bau-Rechners in den Paketen: Flags für rustc und die Suche in echten Paketformaten. Die Pakete entstehen hier mit
// Pythons Standardbibliothek; mit eingebautem Pfad muss jedes auffallen, ohne ihn keines.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ANDROID_LINK_FLAGS, buildPathProblems, neutralPaths } from "../build-paths.mjs";

const HOME = "/home/erika";
const REPO = "/srv/werk/release-7";
const tmp = mkdtempSync(path.join(os.tmpdir(), "build-paths-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const search = (...files) => buildPathProblems(files, { home: HOME, roots: [REPO] });

const MAKE = `
import io, lzma, os, shutil, struct, sys, tarfile
out, text = sys.argv[1], sys.argv[2]
data = b"\\x7fELF\\x00" + os.urandom(3000) + b"value" + text.encode() + b"\\x00" + os.urandom(3000)
library = os.path.join(out, "content", "lib", "arm64-v8a")
os.makedirs(library)
open(library + "/libx.so", "wb").write(data)
os.replace(shutil.make_archive(out + "/x", "zip", out + "/content"), out + "/x.apk")
tar = io.BytesIO()
with tarfile.open(fileobj=tar, mode="w:gz") as t:
    info = tarfile.TarInfo("usr/bin/x"); info.size = len(data); t.addfile(info, io.BytesIO(data))
def member(name, body):
    return f"{name:<16}{0:<12}{0:<6}{0:<6}{100644:<8}{len(body):<10}\`\\n".encode() + body + b"\\n" * (len(body) % 2)
with open(out + "/x.deb", "wb") as f:
    f.write(b"!<arch>\\n" + member("debian-binary", b"2.0\\n") + member("data.tar.gz", tar.getvalue()))
content = struct.pack("<I", 4) + b"head" + data
stream = lzma.compress(content, lzma.FORMAT_RAW, filters=[{"id": lzma.FILTER_LZMA1, "dict_size": 1 << 23, "lc": 3, "lp": 0, "pb": 2}])
with open(out + "/x-setup.exe", "wb") as f:
    f.write(b"MZ" + b"\\x00" * 510 + struct.pack("<I", 0) + b"\\xef\\xbe\\xad\\xdeNullsoftInst" + struct.pack("<II", 4, len(stream) + 5) + b"\\x5d" + struct.pack("<I", 1 << 23) + stream)
with open(out + "/x.AppImage", "wb") as f:
    f.write(b"#!/bin/sh\\nmkdir -p squashfs-root/usr/bin && tail -c " + str(len(data)).encode() + b' "$0" > squashfs-root/usr/bin/x; exit 0\\n' + data)
`;
function packages(name, text) {
  const dir = path.join(tmp, name);
  const r = spawnSync("python3", ["-I", "-c", MAKE, dir, text], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return ["x.apk", "x.deb", "x-setup.exe", "x.AppImage"].map((f) => path.join(dir, f));
}

test("Flags: Benutzerordner und Repo ersetzt, das Repo zuletzt, vorhandene Flags und Androids Linker-Flags bleiben", () => {
  const remap = "--remap-path-prefix=/home/erika=/bau --remap-path-prefix=/srv/werk/release-7=/bau/quelle";
  assert.equal(neutralPaths({ repo: REPO, home: HOME, flags: "" }), remap);
  assert.equal(neutralPaths({ repo: REPO, home: HOME, flags: "-C opt-level=2" }), `-C opt-level=2 ${remap}`);
  assert.equal(neutralPaths({ repo: REPO, home: HOME, flags: "", link: ANDROID_LINK_FLAGS }), `-Clink-arg=-landroid -Clink-arg=-llog -Clink-arg=-lOpenSLES ${remap}`);
  assert.throws(() => neutralPaths({ repo: "/srv/mein bau", home: HOME }), /Leerzeichen/);
});

for (const [name, text, shown = text] of [
  ["benutzerordner", `${HOME}/.cargo/registry/src/x/lib.rs`],
  ["bauordner", `${REPO}/crates/a/src/lib.rs`],
  ["benutzername", "/mnt/daten/erika/crates/a/src/lib.rs", "/erika/crates/a/src/lib.rs"],
  ["anderer-rechner", "/home/konrad/a.rs"],
  ["windows", "C:\\Users\\konrad\\a.rs"],
  ["halb-ersetzt", "/bau/Werkstatt/release-7/crates/a/src/lib.rs"],
]) {
  test(`Suche meldet ${name} in .apk, .deb, Setup und .AppImage`, () => {
    for (const file of packages(name, text)) {
      const found = search(file);
      assert.equal(found.length, 1, `${path.basename(file)}: ${found}`);
      assert.ok(found[0].startsWith(`${path.basename(file)}: `) && found[0].includes(`: ${shown} (`), found[0]);
    }
  });
}

test("Ersetzte Pfade und bekannte fremde Namen halten nicht an", () => {
  for (const text of ["/bau/quelle/crates/a/src/lib.rs", "/bau/.cargo/registry/src/x/lib.rs", "/home/web_user"]) {
    assert.deepEqual(search(...packages(`gut-${text.replace(/\W/g, "")}`, text)), []);
  }
});

test("Der eigene Rechner ist nie eine Ausnahme, auch wenn der Name auf der Liste steht", () => {
  const [apk] = packages("eigener-name", "/home/sam/a.rs");
  assert.deepEqual(search(apk), []);
  assert.equal(buildPathProblems([apk], { home: "/home/sam" }).length, 1);
});

test("Oberfläche als Ordner, Text in UTF-16", () => {
  const dir = path.join(tmp, "dist");
  mkdirSync(path.join(dir, "assets"), { recursive: true });
  writeFileSync(path.join(dir, "assets/a.js"), "// src/a.jsx\n");
  assert.deepEqual(search(dir), []);
  writeFileSync(path.join(dir, "assets/b.bin"), Buffer.from(`${HOME}/a.rs`, "utf16le"));
  assert.match(search(dir)[0], /^dist: assets\/b\.bin: \/home\/erika\/a\.rs \(1×\)$/);
});

test("Was sich nicht lesen lässt, gilt nie als sauber", () => {
  const dir = path.join(tmp, "kaputt");
  mkdirSync(dir);
  const [apk, , setup] = packages("abgeschnitten", "/bau/quelle/a.rs");
  assert.deepEqual(search(apk, setup), []);
  writeFileSync(path.join(dir, "halb-setup.exe"), readFileSync(setup).subarray(0, 4000));
  assert.match(search(path.join(dir, "halb-setup.exe"))[0], /incomplete/);
  for (const name of ["a.apk", "a.deb", "a-setup.exe", "a.AppImage", "a.rpm"]) {
    writeFileSync(path.join(dir, name), "kein Paket");
    assert.match(search(path.join(dir, name))[0], /^Pfadsuche fehlgeschlagen/, name);
  }
  mkdirSync(path.join(dir, "leer"));
  assert.match(search(path.join(dir, "leer"))[0], /empty/);
  assert.match(search(path.join(dir, "fehlt.deb"))[0], /fehlgeschlagen/);
  assert.equal(search().length, 1);
});
