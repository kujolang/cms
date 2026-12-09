#!/usr/bin/env python3
"""Normalize a bounded local export into the content importer wire contract."""
import argparse
import csv
import io
import json
from pathlib import Path
import re
import sys
from xml.etree import ElementTree

FIELDS = ("title", "slug", "body", "excerpt", "type")
LIMIT = 1024 * 1024
WXR_NAMESPACES = tuple(f"http://wordpress.org/export/{version}/" for version in ("1.2", "1.1", "1.0"))
CONTENT_NAMESPACE = "http://purl.org/rss/1.0/modules/content/"


def wxr_text(item, tag, suffix=""):
    for namespace in WXR_NAMESPACES:
        value = item.findtext(f"{{{namespace}{suffix}}}{tag}")
        if value is not None:
            return value
    return None


def rows(content, kind):
    if kind == "json":
        raw = json.loads(content)
        if not isinstance(raw, list):
            raise ValueError("JSON export must contain an array of entry objects")
        return raw
    if kind == "csv":
        reader = csv.DictReader(io.StringIO(content))
        if not reader.fieldnames or len(set(reader.fieldnames)) != len(reader.fieldnames):
            raise ValueError("CSV field names must be unique")
        return list(reader)
    if kind == "markdown":
        parts = re.split(r"^---\s*$", content, maxsplit=2, flags=re.MULTILINE)
        if len(parts) != 3 or parts[0].strip():
            raise ValueError("Markdown needs leading flat field metadata between --- lines")
        result = {"body": parts[2].lstrip("\r\n")}
        for line in parts[1].strip().splitlines():
            key, delimiter, value = line.partition(":")
            if not delimiter or key.strip() in result:
                raise ValueError("Use unique key: value Markdown metadata lines")
            result[key.strip()] = value.strip()
        return [result]
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", content, flags=re.IGNORECASE):
        raise ValueError("XML document types and entity declarations are disabled")
    root = ElementTree.fromstring(content)
    if kind == "wordpress":
        if root.tag != "rss":
            raise ValueError("Use a WordPress WXR RSS export")
        normalized = []
        for item in root.findall("./channel/item"):
            post_type = wxr_text(item, "post_type")
            if post_type in ("post", "page"):
                excerpt = wxr_text(item, "encoded", "excerpt/")
                normalized.append({"title": item.findtext("title"), "slug": wxr_text(item, "post_name"),
                    "body": item.findtext(f"{{{CONTENT_NAMESPACE}}}encoded"),
                    "excerpt": excerpt if excerpt is not None else item.findtext("description", ""),
                    "type": "page" if post_type == "page" else "article"})
        return normalized
    if root.tag != "entries":
        raise ValueError("XML export must use the entries root")
    return [{child.tag: child.text or "" for child in entry} for entry in root.findall("entry")]


def normalize(filename, kind, mappings):
    with filename.open("rb") as source:
        raw = source.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError("Use a source file up to 1 MiB")
    records = rows(raw.decode("utf-8-sig"), kind)
    if not 1 <= len(records) <= 100:
        raise ValueError("Import between 1 and 100 draft entries")
    output = []
    for record in records:
        if not isinstance(record, dict):
            raise ValueError("Each source record must be an object")
        item = {name: record.get(mappings.get(name, name)) for name in FIELDS}
        item["type"] = item["type"] or "article"
        item["excerpt"] = item["excerpt"] or ""
        if not item["slug"] and isinstance(item["title"], str):
            item["slug"] = re.sub(r"[^a-z0-9]+", "-", item["title"].lower()).strip("-")[:64]
        output.append(item)
    return {"schema": "kujo.cms.draft-import/v1", "entries": output}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("json", "csv", "markdown", "xml", "wordpress"))
    parser.add_argument("source", type=Path)
    parser.add_argument("--map", action="append", default=[], metavar="FIELD=SOURCE")
    args = parser.parse_args()
    mappings = {}
    for entry in args.map:
        name, delimiter, source = entry.partition("=")
        if not delimiter or name not in FIELDS or not source or name in mappings:
            parser.error("Use unique supported FIELD=SOURCE mappings")
        mappings[name] = source
    try:
        print(json.dumps(normalize(args.source, args.kind, mappings), ensure_ascii=False))
    except (ValueError, UnicodeError, OSError, ElementTree.ParseError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1) from error


if __name__ == "__main__":
    main()
