#!/usr/bin/env python3
"""Export a sanitized, static dashboard dataset from the Hermes SQLite DB."""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = Path(
    os.environ.get(
        "HERMES_STOCK_DB",
        r"C:\Users\Administrator\AppData\Local\hermes\skills\xunlongjue\hermes_stock.db",
    )
)
DEFAULT_OUT = ROOT / "data" / "dashboard.json"
DEFAULT_REVIEW_DIR = Path(
    r"C:\Users\Administrator\AppData\Local\hermes\cron\output\77bba5d072c1"
)
DEFAULT_MORNING_DIR = Path(
    r"C:\Users\Administrator\AppData\Local\hermes\cron\output\1650e90dbd51"
)
SHANGHAI = timezone(timedelta(hours=8))
REPORT_HISTORY_LIMIT = 35


def rows(conn: sqlite3.Connection, sql: str, params: Iterable[Any] = ()) -> list[dict[str, Any]]:
    conn.row_factory = sqlite3.Row
    return [dict(row) for row in conn.execute(sql, tuple(params))]


def one(conn: sqlite3.Connection, sql: str, params: Iterable[Any] = ()) -> dict[str, Any]:
    result = rows(conn, sql, params)
    return result[0] if result else {}


def round_number(value: Any, digits: int = 2) -> float | None:
    if value is None:
        return None
    return round(float(value), digits)


def compact_stock(row: dict[str, Any]) -> dict[str, Any]:
    keys = (
        "screen_date",
        "first_board_date",
        "code",
        "name",
        "industry",
        "first_seal_time",
        "bomb_count",
        "turnover",
        "amount",
        "seal_money",
        "lu_close",
        "next_open",
        "next_gap",
        "next_close",
        "next_pct",
        "next_is_lu",
        "score",
        "pushed",
    )
    out = {key: row.get(key) for key in keys if key in row}
    for key in ("next_gap", "next_pct"):
        out[key] = round_number(out.get(key))
    turnover = round_number(out.get("turnover"))
    out["turnover"] = turnover if turnover is not None and 0 <= turnover <= 100 else None
    for key in ("amount", "seal_money", "lu_close", "next_open", "next_close"):
        if out.get(key) is not None:
            out[key] = round_number(out[key], 4)
    out["result"] = (
        "pending"
        if row.get("next_is_lu") is None
        else ("hit" if row.get("next_is_lu") == 1 else "miss")
    )
    return out


def compact_board(row: dict[str, Any]) -> dict[str, Any]:
    keys = (
        "date",
        "code",
        "name",
        "pct",
        "close",
        "amount",
        "total_cap",
        "float_cap",
        "turnover",
        "seal_time",
        "last_seal",
        "bomb_count",
        "stat",
        "industry",
        "seal_money",
    )
    out = {key: row.get(key) for key in keys}
    for key in ("pct", "close", "amount", "total_cap", "float_cap", "turnover", "seal_money"):
        out[key] = round_number(out.get(key))
    out["code"] = row.get("code")
    out["name"] = row.get("name")
    out["industry"] = row.get("industry")
    out["stat"] = row.get("stat")
    out["seal_time"] = row.get("seal_time")
    out["last_seal"] = row.get("last_seal")
    out["bomb_count"] = row.get("bomb_count")
    out["date"] = row.get("date")
    stat_days, stat_hits = parse_board_stat(str(row.get("stat") or ""))
    streak = 0
    raw = row.get("raw_json")
    if raw:
        try:
            raw_data = json.loads(raw) if isinstance(raw, str) else raw
            streak = int(float(raw_data.get("连板数") or 0))
        except (TypeError, ValueError, json.JSONDecodeError):
            streak = 0
    if not streak:
        streak = stat_hits
    out["stat_days"] = stat_days
    out["stat_hits"] = stat_hits
    out["streak"] = streak
    out["stat_label"] = f"{stat_days}天{stat_hits}板" if stat_days and stat_hits else "--"
    return out


