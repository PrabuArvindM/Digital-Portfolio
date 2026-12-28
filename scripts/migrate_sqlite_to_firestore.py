#!/usr/bin/env python3
"""Migrate portfolio SQLite tables and static API payloads into Cloud Firestore."""

import json
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict

import requests

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

from app.routers.github import get_github_repos
from app.routers.jarvis_hub import get_ocr_roadmap, get_pegasus_roadmap

PROJECT_ID = "prabu-arvind-portfolio"
DB_PATH = ROOT_DIR / "app" / "data" / "portfolio.db"
FIRESTORE_BASE = (
    f"https://firestore.googleapis.com/v1/projects/{PROJECT_ID}"
    "/databases/(default)/documents"
)


def get_access_token() -> str:
    """Retrieve a short-lived OAuth2 access token from gcloud CLI."""
    token = subprocess.check_output(
        ["gcloud", "auth", "print-access-token"], text=True
    ).strip()
    if not token:
        raise RuntimeError("Failed to get access token from gcloud.")
    return token


def to_firestore_value(value: Any) -> Dict[str, Any]:
    """Convert a Python value into Firestore REST API Value JSON."""
    if value is None:
        return {"nullValue": None}
    if isinstance(value, bool):
        return {"booleanValue": value}
    if isinstance(value, int):
        return {"integerValue": str(value)}
    if isinstance(value, float):
        return {"doubleValue": value}
    if isinstance(value, str):
        return {"stringValue": value}
    if isinstance(value, list):
        return {"arrayValue": {"values": [to_firestore_value(v) for v in value]}}
    if isinstance(value, dict):
        return {
            "mapValue": {
                "fields": {str(k): to_firestore_value(v) for k, v in value.items()}
            }
        }
    return {"stringValue": str(value)}


def upsert_document(
    session: requests.Session, collection: str, doc_id: str, data: Dict[str, Any]
) -> None:
    """Create or overwrite a Firestore document using the REST API."""
    url = f"{FIRESTORE_BASE}/{collection}/{doc_id}"
    payload = {"fields": {str(k): to_firestore_value(v) for k, v in data.items()}}
    resp = session.patch(url, json=payload, timeout=30)
    if not resp.ok:
        raise RuntimeError(
            f"Firestore write failed for {collection}/{doc_id}: "
            f"{resp.status_code} {resp.text}"
        )


def migrate_table(
    session: requests.Session,
    cursor: sqlite3.Cursor,
    table: str,
    collection: str,
    id_field: str = "id",
    transform=None,
) -> int:
    """Migrate all rows from a SQLite table into a Firestore collection."""
    rows = [dict(r) for r in cursor.execute(f"SELECT * FROM {table}").fetchall()]
    for row in rows:
        doc = transform(row) if transform else row
        doc_id = str(row[id_field])
        upsert_document(session, collection, doc_id, doc)
    return len(rows)


def main() -> None:
    if not DB_PATH.exists():
        raise FileNotFoundError(f"SQLite database not found at {DB_PATH}")

    token = get_access_token()
    session = requests.Session()
    session.headers.update(
        {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "x-goog-user-project": PROJECT_ID,
        }
    )

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    counts = {}
    counts["projects"] = migrate_table(session, cur, "projects", "projects", id_field="slug")
    counts["blogs"] = migrate_table(session, cur, "blogs", "blogs", id_field="slug")
    counts["comments"] = migrate_table(
        session,
        cur,
        "comments",
        "comments",
        id_field="id",
        transform=lambda r: {
            "id": r["id"],
            "blog_id": r["blog_id"],
            "author_name": r["author_name"],
            "comment": r["comment"],
            "created_at": r["created_at"],
        },
    )
    counts["patents"] = migrate_table(session, cur, "patents", "patents")

    def parse_internship(row: Dict[str, Any]) -> Dict[str, Any]:
        item = dict(row)
        if isinstance(item.get("highlights"), str):
            try:
                item["highlights"] = json.loads(item["highlights"])
            except Exception:
                pass
        return item

    counts["internships"] = migrate_table(
        session, cur, "internships", "internships", transform=parse_internship
    )
    counts["certifications"] = migrate_table(session, cur, "certifications", "certifications")
    counts["achievements"] = migrate_table(session, cur, "achievements", "achievements")

    nl_rows = [
        dict(r)
        for r in cur.execute(
            "SELECT id, report_date, newsletter_json, created_at FROM jarvis_newsletters ORDER BY report_date DESC"
        ).fetchall()
    ]
    for idx, row in enumerate(nl_rows):
        parsed = json.loads(row["newsletter_json"])
        doc_data = {
            "id": row["id"],
            "report_date": row["report_date"],
            "created_at": row["created_at"],
            **parsed,
        }
        upsert_document(session, "jarvis_newsletters", row["report_date"], doc_data)
        if idx == 0:
            upsert_document(session, "jarvis_newsletters", "latest", doc_data)
    counts["jarvis_newsletters"] = len(nl_rows)

    conn.close()

    repos = get_github_repos()
    for idx, repo in enumerate(repos, start=1):
        upsert_document(session, "github_repos", f"repo-{idx}", {"order": idx, **repo})
    counts["github_repos"] = len(repos)

    upsert_document(session, "jarvis_guides", "ocr-roadmap", get_ocr_roadmap())
    upsert_document(session, "jarvis_guides", "pegasus-roadmap", get_pegasus_roadmap())
    counts["jarvis_guides"] = 2

    print("Firestore migration complete:")
    for col, cnt in counts.items():
        print(f"  - {col}: {cnt} document(s)")


if __name__ == "__main__":
    main()
