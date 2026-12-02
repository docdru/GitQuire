#!/usr/bin/env bash
set -euo pipefail
image="$1"
docker run --rm --entrypoint node "$image" --no-warnings -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(":memory:");
db.exec("CREATE VIRTUAL TABLE pages USING fts5(path UNINDEXED, body, tokenize = \"unicode61 remove_diacritics 2\")");
db.prepare("INSERT INTO pages (path, body) VALUES (?, ?)").run("a.md", "Café im Wiki");
const hits = db.prepare("SELECT path FROM pages WHERE pages MATCH ?").all("cafe");
const version = db.prepare("SELECT sqlite_version() AS v").get().v;
console.log(JSON.stringify({ node: process.version, arch: process.arch, sqlite: version, fts5: hits.length === 1 }));
if (hits.length !== 1) process.exit(1);
'
