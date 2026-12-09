#!/usr/bin/env python3
"""Build the dependency-free development starter with deterministic ZIP metadata."""
import hashlib
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parent
manifests = sorted(root.glob("kujo-*.json"))
if len(manifests) != 1 or manifests[0].name not in ("kujo-theme.json", "kujo-plugin.json"):
    raise SystemExit("Expected exactly one Kujo theme or plugin manifest")
manifest_path = manifests[0]
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
package = json.loads((root / "package.json").read_text(encoding="utf-8"))
kind = manifest_path.stem.removeprefix("kujo-")
if manifest.get("schema") != f"kujo.{kind}/v1" or manifest["version"] != package["version"]:
    raise SystemExit("Manifest and package identity must agree")
if not re.fullmatch(r"[a-z][a-z0-9-]{1,47}", package.get("name", "")) or not re.fullmatch(
    r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?", manifest["version"]
):
    raise SystemExit("Expected a portable package name and version")
files = package.get("files")
if not isinstance(files, list) or not 1 < len(files) <= 2000 or any(
    not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*", name)
    or name.split("/", 1)[0] in ("dist", "node_modules") for name in files
):
    raise SystemExit("List regular source paths in package.json files")
if len(set(files)) != len(files) or not {manifest_path.name, "package.json"}.issubset(files):
    raise SystemExit("List the manifest and package.json once each")
sizes = {}
for name in files:
    path = root / name
    if path.resolve() != path or not path.is_file():
        raise SystemExit(f"Expected a regular source file: {name}")
    sizes[name] = path.stat().st_size
if sum(sizes.values()) > 64 * 1024 * 1024:
    raise SystemExit("Expanded source exceeds the CMS limit")
dist = root / "dist"
dist.mkdir(exist_ok=True)
with TemporaryDirectory(dir=dist) as temp:
    filename = f"{package['name']}-{manifest['version']}.zip"
    staged = Path(temp) / filename
    with ZipFile(staged, "w", ZIP_DEFLATED) as archive:
        for name in sorted(files):
            path = root / name
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, path.read_bytes(), ZIP_DEFLATED)
    if staged.stat().st_size > 16 * 1024 * 1024:
        raise SystemExit("Archive exceeds the CMS limit")
    receipt = {
        "schema": "kujo.cms.extension-release/v1", "kind": kind, "key": manifest["key"],
        "version": manifest["version"], "artifact": filename,
        "sha256": hashlib.sha256(staged.read_bytes()).hexdigest(), "size_bytes": staged.stat().st_size,
        "file_count": len(files), "expanded_bytes": sum(sizes.values()),
    }
    metadata = Path(temp) / "release.json"
    metadata.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    staged.replace(dist / filename)
    metadata.replace(dist / "release.json")
print(dist / filename)
