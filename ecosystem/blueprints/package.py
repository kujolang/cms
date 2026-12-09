#!/usr/bin/env python3
"""Build stable self-contained blueprint archives and detached receipts."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parent
packages = sorted(root.glob("*/blueprint.json"))
if len(sys.argv) > 1:
    requested = set(sys.argv[1:])
    packages = [item for item in packages if item.parent.name in requested]
    if {item.parent.name for item in packages} != requested:
        raise SystemExit("Unknown blueprint package")

dist = root.parent / "dist" / "blueprints"
dist.mkdir(parents=True, exist_ok=True)
for manifest_path in packages:
    subprocess.run(["node", root / "cli.mjs", "validate", manifest_path], check=True, stdout=subprocess.DEVNULL)
    manifest = json.loads(manifest_path.read_text())
    folder = manifest_path.parent
    files = {
        "blueprint.json": manifest_path,
        "README.md": folder / "README.md",
        **{f"media/{item['file']}": folder / "media" / item["file"] for item in manifest["media"]},
        **{f"runtime/{name}": root / name for name in ["cli.mjs", "manifest.mjs", "installer.mjs"]},
    }
    if manifest["id"] in {"B06", "B08"}:
        files["runtime/forms-lead-bridge.mjs"] = root / "forms-lead-bridge.mjs"
    if manifest["id"] in {"B01", "B02", "B03", "B04", "B05", "B06", "B07", "B08", "B09"}:
        files["runtime/site-gateway.mjs"] = root / "site-gateway.mjs"
    if manifest["id"] == "B01":
        files["runtime/magazine-site.mjs"] = root / "magazine-site.mjs"
        files["magazine-site.example.json"] = folder / "magazine-site.example.json"
    if manifest["id"] in {"B03", "B04"}:
        files["runtime/member-site.mjs"] = root / "member-site.mjs"
    if manifest["id"] == "B03":
        files["member-site.example.json"] = folder / "member-site.example.json"
    if manifest["id"] == "B04":
        files["runtime/course-site.mjs"] = root / "course-site.mjs"
        for fixture in ("course-site.example.json", "download-files.example.json", "field-audio-workbook.txt"):
            files[fixture] = folder / fixture
        for runtime in ("checkout-gateway.mjs", "checkout-browser.mjs"):
            files["runtime/" + runtime] = root / runtime
    if manifest["id"] in {"B02", "B05"}:
        for runtime in ("checkout-gateway.mjs", "checkout-browser.mjs"):
            files["runtime/" + runtime] = root / runtime
    if manifest["id"] == "B05":
        files["download-links.example.json"] = folder / "download-links.example.json"
    if manifest["id"] == "B06":
        files["runtime/home-services-site.mjs"] = root / "home-services-site.mjs"
        for fixture in ("home-services-site.example.json", "quote-form.example.json", "quote-lead-projection.example.json"):
            files[fixture] = folder / fixture
    if manifest["id"] == "B07":
        files["runtime/software-company-site.mjs"] = root / "software-company-site.mjs"
        files["software-site.example.json"] = folder / "software-site.example.json"
        files["demo-form.example.json"] = folder / "demo-form.example.json"
    if manifest["id"] == "B09":
        files["runtime/nonprofit-site.mjs"] = root / "nonprofit-site.mjs"
        files["nonprofit-site.example.json"] = folder / "nonprofit-site.example.json"
        files["donations-campaigns.example.json"] = folder / "donations-campaigns.example.json"
    release_version = manifest["version"]
    filename = f"{folder.name}-{release_version}.zip"
    with TemporaryDirectory(dir=dist) as scratch:
        staged = Path(scratch) / filename
        with ZipFile(staged, "w") as archive:
            for name, source in sorted(files.items()):
                entry = ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, source.read_bytes(), ZIP_DEFLATED)
        receipt = {
            "schema": "kujo.cms.blueprint-release/v1",
            "id": manifest["id"],
            "version": release_version,
            "artifact": filename,
            "sha256": hashlib.sha256(staged.read_bytes()).hexdigest(),
            "size_bytes": staged.stat().st_size,
            "file_count": len(files),
        }
        record = Path(scratch) / (filename + ".json")
        record.write_text(json.dumps(receipt, indent=2) + "\n")
        staged.replace(dist / filename)
        record.replace(dist / record.name)
        print(dist / filename)
