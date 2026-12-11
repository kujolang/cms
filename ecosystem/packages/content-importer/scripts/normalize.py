#!/usr/bin/env python3
"""Normalize a bounded local export into the content importer wire contract."""
import argparse
import csv
import io
import json
import os
from pathlib import Path
import re
import stat
import sys
import unicodedata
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


def unique_fields(pairs):
    output = {}
    for key, value in pairs:
        if key in output:
            raise ValueError("Duplicate field: " + key)
        output[key] = value
    return output


def rows(content, kind, delimiter=",", type_map=None):
    if kind == "json":
        raw = json.loads(content, object_pairs_hook=unique_fields)
        if not isinstance(raw, list):
            raise ValueError("JSON export must contain an array of entry objects")
        return raw
    if kind == "csv":
        reader = csv.DictReader(io.StringIO(content), delimiter=delimiter, strict=True)
        if not reader.fieldnames or any(not name.strip() for name in reader.fieldnames) or len(set(reader.fieldnames)) != len(reader.fieldnames):
            raise ValueError("CSV field names must be nonempty and unique")
        output = []
        for row in reader:
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"CSV line {reader.line_num} does not match the column count")
            output.append(row)
        return output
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
        type_map = {"post": "article", "page": "page"} if type_map is None else type_map
        normalized = []
        for item in root.findall("./channel/item"):
            post_type = wxr_text(item, "post_type")
            if post_type in type_map:
                excerpt = wxr_text(item, "encoded", "excerpt/")
                normalized.append({"title": item.findtext("title"), "slug": wxr_text(item, "post_name"),
                    "body": item.findtext(f"{{{CONTENT_NAMESPACE}}}encoded"),
                    "excerpt": excerpt if excerpt is not None else item.findtext("description", ""),
                    "type": type_map[post_type]})
        return normalized
    if root.tag != "entries":
        raise ValueError("XML export must use the entries root")
    output = []
    for index, entry in enumerate(root.findall("entry"), start=1):
        for field in entry:
            if len(field):
                raise ValueError(f"Nested XML in entry {index} field {field.tag}; use escaped text or CDATA")
        output.append(unique_fields((child.tag, child.text or "") for child in entry))
    return output


def normalize(filename, kind, mappings, delimiter=",", type_map=None):
    with os.fdopen(os.open(filename, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0)), "rb") as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise ValueError("Use a regular source file")
        raw = source.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError("Use a source file up to 1 MiB")
    default_types = {"post": "article", "page": "page"}
    records = rows(raw.decode("utf-8-sig"), kind, delimiter, {**default_types, **(type_map or {})})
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
            letters = unicodedata.normalize("NFKD", item["title"].casefold())
            letters = "".join(character for character in letters if not unicodedata.combining(character))
            item["slug"] = re.sub(r"[^a-z0-9]+", "-", letters).strip("-")[:64].rstrip("-")
            if len(item["slug"]) < 2:
                raise ValueError("Provide an explicit slug for a title that cannot produce one")
        output.append(item)
    return {"schema": "kujo.cms.draft-import/v1", "entries": output}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("json", "csv", "markdown", "xml", "wordpress"))
    parser.add_argument("source", type=Path)
    parser.add_argument("--map", action="append", default=[], metavar="FIELD=SOURCE")
    parser.add_argument("--delimiter", choices=("comma", "semicolon", "tab"), default="comma")
    parser.add_argument("--type-map", action="append", default=[], metavar="WXR_TYPE=CMS_TYPE")
    args = parser.parse_args()
    if args.delimiter != "comma" and args.kind != "csv":
        parser.error("--delimiter applies to CSV only")
    if args.type_map and args.kind != "wordpress":
        parser.error("--type-map applies to WordPress only")
    type_map = {}
    for entry in args.type_map:
        source, delimiter, target = entry.partition("=")
        if not delimiter or source in type_map or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", source) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{1,63}", target):
            parser.error("Use unique WXR_TYPE=CMS_TYPE mappings")
        type_map[source] = target
    mappings = {}
    for entry in args.map:
        name, delimiter, source = entry.partition("=")
        if not delimiter or name not in FIELDS or not source or name in mappings:
            parser.error("Use unique supported FIELD=SOURCE mappings")
        mappings[name] = source
    try:
        delimiter = {"comma": ",", "semicolon": ";", "tab": "\t"}[args.delimiter]
        print(json.dumps(normalize(args.source, args.kind, mappings, delimiter, type_map), ensure_ascii=False))
    except (ValueError, UnicodeError, OSError, csv.Error, ElementTree.ParseError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1) from error


if __name__ == "__main__":
    main()
