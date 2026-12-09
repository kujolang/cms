"""Extract one digest-pinned portable theme into an empty private directory."""

import shutil
import stat
import sys
import zipfile
from pathlib import Path

MAX_EXPANDED = 64 * 1024 * 1024
MAX_FILES = 2000


def extract(archive, destination):
    targets = set()
    expanded = 0
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if not entries or len(entries) > MAX_FILES:
            raise ValueError("Unsupported archive entry count")
        for entry in entries:
            raw_path = entry.orig_filename.removesuffix("/")
            parts = raw_path.split("/")
            if (any(part in ("", ".", "..") for part in parts)
                    or any(character in raw_path for character in "\\:\0")
                    or any(ord(character) < 32 for character in raw_path)
                    or len(parts) > 24 or len(raw_path) > 400):
                raise ValueError("Unsafe package path")
            identity = raw_path.casefold()
            mode = stat.S_IFMT(entry.external_attr >> 16)
            if identity in targets or mode not in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG):
                raise ValueError("Duplicate or non-regular package path")
            targets.add(identity)
            expanded += entry.file_size
            if expanded > MAX_EXPANDED:
                raise ValueError("Package exceeds expanded-size limit")

            target = destination.joinpath(*parts)
            if entry.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(entry) as incoming, target.open("xb") as output:
                shutil.copyfileobj(incoming, output, 64 * 1024)
            target.chmod(0o644)


if __name__ == "__main__":
    try:
        extract(Path(sys.argv[1]), Path(sys.argv[2]))
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile) as error:
        raise SystemExit(f"Theme extraction failed: {error}")
