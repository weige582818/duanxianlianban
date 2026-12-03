#!/usr/bin/env python3
"""Export the latest Hermes snapshot and publish it when today's data is ready."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo


PROJECT_ROOT = Path(
    os.environ.get(
        "DUANXIAN_SITE_ROOT",
        r"C:\Users\Administrator\Documents\ChatGPT\1进2网址",
    )
)
PYTHON = Path(sys.executable)
OUTPUT = PROJECT_ROOT / "data" / "dashboard.json"
EXPORTER = PROJECT_ROOT / "scripts" / "export_dashboard.py"
PUBLISHER = PROJECT_ROOT / "scripts" / "publish_to_supabase.py"
RUNTIME_LOG = PROJECT_ROOT / ".runtime" / "website-sync.log"


def write_log(message: str) -> None:
    RUNTIME_LOG.parent.mkdir(parents=True, exist_ok=True)
    with RUNTIME_LOG.open("a", encoding="utf-8") as handle:
        handle.write(f"{datetime.now(ZoneInfo('Asia/Shanghai')).isoformat()} {message}\n")


def run_script(script: Path) -> None:
    result = subprocess.run(
        [str(PYTHON), str(script)],
        cwd=PROJECT_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
        check=False,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "unknown error").strip()
        raise RuntimeError(f"{script.name} failed: {detail[:1000]}")


def main() -> int:
    today = datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y%m%d")
    try:
        run_script(EXPORTER)
        payload = json.loads(OUTPUT.read_text(encoding="utf-8"))
        data_as_of = str(payload.get("meta", {}).get("data_as_of", ""))
        if data_as_of != today:
            message = f"skipped: dashboard data is {data_as_of or 'missing'}, today is {today}"
            print(message)
            write_log(message)
            return 0

        run_script(PUBLISHER)
        message = f"published: {data_as_of}, candidates={len(payload.get('candidates', []))}"
        print(message)
        write_log(message)
        return 0
    except Exception as exc:
        message = f"failed: {exc}"
        print(message, file=sys.stderr)
        write_log(message)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
