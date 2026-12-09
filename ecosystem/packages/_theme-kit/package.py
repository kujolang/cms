"""Build one standalone bounded Kujo CMS theme source archive."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path.cwd().resolve()
kit = Path(__file__).resolve().parent
manifest = json.loads((root / "kujo-theme.json").read_text())
package = json.loads((root / "package.json").read_text())
assert manifest["version"] == package["version"] and manifest["schema"] == "kujo.theme/v1"

paths = [root / name for name in (
    "CHANGELOG.md", "LICENSE", "README.md", "kujo-theme.json", "package.json", "server.mjs", "kit.mjs", "seed.mjs", "package.mjs",
)]
for directory in ("app", "demo", "public", "screenshots", "test"):
    paths.extend(path for path in (root / directory).rglob("*") if path.is_file())
entries = {path.relative_to(root).as_posix(): path for path in paths}
for name in ("index.mjs", "cms.mjs", "html.mjs", "server.mjs", "seed.mjs", "media.mjs", "testing.mjs", "package.py"):
    entries[f"_theme-kit/{name}"] = kit / name
assert len(entries) <= 2000
for path in paths:
    assert path.resolve().is_relative_to(root) and not path.is_symlink() and path.stat().st_size > 0, path
assert sum(path.stat().st_size for path in entries.values()) <= 64 * 1024 * 1024
for name in (*manifest["entrypoints"].values(), *manifest["templates"].values(), *sum(manifest["assets"].values(), [])):
    assert name in entries, f"Missing manifest path {name}"

dist = root / "dist"
dist.mkdir(exist_ok=True)
filename = f"cms-{manifest['key']}-theme-{manifest['version']}.zip"
with TemporaryDirectory(dir=dist) as tmp:
    archive = Path(tmp) / filename
    with ZipFile(archive, "w") as zip_file:
        for name, path in sorted(entries.items()):
            item = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            zip_file.writestr(item, path.read_bytes(), ZIP_DEFLATED)
    assert archive.stat().st_size <= 16 * 1024 * 1024
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    release = {
        "schema": "kujo.cms.extension-release/v1", "kind": "theme", "key": manifest["key"],
        "version": manifest["version"], "artifact": filename, "sha256": digest,
        "size_bytes": archive.stat().st_size, "file_count": len(entries),
        "expanded_bytes": sum(path.stat().st_size for path in entries.values()),
    }
    receipt = Path(tmp) / "release.json"
    receipt.write_text(json.dumps(release, indent=2) + "\n")
    archive.replace(dist / filename)
    receipt.replace(dist / "release.json")
print(f"{filename} {digest}")
