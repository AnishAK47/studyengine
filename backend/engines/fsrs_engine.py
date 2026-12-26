from __future__ import annotations

import json
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from fsrs import Card, Rating, Scheduler

try:
    from db import get_conn
except ImportError:
    from backend.db import get_conn

_SCHEDULER = Scheduler()
LEECH_LAPSE_THRESHOLD = 4
EXAM_CRUNCH_DAYS = 14


def create_initial_card_state() -> tuple[str, str]:
    """Create a fresh FSRS v6 Card state and return (card_json, due_at_iso)."""
    card = Card()
    return card.to_json(), card.due.isoformat()


def review_card(card_json: str, rating_int: int) -> tuple[str, str]:
    """Advance an FSRS v6 Card using rating_int (1=Again, 2=Hard, 3=Good, 4=Easy)."""
    if rating_int not in (1, 2, 3, 4):
        raise ValueError(
            f"Invalid FSRS rating {rating_int!r}. Expected 1 (Again), 2 (Hard), 3 (Good), or 4 (Easy)."
        )
    card = Card.from_json(card_json)
    rating = Rating(rating_int)
    updated_card, _review_log = _SCHEDULER.review_card(card, rating)
    return updated_card.to_json(), updated_card.due.isoformat()


def ensure_fsrs_row(conn, question_id: int) -> None:
    """Ensure a question has an initial row in fsrs_states."""
    row = conn.execute(
        "SELECT question_id FROM fsrs_states WHERE question_id = ?",
        (question_id,),
    ).fetchone()
    if row is None:
        card_json, due_at = create_initial_card_state()
        conn.execute(
            """
            INSERT INTO fsrs_states (question_id, card_json, due_at, reps, lapses, is_leech)
            VALUES (?, ?, ?, 0, 0, 0)
            """,
            (question_id, card_json, due_at),
        )


def record_fsrs_review(conn, question_id: int, rating_int: int) -> dict[str, Any]:
    """Advance and persist a question's FSRS state, including leech detection."""
    ensure_fsrs_row(conn, question_id)
    row = conn.execute(
        "SELECT card_json, reps, lapses, is_leech FROM fsrs_states WHERE question_id = ?",
        (question_id,),
    ).fetchone()
    updated_card_json, next_due_at = review_card(row["card_json"], rating_int)
    new_reps = int(row["reps"]) + 1
    new_lapses = int(row["lapses"]) + (1 if rating_int == 1 else 0)
    was_leech = bool(row["is_leech"])
    is_leech = 1 if (was_leech or (rating_int == 1 and new_lapses >= LEECH_LAPSE_THRESHOLD)) else 0

    conn.execute(
        """
        UPDATE fsrs_states
        SET card_json = ?, due_at = ?, reps = ?, lapses = ?, is_leech = ?
        WHERE question_id = ?
        """,
        (updated_card_json, next_due_at, new_reps, new_lapses, is_leech, question_id),
    )
    return {
        "card_json": updated_card_json,
        "due_at": next_due_at,
        "reps": new_reps,
        "lapses": new_lapses,
        "is_leech": bool(is_leech),
    }


def _is_exam_crunch(exam_date_str: str | None, today_utc: date) -> bool:
    if not exam_date_str:
        return False
    try:
        target = date.fromisoformat(exam_date_str[:10])
    except ValueError:
        return False
    days_left = (target - today_utc).days
    return 0 <= days_left <= EXAM_CRUNCH_DAYS


