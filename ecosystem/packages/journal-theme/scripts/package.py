"""Create a reproducible source ZIP for Journal."""
import hashlib
import json
import os
from pathlib import Path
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
    assert path.resolve().is_relative_to(root) and not path.is_symlink(), path
assert len(paths) <= 2000, "Too many files for CMS archive ingestion"
temporary = archive.with_suffix(".tmp")
try:
    with ZipFile(temporary, mode="w", compression=ZIP_STORED) as package:
        for path in sorted(paths):
            entry = ZipInfo(path.relative_to(root).as_posix(), (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, path.read_bytes())
    contents = temporary.read_bytes()
    assert len(contents) <= 16 * 1024 * 1024, "Package exceeds compressed size limit"
    os.replace(temporary, archive)
finally:
    temporary.unlink(missing_ok=True)
digest = hashlib.sha256(contents).hexdigest()
archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n")
print(f"{archive.relative_to(root)} {digest}")
