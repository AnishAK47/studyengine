from __future__ import annotations

import csv
import io
import json
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import db
import main
from engines.fsrs_engine import ensure_fsrs_row, get_due_questions
from graders.code_grader import grade_c_cpp

LEGACY_PHASE1_SCHEMA = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    mode TEXT NOT NULL CHECK (mode IN ('STEM', 'THEORY')),
    elo_rating INTEGER NOT NULL DEFAULT 1200,
    peak_elo INTEGER NOT NULL DEFAULT 1200,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE textbooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    file_path TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE source_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    textbook_id INTEGER NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
    chapter_title TEXT NOT NULL,
    section_heading TEXT NOT NULL,
    page_start INTEGER,
    page_end INTEGER,
    markdown_text TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE skill_nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    node_type TEXT NOT NULL CHECK (node_type IN ('MODULE', 'BOSS')),
    pos_x REAL DEFAULT 0,
    pos_y REAL DEFAULT 0,
    is_unlocked BOOLEAN NOT NULL DEFAULT 0,
    best_accuracy REAL NOT NULL DEFAULT 0.0,
    first_try_clear BOOLEAN NOT NULL DEFAULT 0
);
CREATE TABLE node_edges (
    prerequisite_id INTEGER NOT NULL REFERENCES skill_nodes(id) ON DELETE CASCADE,
    target_id INTEGER NOT NULL REFERENCES skill_nodes(id) ON DELETE CASCADE,
    PRIMARY KEY (prerequisite_id, target_id)
);
CREATE TABLE questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    node_id INTEGER NOT NULL REFERENCES skill_nodes(id) ON DELETE CASCADE,
    source_chunk_id INTEGER NOT NULL REFERENCES source_chunks(id) ON DELETE CASCADE,
    q_type TEXT NOT NULL CHECK (q_type IN ('MCQ', 'MATH_SYMBOLIC', 'CODE_C', 'CODE_CPP', 'SHORT_THEORY', 'CTF_CHAIN_STEP')),
    elo_difficulty INTEGER NOT NULL DEFAULT 1200 CHECK (elo_difficulty BETWEEN 800 AND 2400),
    prompt_md TEXT NOT NULL,
    options_json TEXT,
    answer_key TEXT NOT NULL,
    test_cases_json TEXT,
    explanation_md TEXT NOT NULL,
    hint_md TEXT,
    chain_id TEXT,
    chain_step INTEGER DEFAULT 1,
    requires_flag TEXT,
    outputs_flag TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE fsrs_states (
    question_id INTEGER PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
    card_json TEXT NOT NULL,
    due_at DATETIME NOT NULL,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    is_correct BOOLEAN NOT NULL,
    error_type TEXT CHECK (error_type IN ('CONCEPTUAL_GAP', 'CALCULATION_ERROR', 'EDGE_CASE_MISSED', 'TIME_PRESSURE')),
    used_hint BOOLEAN NOT NULL DEFAULT 0,
    time_taken_sec INTEGER NOT NULL,
    rating_given INTEGER CHECK (rating_given BETWEEN 1 AND 4),
    elo_delta INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE badges (
    code TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    unlocked_at DATETIME
);
"""


def test_additive_migration() -> None:
    print("[1/5] Testing additive migration on legacy Phase 1-3 schema...")
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_db = Path(tmpdir) / "legacy.db"
        conn = db.get_conn(tmp_db)
        try:
            conn.executescript(LEGACY_PHASE1_SCHEMA)
            with conn:
                sid = conn.execute(
                    "INSERT INTO subjects (name, mode) VALUES ('Real Analysis', 'STEM')"
                ).lastrowid
                tb = conn.execute(
                    "INSERT INTO textbooks (subject_id, title, file_path) VALUES (?, 'Rudin', 'D:\\textbooks\\rudin.pdf')",
                    (sid,),
                ).lastrowid
                cid = conn.execute(
                    "INSERT INTO source_chunks (textbook_id, chapter_title, section_heading, page_start, page_end, markdown_text) VALUES (?, 'Ch 4', '4.2 Compactness', 89, 92, 'Continuous functions on compact sets attain maxima.')",
                    (tb,),
                ).lastrowid
                nid = conn.execute(
                    "INSERT INTO skill_nodes (subject_id, slug, title, node_type, is_unlocked) VALUES (?, 'ra-compact', 'Compactness', 'MODULE', 1)",
                    (sid,),
                ).lastrowid
                qid = conn.execute(
                    "INSERT INTO questions (subject_id, node_id, source_chunk_id, q_type, elo_difficulty, prompt_md, answer_key, explanation_md) VALUES (?, ?, ?, 'MCQ', 1200, 'Old Q', '0', 'Old exp')",
                    (sid, nid, cid),
                ).lastrowid
                ensure_fsrs_row_legacy = (
                    "INSERT INTO fsrs_states (question_id, card_json, due_at, reps, lapses) VALUES (?, '{}', '2026-01-01T00:00:00+00:00', 0, 0)"
                )
                conn.execute(ensure_fsrs_row_legacy, (qid,))
        finally:
            conn.close()

        # Run migration twice to confirm idempotency
        db.migrate_db(tmp_db)
        db.migrate_db(tmp_db)

        conn = db.get_conn(tmp_db)
        try:
            subj_cols = {r[1] for r in conn.execute("PRAGMA table_info(subjects)").fetchall()}
            att_cols = {r[1] for r in conn.execute("PRAGMA table_info(attempts)").fetchall()}
            fsrs_cols = {r[1] for r in conn.execute("PRAGMA table_info(fsrs_states)").fetchall()}
            assert {"exam_date", "daily_new_cap"}.issubset(subj_cols)
            assert "reflection_note" in att_cols
            assert "is_leech" in fsrs_cols

            # Existing row survived
            old_q = conn.execute("SELECT prompt_md FROM questions WHERE id = ?", (qid,)).fetchone()
            assert old_q[0] == "Old Q"

            # PROOF_CHECK insert now succeeds
            with conn:
                conn.execute(
                    "INSERT INTO questions (subject_id, node_id, source_chunk_id, q_type, elo_difficulty, prompt_md, answer_key, explanation_md) VALUES (?, ?, ?, 'PROOF_CHECK', 1400, 'Prove EVT', 'Step 1; Step 2', 'Use Bolzano-Weierstrass')",
                    (sid, nid, cid),
                )
        finally:
            conn.close()
    print("  PASS: migration preserved existing rows, added columns, and enabled PROOF_CHECK")


def test_code_runner_and_warnings() -> None:
    print("[2/5] Testing /api/code/run and -Wall warning extraction...")
    warn_c = """
#include <stdio.h>
int main(void) {
    int unused_var = 42;
    int x = 0;
    if (scanf("%d", &x) == 1) {
        printf("%d\\n", x * 3);
    }
    return 0;
}
"""
    g_res = grade_c_cpp(warn_c, "C", [{"input": "7\n", "expected_output": "21", "hidden": False}])
    assert g_res["compiled"] is True and g_res["passed"] == 1
    assert any("unused_var" in w for w in g_res["warnings"]), f"Expected warning: {g_res}"

    client = TestClient(main.app)
    r = client.post(
        "/api/code/run",
        json={"source_code": warn_c, "language": "C", "stdin_data": "9\n"},
    )
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["compiled"] is True
    assert data["status"] == "OK"
    assert data["stdout"].strip() == "27"
    assert isinstance(data["runtime_ms"], int) and data["runtime_ms"] >= 0
    assert any("unused_var" in w for w in data["warnings"]), f"Expected warning: {data}"

    # C++ sanity run
    cpp_src = "#include <iostream>\nint main(){int a; std::cin>>a; std::cout<<a+10; return 0;}"
    r2 = client.post(
        "/api/code/run",
        json={"source_code": cpp_src, "language": "CPP", "stdin_data": "5\n"},
    )
    assert r2.status_code == 200 and r2.json()["stdout"].strip() == "15"
    print(f"  PASS: custom stdin OK (runtime_ms={data['runtime_ms']}), warnings={len(data['warnings'])}")


def test_pacing_leeches_and_endpoints() -> None:
    print("[3/5] Testing daily_new_cap, Exam Crunch priority, leeches, and rewrite prompt...")
    orig_db_path = main.DB_PATH
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_db = Path(tmpdir) / "phase5a.db"
        db.init_db(db_path=tmp_db)
        main.DB_PATH = tmp_db
        try:
            client = TestClient(main.app)

            subj = client.post("/api/subjects", json={"name": "Analysis", "mode": "STEM"}).json()
            sid = subj["id"]

            # Set exam_date within 5 days and daily_new_cap = 2
            soon = (datetime.now(timezone.utc).date() + timedelta(days=5)).isoformat()
            r_pace = client.patch(
                f"/api/subjects/{sid}/pacing",
                json={"exam_date": soon, "daily_new_cap": 2},
            )
            assert r_pace.status_code == 200, r_pace.text
            assert r_pace.json()["exam_date"] == soon
            assert r_pace.json()["daily_new_cap"] == 2

            node = client.post(
                "/api/skill-nodes",
                json={"subject_id": sid, "slug": "an-1", "title": "Continuity", "node_type": "MODULE"},
            ).json()
            nid = node["id"]

            conn = db.get_conn(tmp_db)
            try:
                with conn:
                    tb = conn.execute(
                        "INSERT INTO textbooks (subject_id, title, file_path) VALUES (?, 'Baby Rudin', 'D:\\textbooks\\rudin.pdf')",
                        (sid,),
                    ).lastrowid
                    cid = conn.execute(
                        "INSERT INTO source_chunks (textbook_id, chapter_title, section_heading, page_start, page_end, markdown_text) VALUES (?, 'Ch 4', '4.1 Limits', 83, 86, 'Epsilon-delta definition of continuity on metric spaces.')",
                        (tb,),
                    ).lastrowid
            finally:
                conn.close()

            # Ingest 4 new questions including 1 PROOF_CHECK
            r_ing = client.post(
                "/api/bridge/ingest",
                json={
                    "subject_id": sid,
                    "node_id": nid,
                    "source_chunk_id": cid,
                    "batch": {
                        "section_heading": "4.1 Limits",
                        "mode": "STEM",
                        "questions": [
                            {
                                "q_type": "MCQ",
                                "elo_difficulty": 1100,
                                "prompt_md": "New Q1",
                                "options": ["A", "B"],
                                "answer_key": "0",
                                "explanation_md": "Exp 1",
                            },
                            {
                                "q_type": "MCQ",
                                "elo_difficulty": 1200,
                                "prompt_md": "New Q2",
                                "options": ["A", "B"],
                                "answer_key": "0",
                                "explanation_md": "Exp 2",
                            },
                            {
                                "q_type": "MCQ",
                                "elo_difficulty": 1350,
                                "prompt_md": "New Q3",
                                "options": ["A", "B"],
                                "answer_key": "0",
                                "explanation_md": "Exp 3",
                            },
                            {
                                "q_type": "PROOF_CHECK",
                                "elo_difficulty": 1210,
                                "prompt_md": "Prove the composition of continuous functions is continuous.",
                                "answer_key": "Choose epsilon > 0; get delta1 for g; get delta2 for f",
                                "explanation_md": "Chain the epsilon-delta bounds.",
                            },
                        ],
                    },
                },
            )
            assert r_ing.status_code == 201, r_ing.text
            q_ids = r_ing.json()["question_ids"]

            # Daily new cap = 2 -> only 2 of the 4 brand-new questions returned
            due_initial = get_due_questions(subject_id=sid, limit=20, db_path=tmp_db)
            assert len(due_initial) == 2, f"Expected 2 capped new cards, got {len(due_initial)}"

            # Turn q_ids[0] into an overdue review card with lapses=4 via 4 failed submissions
            past_due = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
            for i in range(4):
                r_sub = client.post(
                    "/api/submit",
                    json={
                        "question_id": q_ids[0],
                        "answer": "1",
                        "time_taken_sec": 10,
                        "error_type": "CONCEPTUAL_GAP",
                        "rating_given": 1,
                        "reflection_note": f"Missed quantifier order attempt {i + 1}",
                    },
                )
                assert r_sub.status_code == 200, r_sub.text
                if i < 3:
                    assert r_sub.json()["is_leech"] is False
                else:
                    assert r_sub.json()["is_leech"] is True

            # Force q_ids[0] overdue so we verify overdue review cards remain prioritized
            conn = db.get_conn(tmp_db)
            try:
                with conn:
                    conn.execute(
                        "UPDATE fsrs_states SET due_at = ? WHERE question_id = ?",
                        (past_due, q_ids[0]),
                    )
            finally:
                conn.close()

            due_after = get_due_questions(subject_id=sid, limit=20, db_path=tmp_db)
            assert due_after[0]["id"] == q_ids[0], "Overdue review card must be first"
            assert due_after[0]["is_leech"] is True
            # 1 card already introduced today, daily_new_cap=2 -> at most 1 new card left
            new_cards = [q for q in due_after if q["reps"] == 0]
            assert len(new_cards) == 1, f"Expected 1 remaining new card, got {len(new_cards)}"

            # Leeches list & rewrite prompt
            r_leeches = client.get(f"/api/leeches?subject_id={sid}")
            assert r_leeches.status_code == 200 and len(r_leeches.json()) == 1
            assert r_leeches.json()[0]["id"] == q_ids[0]

            r_rewrite = client.get(f"/api/bridge/rewrite-leech/{q_ids[0]}")
            assert r_rewrite.status_code == 200, r_rewrite.text
            rw = r_rewrite.json()
            assert rw["lapses"] == 4
            assert rw["error_counts"]["CONCEPTUAL_GAP"] == 4
            assert any("quantifier order" in n for n in rw["reflection_notes"])
            assert "Epsilon-delta definition of continuity" in rw["prompt_text"]
            assert "New Q1" in rw["prompt_text"]

            # PROOF_CHECK self-grading submission
            r_proof = client.post(
                "/api/submit",
                json={
                    "question_id": q_ids[3],
                    "answer": "Self-checked all steps on paper.",
                    "is_correct": True,
                    "rating_given": 3,
                },
            )
            assert r_proof.status_code == 200, r_proof.text
            assert r_proof.json()["is_correct"] is True
            assert r_proof.json()["grading_details"]["type"] == "PROOF_CHECK"

            print("  PASS: pacing cap, Exam Crunch priority, leech detection, rewrite prompt, PROOF_CHECK")

            print("[4/5] Testing /api/blitz/start, /api/analytics/forecast, and /api/analytics/heatmap...")
            r_blitz = client.get(f"/api/blitz/start?subject_id={sid}&count=2&duration_sec=600")
            assert r_blitz.status_code == 200, r_blitz.text
            blitz = r_blitz.json()
            assert blitz["duration_sec"] == 600 and len(blitz["questions"]) == 2
            for bq in blitz["questions"]:
                assert "answer_key" not in bq
                assert "explanation_md" not in bq
                assert "outputs_flag" not in bq

            r_fc = client.get(f"/api/analytics/forecast?days=7&subject_id={sid}")
            assert r_fc.status_code == 200
            fc = r_fc.json()
            assert len(fc) == 7 and all("date" in item and "due_count" in item for item in fc)
            assert fc[0]["due_count"] >= 1

            r_hm = client.get(f"/api/analytics/heatmap?days=30&subject_id={sid}")
            assert r_hm.status_code == 200
            hm = r_hm.json()
            assert len(hm["daily"]) == 30
            assert hm["daily"][-1]["attempts"] >= 5
            assert len(hm["lapses_by_node"]) == 1 and hm["lapses_by_node"][0]["lapses"] == 4
            print("  PASS: blitz, forecast, and heatmap endpoints returned valid payloads")

            print("[5/5] Testing /api/export/json and /api/export/csv...")
            r_json = client.get("/api/export/json")
            assert r_json.status_code == 200
            assert "attachment" in r_json.headers.get("content-disposition", "")
            exported = json.loads(r_json.text)
            assert len(exported["subjects"]) == 1 and len(exported["questions"]) == 4

            r_csv = client.get(f"/api/export/csv?subject_id={sid}")
            assert r_csv.status_code == 200
            assert "text/csv" in r_csv.headers.get("content-type", "")
            reader = list(csv.DictReader(io.StringIO(r_csv.text)))
            assert len(reader) == 4
            assert list(reader[0].keys()) == [
                "prompt_md",
                "answer_key",
                "explanation_md",
                "section_heading",
                "q_type",
                "elo_difficulty",
            ]
            print("  PASS: JSON backup and Anki CSV exports verified")
        finally:
            main.DB_PATH = orig_db_path


if __name__ == "__main__":
    test_additive_migration()
    test_code_runner_and_warnings()
    test_pacing_leeches_and_endpoints()
    print("\nALL PHASE 5A SMOKE TESTS PASSED.")