def get_due_questions(
    subject_id: int | None = None,
    limit: int = 20,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Return due questions with overdue review priority, daily new-card cap, and exam crunch pacing."""
    now_utc = datetime.now(timezone.utc)
    now_iso = now_utc.isoformat()
    today_utc = now_utc.date()

    conn = get_conn(db_path) if db_path is not None else get_conn()
    try:
        # Count brand-new questions introduced today per subject (by first attempt date)
        intro_rows = conn.execute(
            """
            SELECT q.subject_id, COUNT(*) AS cnt
            FROM (
                SELECT question_id, MIN(created_at) AS first_at
                FROM attempts
                GROUP BY question_id
            ) first_att
            JOIN questions q ON q.id = first_att.question_id
            WHERE DATE(first_att.first_at) = DATE('now')
            GROUP BY q.subject_id
            """
        ).fetchall()
        introduced_today: dict[int, int] = {
            int(r["subject_id"]): int(r["cnt"]) for r in intro_rows
        }

        query = """
            SELECT
                q.id,
                q.subject_id,
                q.node_id,
                n.title AS node_title,
                n.best_accuracy AS node_best_accuracy,
                s.exam_date,
                s.daily_new_cap,
                q.source_chunk_id,
                q.q_type,
                q.elo_difficulty,
                q.prompt_md,
                q.options_json,
                q.test_cases_json,
                q.hint_md,
                q.chain_id,
                q.chain_step,
                q.requires_flag,
                f.due_at,
                f.reps,
                f.lapses,
                f.is_leech
            FROM fsrs_states f
            JOIN questions q ON q.id = f.question_id
            JOIN skill_nodes n ON n.id = q.node_id
            JOIN subjects s ON s.id = q.subject_id
            WHERE f.due_at <= ?
        """
        params: list[Any] = [now_iso]
        if subject_id is not None:
            query += " AND q.subject_id = ?"
            params.append(subject_id)

        rows = conn.execute(query, params).fetchall()

        last_notes: dict[int, str | None] = {}
        if rows:
            q_ids = [int(r["id"]) for r in rows]
            placeholders = ",".join("?" for _ in q_ids)
            note_rows = conn.execute(
                f"""
                SELECT a.question_id, a.reflection_note
                FROM attempts a
                JOIN (
                    SELECT question_id, MAX(id) AS max_id
                    FROM attempts
                    WHERE question_id IN ({placeholders})
                      AND reflection_note IS NOT NULL
                      AND TRIM(reflection_note) != ''
                    GROUP BY question_id
                ) latest ON latest.max_id = a.id
                """,
                q_ids,
            ).fetchall()
            last_notes = {int(nr["question_id"]): str(nr["reflection_note"]) for nr in note_rows}
    finally:
        conn.close()

    review_rows = [r for r in rows if int(r["reps"]) > 0]
    new_rows = [r for r in rows if int(r["reps"]) == 0]

    def review_sort_key(r) -> tuple:
        crunch = _is_exam_crunch(r["exam_date"], today_utc)
        return (
            0 if crunch else 1,
            -int(r["lapses"]) if crunch else 0,
            float(r["node_best_accuracy"]) if crunch else 0.0,
            str(r["due_at"]),
            int(r["id"]),
        )

    def new_sort_key(r) -> tuple:
        crunch = _is_exam_crunch(r["exam_date"], today_utc)
        return (
            0 if crunch else 1,
            float(r["node_best_accuracy"]) if crunch else 0.0,
            str(r["due_at"]),
            int(r["id"]),
        )

    review_rows.sort(key=review_sort_key)
    new_rows.sort(key=new_sort_key)

    # Apply per-subject daily_new_cap to brand-new cards (reps == 0)
    capped_new_rows = []
    added_per_subject: dict[int, int] = {}
    for r in new_rows:
        sid = int(r["subject_id"])
        cap = max(0, int(r["daily_new_cap"]))
        remaining = max(0, cap - introduced_today.get(sid, 0) - added_per_subject.get(sid, 0))
        if remaining > 0:
            capped_new_rows.append(r)
            added_per_subject[sid] = added_per_subject.get(sid, 0) + 1

    ordered = (review_rows + capped_new_rows)[:limit]

    results: list[dict[str, Any]] = []
    for row in ordered:
        options = json.loads(row["options_json"]) if row["options_json"] else None
        sample_tests: list[dict[str, Any]] | None = None
        if row["test_cases_json"]:
            all_tests = json.loads(row["test_cases_json"])
            sample_tests = [tc for tc in all_tests if not tc.get("hidden", True)]

        results.append(
            {
                "id": row["id"],
                "subject_id": row["subject_id"],
                "node_id": row["node_id"],
                "node_title": row["node_title"],
                "source_chunk_id": row["source_chunk_id"],
                "q_type": row["q_type"],
                "elo_difficulty": row["elo_difficulty"],
                "prompt_md": row["prompt_md"],
                "options": options,
                "sample_test_cases": sample_tests,
                "hint_md": row["hint_md"],
                "chain_id": row["chain_id"],
                "chain_step": row["chain_step"],
                "requires_flag": row["requires_flag"],
                "due_at": row["due_at"],
                "reps": row["reps"],
                "lapses": row["lapses"],
                "is_leech": bool(row["is_leech"]),
                "last_reflection_note": last_notes.get(int(row["id"])),
            }
        )
    return results
