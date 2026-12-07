"""Convert an exported roadmap ZIP into a private SQL import for TaskFlow.

Usage: python3 scripts/import-dev-roadmap.py file.zip --name Project > /private/path/import.sql
Existing projects are preserved on a repeated import. Never commit generated SQL.
"""
import argparse
import base64
from html.parser import HTMLParser
import json
from pathlib import Path
from zipfile import ZipFile


class ExportData(HTMLParser):
    def __init__(self):
        super().__init__()
        self.capture = False
        self.parts = []
        self.logo = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script":
            self.capture = attrs.get("type") == "application/json" and attrs.get("id") == "data"
        if tag == "img" and self.logo is None:
            src = attrs.get("src", "")
            if src.startswith(("data:image/png;base64,", "data:image/jpeg;base64,")):
                self.logo = src

    def handle_endtag(self, tag):
        if tag == "script":
            self.capture = False

    def handle_data(self, data):
        if self.capture:
            self.parts.append(data)


def read_export(filename):
    with ZipFile(filename) as archive:
        pages = [i for i in archive.infolist() if i.filename.endswith(".html") and not i.filename.startswith("__MACOSX/")]
        if len(pages) != 1 or pages[0].file_size > 20_000_000:
            raise ValueError("Escolha um ZIP com uma única página de roadmap de até 20 MB.")
        parser = ExportData()
        parser.feed(archive.read(pages[0]).decode("utf-8-sig"))
    roadmap = json.loads("".join(parser.parts))
    nodes = roadmap["nodes"]
    ids = {n["id"] for n in nodes}
    if roadmap["v"] != 1 or len(ids) != len(nodes) or "root" not in ids:
        raise ValueError("Formato de roadmap incompatível.")
    if any(e["a"] not in ids or e["b"] not in ids for e in roadmap["edges"]):
        raise ValueError("O arquivo contém ligações sem cartão.")
    if parser.logo:
        roadmap["logo"] = parser.logo
    return roadmap


def encode(data):
    return base64.b64encode(data.encode("utf-8")).decode("ascii")


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("zip", type=Path)
    args.add_argument("--name", required=True)
    options = args.parse_args()
    title = options.name.strip()
    if not 1 <= len(title) <= 120:
        args.error("O nome deve ter entre 1 e 120 caracteres.")
    document = json.dumps(read_export(options.zip), ensure_ascii=False, separators=(",", ":"))
    print(f"""INSERT INTO public.dev_roadmap_projects (workspace_id, name, roadmap)
VALUES ((SELECT id FROM public.workspaces WHERE slug='consultoria'),
convert_from(decode('{encode(title)}','base64'),'UTF8'),
convert_from(decode('{encode(document)}','base64'),'UTF8')::jsonb)
ON CONFLICT (workspace_id, lower(name)) DO NOTHING;""")