def read_report_history(
    report_dir: Path,
    title: str,
    limit: int = REPORT_HISTORY_LIMIT,
) -> list[dict[str, Any]]:
    if not report_dir.exists():
        return []
    files = sorted(report_dir.glob("*.md"), key=lambda path: path.name, reverse=True)
    reports: list[dict[str, Any]] = []
    seen_dates: set[str] = set()
    for path in files:
        date = path.stem[:10]
        if date in seen_dates:
            continue
        try:
            content = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        marker = "## Response"
        body = content.split(marker, 1)[1].strip() if marker in content else content.strip()
        if body:
            reports.append({
                "date": date,
                "title": title,
                "markdown": body[:12000],
            })
            seen_dates.add(date)
            if len(reports) >= limit:
                break
    return reports


def read_latest_report(report_dir: Path, title: str) -> dict[str, Any] | None:
    reports = read_report_history(report_dir, title, limit=1)
    return reports[0] if reports else None


def build_payload(
    db_path: Path,
    review_dir: Path,
    morning_dir: Path,
) -> dict[str, Any]:
    if not db_path.exists():
        raise FileNotFoundError(f"Hermes database not found: {db_path}")

    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA query_only = ON")
    try:
        available = {
            row["name"]
            for row in rows(
                conn,
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            )
        }
        if "daily_screen" not in available or "first_boards" not in available:
            raise RuntimeError("The source database is missing daily_screen or first_boards.")

        latest_screen_date = one(
            conn, "SELECT MAX(screen_date) AS date FROM daily_screen"
        ).get("date")
        latest_board_date = one(
            conn, "SELECT MAX(date) AS date FROM first_boards"
        ).get("date")
        latest_kline_date = one(
            conn, "SELECT MAX(date) AS date FROM daily_kline"
        ).get("date")

        overall = one(
            conn,
            """
            SELECT
                COUNT(*) AS candidates,
                COALESCE(SUM(CASE WHEN pushed = 1 THEN 1 ELSE 0 END), 0) AS pushes,
                COALESCE(SUM(CASE WHEN pushed = 1 AND next_is_lu = 1 THEN 1 ELSE 0 END), 0) AS hits,
                MIN(screen_date) AS min_date,
                MAX(screen_date) AS max_date
            FROM daily_screen
            WHERE next_is_lu IS NOT NULL
            """,
        )
        pushes = int(overall.get("pushes") or 0)
        hits = int(overall.get("hits") or 0)
        overall["hit_rate"] = round(hits / pushes * 100, 1) if pushes else 0

        latest_market = one(
            conn,
            """
            SELECT
                date,
                COUNT(*) AS stocks,
                ROUND(AVG(pct), 2) AS avg_pct,
                SUM(CASE WHEN pct > 0 THEN 1 ELSE 0 END) AS up,
                SUM(CASE WHEN pct < 0 THEN 1 ELSE 0 END) AS down,
                SUM(CASE WHEN is_limit_up = 1 THEN 1 ELSE 0 END) AS limit_up,
                ROUND(AVG(CASE WHEN turnover BETWEEN 0 AND 100 THEN turnover END), 2) AS avg_turnover
            FROM daily_kline
            WHERE date = ?
            GROUP BY date
            """,
            (latest_kline_date,),
        )

        latest_boards = compact_board_rows(
            rows(
                conn,
                """
                SELECT *
                FROM first_boards
                WHERE date = ?
                ORDER BY
                    CAST(substr(stat, 1, instr(stat, '/') - 1) AS INTEGER) DESC,
                    amount DESC
                """,
                (latest_board_date,),
            )
        )
        latest_boards.sort(
            key=lambda item: (
                int(item.get("streak") or 0),
                float(item.get("amount") or 0),
            ),
            reverse=True,
        )

        sectors = rows(
            conn,
            """
            SELECT
                COALESCE(NULLIF(industry, ''), '其他') AS name,
                COUNT(*) AS count,
                ROUND(SUM(amount), 0) AS amount
            FROM first_boards
            WHERE date = ?
            GROUP BY COALESCE(NULLIF(industry, ''), '其他')
            ORDER BY count DESC, amount DESC
            LIMIT 20
            """,
            (latest_board_date,),
        )

        candidates = compact_stock_rows(
            rows(
                conn,
                """
                SELECT *
                FROM daily_screen
                WHERE screen_date >= (
                    SELECT MIN(screen_date)
                    FROM (
                        SELECT DISTINCT screen_date
                        FROM daily_screen
                        ORDER BY screen_date DESC
                        LIMIT 60
                    )
                )
                ORDER BY screen_date DESC, pushed DESC, score DESC, next_pct DESC
                """,
            )
        )

        daily_history = rows(
            conn,
            """
            SELECT
                screen_date AS date,
                COUNT(*) AS candidates,
                COALESCE(SUM(CASE WHEN pushed = 1 THEN 1 ELSE 0 END), 0) AS pushes,
                COALESCE(SUM(CASE WHEN pushed = 1 AND next_is_lu = 1 THEN 1 ELSE 0 END), 0) AS hits,
                ROUND(AVG(score), 1) AS avg_score
            FROM daily_screen
            WHERE next_is_lu IS NOT NULL
            GROUP BY screen_date
            ORDER BY screen_date
            """,
        )
        for day in daily_history:
            day_pushes = int(day.get("pushes") or 0)
            day_hits = int(day.get("hits") or 0)
            day["hit_rate"] = round(day_hits / day_pushes * 100, 1) if day_pushes else 0

        board_history = rows(
            conn,
            """
            SELECT date, COUNT(*) AS count
            FROM first_boards
            GROUP BY date
            ORDER BY date
            """,
        )

        market_history = rows(
            conn,
            """
            SELECT
                date,
                COUNT(*) AS stocks,
                ROUND(AVG(pct), 2) AS avg_pct,
                SUM(CASE WHEN pct > 0 THEN 1 ELSE 0 END) AS up,
                SUM(CASE WHEN pct < 0 THEN 1 ELSE 0 END) AS down,
                ROUND(AVG(CASE WHEN turnover BETWEEN 0 AND 100 THEN turnover END), 2) AS avg_turnover
            FROM daily_kline
            WHERE date IN (
                SELECT date
                FROM (
                    SELECT DISTINCT date
                    FROM daily_kline
                    ORDER BY date DESC
                    LIMIT 60
                )
            )
            GROUP BY date
            ORDER BY date
            """,
        )

        strategy_rows = rows(
            conn,
            """
            SELECT
                review_date,
                push_date,
                code,
                name,
                industry,
                push_type,
                push_score,
                push_gap,
                outcome,
                close_pct,
                is_limit_up,
                fail_reason,
                auction_gap,
                auction_vol,
                sector_count,
                seal_time,
                bomb_count
            FROM strategy_learn
            ORDER BY review_date DESC, id DESC
            LIMIT 400
            """,
        )

        push_types = rows(
            conn,
            """
            SELECT
                COALESCE(push_type, '未分类') AS type,
                COUNT(*) AS total,
                SUM(CASE WHEN is_limit_up = 1 THEN 1 ELSE 0 END) AS hits,
                ROUND(AVG(close_pct), 2) AS avg_close_pct
            FROM strategy_learn
            GROUP BY push_type
            ORDER BY total DESC
            """,
        )
        for item in push_types:
            item["hit_rate"] = (
                round(int(item["hits"] or 0) / int(item["total"]) * 100, 1)
                if item.get("total")
                else 0
            )

        fail_reasons = rows(
            conn,
            """
            SELECT
                COALESCE(NULLIF(fail_reason, ''), '未归因') AS reason,
                COUNT(*) AS count
            FROM strategy_learn
            WHERE outcome = 'miss'
            GROUP BY reason
            ORDER BY count DESC
            LIMIT 10
            """,
        )

        patterns = rows(
            conn,
            """
            SELECT
                COALESCE(pattern, '未分类') AS name,
                COUNT(*) AS count,
                ROUND(AVG(gap_days), 1) AS avg_gap_days
            FROM fanbao_learn
            GROUP BY pattern
            ORDER BY count DESC
            """,
        )

        tracking = rows(
            conn,
            """
            SELECT
                push_date,
                code,
                name,
                industry,
                push_score,
                push_type,
                last_check_date,
                status,
                hit_support_date,
                support_type
            FROM track_pool
            WHERE status = 'active'
            ORDER BY push_date DESC, push_score DESC
            LIMIT 30
            """,
        )

        latest_candidates = [
            item for item in candidates if item.get("screen_date") == latest_screen_date
        ]
        latest_pushes = [item for item in latest_candidates if item.get("pushed") == 1]
        top_score = max((item.get("score") or 0) for item in latest_pushes) if latest_pushes else 0

        payload = {
            "meta": {
                "title": "短线连板 · 一进二研究台",
                "generated_at": datetime.now(SHANGHAI).isoformat(timespec="seconds"),
                "timezone": "Asia/Shanghai",
                "data_as_of": latest_screen_date,
                "latest_market_date": latest_kline_date,
                "latest_board_date": latest_board_date,
                "source": "Hermes 本地研究数据库",
                "disclaimer": "仅用于研究与学习，不构成投资建议，不承诺任何收益。",
            },
            "summary": {
                **overall,
                "latest_candidates": len(latest_candidates),
                "latest_pushes": len(latest_pushes),
                "top_score": top_score,
                "latest_first_boards": len(latest_boards),
                "max_boards": max(
                    (int(item.get("streak") or 0) for item in latest_boards),
                    default=0,
                ),
            },
            "latest_market": latest_market,
            "latest_candidates": latest_candidates,
            "candidates": candidates,
            "daily_history": daily_history,
            "board_history": board_history,
            "market_history": market_history,
            "latest_boards": latest_boards,
            "sectors": sectors,
            "strategy": {
                "rows": strategy_rows,
                "push_types": push_types,
                "fail_reasons": fail_reasons,
            },
            "patterns": patterns,
            "tracking": tracking,
            "latest_morning": read_latest_report(morning_dir, "早盘竞价推送"),
            "latest_review": read_latest_report(review_dir, "收盘复盘"),
            "report_history": {
                "morning": read_report_history(morning_dir, "早盘竞价推送"),
                "review": read_report_history(review_dir, "收盘复盘"),
            },
        }
        return payload
    finally:
        conn.close()


