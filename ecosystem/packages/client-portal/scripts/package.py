#!/usr/bin/env python3
"""Build the independent extension ZIP with stable order, times and modes."""
import hashlib
import json
from os import fstat
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / "kujo-plugin.json").read_text())
package = json.loads((root / "package.json").read_text())
if package["version"] != manifest["version"]:
    raise SystemExit("Manifest and package versions must match")
files = [
    "CHANGELOG.md",
    "LICENSE",
    "README.md",
    "kujo-plugin.json",
    "package.json",
    "scripts/package.py",
    "scripts/verify-cms.mjs",
    "scripts/verify-browser.py",
    "src/files.mjs",
    "src/model.mjs",
    "src/server.mjs",
    "src/store.mjs",
    "src/workspace.mjs",
    "src/workspace.css",
    "examples/config.json",
    "test/portal.test.mjs"
]
dist = root / "dist"
dist.mkdir(exist_ok=True)
filename = f"client-portal-{manifest['version']}.zip"
with TemporaryDirectory(dir=dist) as scratch:
    staged = Path(scratch) / filename
    expanded_bytes = 0
    with ZipFile(staged, "w") as archive:
        for name in files:
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            with (root / name).open("rb") as source_file:
                size = fstat(source_file.fileno()).st_size
                expanded_bytes += size
                if expanded_bytes > 64 * 1024 * 1024:
                    raise SystemExit("Package exceeds CMS expanded size limit")
                contents = source_file.read(size + 1)
                if len(contents) != size:
                    raise SystemExit(f"Package file changed during build: {name}")
            archive.writestr(info, contents, ZIP_DEFLATED)
    size_bytes = staged.stat().st_size
    if size_bytes > 16 * 1024 * 1024:
        raise SystemExit("Package exceeds CMS compressed size limit")
    sha256 = hashlib.sha256(staged.read_bytes()).hexdigest()
    receipt = {
        "schema": "kujo.cms.extension-release/v1",
        "kind": "plugin",
        "key": manifest["key"],
        "version": manifest["version"],
        "artifact": filename,
        "sha256": sha256,
        "size_bytes": size_bytes,
        "file_count": len(files),
        "expanded_bytes": expanded_bytes,
    }
    metadata = Path(scratch) / "release.json"
    metadata.write_text(json.dumps(receipt, indent=2) + "\n")
    staged.replace(dist / filename)
    metadata.replace(dist / "release.json")
print(dist / filename)
