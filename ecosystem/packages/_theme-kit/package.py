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
if manifest["version"] != package["version"] or manifest["schema"] != "kujo.theme/v1":
    raise SystemExit("Theme manifest schema or version does not match the package")

paths = [root / name for name in (
    "CHANGELOG.md", "LICENSE", "README.md", "kujo-theme.json", "package.json", "server.mjs", "kit.mjs", "seed.mjs", "package.mjs",
)]
for directory in ("app", "demo", "public", "screenshots", "test"):
    paths.extend(path for path in (root / directory).rglob("*") if path.is_file())
entries = {path.relative_to(root).as_posix(): path for path in paths}
for name in ("presentation.mjs", "blocks.mjs", "blocks.css", "index.mjs", "cms.mjs", "html.mjs", "server.mjs", "seed.mjs", "media.mjs", "testing.mjs", "package.py"):
    entries[f"_theme-kit/{name}"] = kit / name
if len(entries) > 2000:
    raise SystemExit("Too many files for CMS archive ingestion")
for path in paths:
    if not path.resolve().is_relative_to(root) or path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
        raise SystemExit(f"Invalid theme package file: {path.relative_to(root)}")
expanded_size = sum(path.stat().st_size for path in entries.values())
if expanded_size > 64 * 1024 * 1024:
    raise SystemExit("Package exceeds expanded size limit")
for name in (*manifest["entrypoints"].values(), *manifest["templates"].values(), *sum(manifest["assets"].values(), [])):
    if name not in entries:
        raise SystemExit(f"Missing manifest path {name}")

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
    if archive.stat().st_size > 16 * 1024 * 1024:
        raise SystemExit("Package exceeds compressed size limit")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    release = {
        "schema": "kujo.cms.extension-release/v1", "kind": "theme", "key": manifest["key"],
        "version": manifest["version"], "artifact": filename, "sha256": digest,
        "size_bytes": archive.stat().st_size, "file_count": len(entries),
        "expanded_bytes": expanded_size,
    }
    receipt = Path(tmp) / "release.json"
    receipt.write_text(json.dumps(release, indent=2) + "\n")
    archive.replace(dist / filename)
    receipt.replace(dist / "release.json")
print(f"{filename} {digest}")
