#!/usr/bin/env python3
"""Upload the locally generated dashboard snapshot to the protected Supabase table."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import requests


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA = ROOT / "data" / "dashboard.json"
DEFAULT_ENV = ROOT / ".env.local"


def load_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw_line in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--env", type=Path, default=DEFAULT_ENV)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    env = load_env(args.env)
    base_url = env.get("SUPABASE_URL", "").rstrip("/")
    publishable_key = env.get("SUPABASE_PUBLISHABLE_KEY", "")
    admin_email = env.get("SUPABASE_ADMIN_EMAIL", "")
    admin_password = env.get("SUPABASE_ADMIN_PASSWORD", "")
    if not all((base_url, publishable_key, admin_email, admin_password)):
        raise SystemExit(
            f"Missing Supabase connection values in {args.env}"
        )
    if not args.data.exists():
        raise SystemExit(f"Dashboard data not found: {args.data}")

    payload: dict[str, Any] = json.loads(args.data.read_text(encoding="utf-8"))
    login = requests.post(
        f"{base_url}/auth/v1/token?grant_type=password",
        headers={
            "apikey": publishable_key,
            "Content-Type": "application/json",
        },
        json={"email": admin_email, "password": admin_password},
        timeout=30,
    )
    if not login.ok:
        raise SystemExit(f"Supabase login failed ({login.status_code}): {login.text[:300]}")

    response = requests.post(
        f"{base_url}/rest/v1/rpc/dashboard_publish_snapshot",
        headers={
            "apikey": publishable_key,
            "Authorization": f"Bearer {login.json()['access_token']}",
            "Content-Type": "application/json",
            "User-Agent": "Duanxian-Dashboard-Publisher",
        },
        json={"p_payload": payload},
        timeout=60,
    )
    if not response.ok:
        raise SystemExit(
            f"Supabase publish failed ({response.status_code}): {response.text[:500]}"
        )

    print(
        "Published to Supabase:",
        payload.get("meta", {}).get("data_as_of", "unknown"),
        f"({len(payload.get('candidates', []))} candidates)",
    )


if __name__ == "__main__":
    main()