def parse_board_stat(stat: str) -> tuple[int, int]:
    try:
        days, hits = stat.split("/", 1)
        return int(days), int(hits)
    except (TypeError, ValueError):
        return 0, 0


def compact_board_rows(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [compact_board(item) for item in items]


def compact_stock_rows(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [compact_stock(item) for item in items]


def write_payload(payload: dict[str, Any], output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = output.with_suffix(output.suffix + ".tmp")
    temp.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    temp.replace(output)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help="Hermes SQLite database")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="Dashboard JSON output")
    parser.add_argument(
        "--review-dir",
        type=Path,
        default=DEFAULT_REVIEW_DIR,
        help="Hermes afternoon-review output directory",
    )
    parser.add_argument(
        "--morning-dir",
        type=Path,
        default=DEFAULT_MORNING_DIR,
        help="Hermes morning-push output directory",
    )
    parser.add_argument(
        "--no-review",
        action="store_true",
        help="Do not include the latest morning and afternoon report text",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    review_dir = Path("__missing__") if args.no_review else args.review_dir
    morning_dir = Path("__missing__") if args.no_review else args.morning_dir
    payload = build_payload(args.db.resolve(), review_dir, morning_dir)
    write_payload(payload, args.out.resolve())
    print(
        f"Exported {len(payload['candidates'])} candidates, "
        f"{len(payload['latest_boards'])} latest boards to {args.out}"
    )


if __name__ == "__main__":
    main()
