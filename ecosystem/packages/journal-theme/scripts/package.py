"""Create a reproducible source ZIP for Journal."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_STORED, ZipFile, ZipInfo

root = Path(__file__).resolve().parent.parent
manifest = json.loads((root / "kujo-theme.json").read_text())
output = root / "dist"
output.mkdir(exist_ok=True)
archive = output / f"cms-journal-theme-{manifest['version']}.zip"
required_files = [
    "CHANGELOG.md", "LICENSE", "README.md", "kujo-theme.json",
    "package.json", "package-lock.json", "server.mjs",
]
package_directories = ("app", "demo", "public", "scripts", "screenshots", "tests")
paths = [root / name for name in required_files]
for name in package_directories:
    paths.extend(
        path for path in (root / name).rglob("*")
        if path.is_file() and not any(
            part.startswith(".") or part == "__pycache__"
            for part in path.relative_to(root).parts
        )
    )

for path in paths:
    if not path.resolve().is_relative_to(root) or path.is_symlink() or not path.is_file():
        raise SystemExit(f"Invalid Journal package file: {path.relative_to(root)}")
if len(paths) > 2000:
    raise SystemExit("Too many files for CMS archive ingestion")
with TemporaryDirectory(dir=output) as scratch:
    temporary = Path(scratch) / archive.name
    with ZipFile(temporary, mode="w", compression=ZIP_STORED) as package:
        for path in sorted(paths):
            entry = ZipInfo(path.relative_to(root).as_posix(), (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, path.read_bytes())
    if temporary.stat().st_size > 16 * 1024 * 1024:
        raise SystemExit("Package exceeds compressed size limit")
    digest = hashlib.sha256(temporary.read_bytes()).hexdigest()
    sidecar = archive.with_suffix(".zip.sha256")
    staged_sidecar = Path(scratch) / sidecar.name
    staged_sidecar.write_text(f"{digest}  {archive.name}\n")
    temporary.replace(archive)
    staged_sidecar.replace(sidecar)
print(f"{archive.relative_to(root)} {digest}")
