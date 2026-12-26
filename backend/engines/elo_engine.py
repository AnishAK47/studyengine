from __future__ import annotations

from typing import Any

DEFAULT_BADGES: list[tuple[str, str, str]] = [
    (
        "FIRST_BLOOD",
        "First Blood",
        "Clear a BOSS node on the first try without using a hint.",
    ),
    (
        "ZERO_BUG_10",
        "Zero Bug 10",
        "Solve 10 consecutive C/C++ coding attempts correctly.",
    ),
]


def ensure_default_badges(conn) -> None:
    """Seed default mastery badges if they do not already exist."""
    conn.executemany(
        """
        INSERT OR IGNORE INTO badges (code, title, description)
        VALUES (?, ?, ?)
        """,
        DEFAULT_BADGES,
    )


def compute_elo_delta(
    player_elo: int,
    question_elo: int,
    is_correct: bool,
    k_factor: int = 32,
) -> int:
    """Compute standard Elo rating delta."""
    expected = 1.0 / (1.0 + 10.0 ** ((question_elo - player_elo) / 400.0))
    actual = 1.0 if is_correct else 0.0
    return round(k_factor * (actual - expected))


def update_subject_elo(
    conn,
    subject_id: int,
    question_elo: int,
    is_correct: bool,
    k_factor: int = 32,
) -> dict[str, int]:
    """Update subject Elo (clamped 400-3000) and peak Elo."""
    row = conn.execute(
        "SELECT elo_rating, peak_elo FROM subjects WHERE id = ?",
        (subject_id,),
    ).fetchone()
    if row is None:
        raise ValueError(f"Subject id={subject_id} not found.")

    old_elo = int(row["elo_rating"])
    old_peak = int(row["peak_elo"])
    raw_delta = compute_elo_delta(old_elo, question_elo, is_correct, k_factor=k_factor)
    new_elo = max(400, min(3000, old_elo + raw_delta))
    peak_elo = max(old_peak, new_elo)

    conn.execute(
        "UPDATE subjects SET elo_rating = ?, peak_elo = ? WHERE id = ?",
        (new_elo, peak_elo, subject_id),
    )

    return {
        "old_elo": old_elo,
        "new_elo": new_elo,
        "delta": new_elo - old_elo,
        "peak_elo": peak_elo,
    }


def check_and_unlock_badges(
    conn,
    question_id: int,
    node_id: int,
    is_correct: bool,
    used_hint: bool,
) -> list[str]:
    """Seed default badges if missing and unlock any newly earned badges."""
    ensure_default_badges(conn)
    unlocked: list[str] = []

    # FIRST_BLOOD: BOSS node cleared with first_try_clear=1 and used_hint=False
    fb_row = conn.execute(
        "SELECT unlocked_at FROM badges WHERE code = 'FIRST_BLOOD'"
    ).fetchone()
    if fb_row is not None and fb_row["unlocked_at"] is None and is_correct and not used_hint:
        node_row = conn.execute(
            "SELECT node_type, first_try_clear FROM skill_nodes WHERE id = ?",
            (node_id,),
        ).fetchone()
        if (
            node_row is not None
            and node_row["node_type"] == "BOSS"
            and bool(node_row["first_try_clear"])
        ):
            cur = conn.execute(
                """
                UPDATE badges
                SET unlocked_at = CURRENT_TIMESTAMP
                WHERE code = 'FIRST_BLOOD' AND unlocked_at IS NULL
                """
            )
            if cur.rowcount > 0:
                unlocked.append("FIRST_BLOOD")

    # ZERO_BUG_10: 10 consecutive correct CODE_C / CODE_CPP attempts
    zb_row = conn.execute(
        "SELECT unlocked_at FROM badges WHERE code = 'ZERO_BUG_10'"
    ).fetchone()
    if zb_row is not None and zb_row["unlocked_at"] is None and is_correct:
        recent_code_attempts = conn.execute(
            """
            SELECT a.is_correct
            FROM attempts a
            JOIN questions q ON q.id = a.question_id
            WHERE q.q_type IN ('CODE_C', 'CODE_CPP')
            ORDER BY a.id DESC
            LIMIT 10
            """
        ).fetchall()
        if len(recent_code_attempts) == 10 and all(
            bool(r["is_correct"]) for r in recent_code_attempts
        ):
            cur = conn.execute(
                """
                UPDATE badges
                SET unlocked_at = CURRENT_TIMESTAMP
                WHERE code = 'ZERO_BUG_10' AND unlocked_at IS NULL
                """
            )
            if cur.rowcount > 0:
                unlocked.append("ZERO_BUG_10")

    return unlocked


def recompute_node_unlocks(conn, subject_id: int) -> None:
    """Unlock skill_nodes whose prerequisites all have best_accuracy >= 0.80.

    Nodes with no prerequisites are always unlocked.
    """
    nodes = conn.execute(
        "SELECT id, best_accuracy FROM skill_nodes WHERE subject_id = ?",
        (subject_id,),
    ).fetchall()
    if not nodes:
        return

    accuracy_by_id: dict[int, float] = {
        int(row["id"]): float(row["best_accuracy"]) for row in nodes
    }
    edges = conn.execute(
        """
        SELECT e.prerequisite_id, e.target_id
        FROM node_edges e
        JOIN skill_nodes t ON t.id = e.target_id
        WHERE t.subject_id = ?
        """,
        (subject_id,),
    ).fetchall()

    prereqs_by_target: dict[int, list[int]] = {}
    for edge in edges:
        target_id = int(edge["target_id"])
        prereq_id = int(edge["prerequisite_id"])
        prereqs_by_target.setdefault(target_id, []).append(prereq_id)

    for node_id in accuracy_by_id:
        prereqs = prereqs_by_target.get(node_id, [])
        if not prereqs:
            is_unlocked = 1
        else:
            is_unlocked = (
                1 if all(accuracy_by_id.get(pid, 0.0) >= 0.80 for pid in prereqs) else 0
            )
        conn.execute(
            "UPDATE skill_nodes SET is_unlocked = ? WHERE id = ?",
            (is_unlocked, node_id),
        )
