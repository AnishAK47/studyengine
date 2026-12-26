from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import db
import main
from engines.elo_engine import (
    check_and_unlock_badges,
    compute_elo_delta,
    recompute_node_unlocks,
    update_subject_elo,
)
from engines.fsrs_engine import (
    create_initial_card_state,
    ensure_fsrs_row,
    get_due_questions,
    review_card,
)


def test_fsrs_engine() -> None:
    print("[1/3] Testing fsrs_engine...")
    card_json, initial_due = create_initial_card_state()
    card_dict = json.loads(card_json)
    assert "due" in card_dict and initial_due == card_dict["due"]

    # Review with Good (3)
    good_json, good_due = review_card(card_json, 3)
    good_dict = json.loads(good_json)
    assert good_due != initial_due, "due_at should advance after Good review"
    assert good_dict["stability"] is not None

    # Review with Easy (4) -> should schedule further out than Good
    easy_json, easy_due = review_card(card_json, 4)
    assert easy_due > good_due, f"Easy due ({easy_due}) should be > Good due ({good_due})"

    # Invalid rating raises ValueError
    try:
        review_card(card_json, 5)
        raise AssertionError("Expected ValueError for rating=5")
    except ValueError:
        pass

    print(f"  PASS: initial={initial_due[:19]} -> Good={good_due[:19]} -> Easy={easy_due[:19]}")


def test_elo_engine() -> None:
    print("[2/3] Testing elo_engine...")
    assert compute_elo_delta(1200, 1200, True) == 16
    assert compute_elo_delta(1200, 1200, False) == -16
    assert compute_elo_delta(1200, 1600, True) > 16
    assert compute_elo_delta(1600, 1200, True) < 16

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_db = Path(tmpdir) / "elo_test.db"
        db.init_db(db_path=tmp_db)
        conn = db.get_conn(tmp_db)
        try:
            with conn:
                subj_id = conn.execute(
                    "INSERT INTO subjects (name, mode) VALUES (?, ?)",
                    ("Algorithms", "STEM"),
                ).lastrowid
                elo_res = update_subject_elo(conn, subj_id, 1200, True)
                assert elo_res == {
                    "old_elo": 1200,
                    "new_elo": 1216,
                    "delta": 16,
                    "peak_elo": 1216,
                }

                # Clamping check
                conn.execute("UPDATE subjects SET elo_rating = 2995 WHERE id = ?", (subj_id,))
                clamped = update_subject_elo(conn, subj_id, 3000, True)
                assert clamped["new_elo"] <= 3000

                # DAG unlock test
                n1 = conn.execute(
                    "INSERT INTO skill_nodes (subject_id, slug, title, node_type, best_accuracy) VALUES (?, ?, ?, ?, ?)",
                    (subj_id, "mod-1", "Basics", "MODULE", 0.50),
                ).lastrowid
                boss = conn.execute(
                    "INSERT INTO skill_nodes (subject_id, slug, title, node_type, first_try_clear) VALUES (?, ?, ?, ?, ?)",
                    (subj_id, "boss-1", "Final Boss", "BOSS", 1),
                ).lastrowid
                conn.execute(
                    "INSERT INTO node_edges (prerequisite_id, target_id) VALUES (?, ?)",
                    (n1, boss),
                )
                recompute_node_unlocks(conn, subj_id)
                assert conn.execute("SELECT is_unlocked FROM skill_nodes WHERE id = ?", (n1,)).fetchone()[0] == 1
                assert conn.execute("SELECT is_unlocked FROM skill_nodes WHERE id = ?", (boss,)).fetchone()[0] == 0

                conn.execute("UPDATE skill_nodes SET best_accuracy = 0.85 WHERE id = ?", (n1,))
                recompute_node_unlocks(conn, subj_id)
                assert conn.execute("SELECT is_unlocked FROM skill_nodes WHERE id = ?", (boss,)).fetchone()[0] == 1

                # Seed textbook + chunk + CODE_C question for badge tests
                tb_id = conn.execute(
                    "INSERT INTO textbooks (subject_id, title, file_path) VALUES (?, ?, ?)",
                    (subj_id, "Test Book", r"D:\textbooks\test.pdf"),
                ).lastrowid
                chunk_id = conn.execute(
                    "INSERT INTO source_chunks (textbook_id, chapter_title, section_heading, page_start, page_end, markdown_text) VALUES (?, ?, ?, ?, ?, ?)",
                    (tb_id, "Ch 1", "1.1 Intro", 1, 2, "Some textbook content."),
                ).lastrowid
                q_code = conn.execute(
                    """
                    INSERT INTO questions (subject_id, node_id, source_chunk_id, q_type, elo_difficulty, prompt_md, answer_key, explanation_md)
                    VALUES (?, ?, ?, 'CODE_C', 1200, 'Add two numbers', 'a+b', 'Just add')
                    """,
                    (subj_id, boss, chunk_id),
                ).lastrowid
                ensure_fsrs_row(conn, q_code)

                # FIRST_BLOOD badge
                unlocked_fb = check_and_unlock_badges(conn, q_code, boss, True, False)
                assert "FIRST_BLOOD" in unlocked_fb, f"Expected FIRST_BLOOD: {unlocked_fb}"

                # ZERO_BUG_10 badge after 10 consecutive correct CODE_C attempts
                for _ in range(9):
                    conn.execute(
                        "INSERT INTO attempts (question_id, is_correct, used_hint, time_taken_sec, rating_given, elo_delta) VALUES (?, 1, 0, 10, 3, 10)",
                        (q_code,),
                    )
                assert "ZERO_BUG_10" not in check_and_unlock_badges(conn, q_code, boss, True, False)
                conn.execute(
                    "INSERT INTO attempts (question_id, is_correct, used_hint, time_taken_sec, rating_given, elo_delta) VALUES (?, 1, 0, 10, 3, 10)",
                    (q_code,),
                )
                unlocked_zb = check_and_unlock_badges(conn, q_code, boss, True, False)
                assert "ZERO_BUG_10" in unlocked_zb, f"Expected ZERO_BUG_10: {unlocked_zb}"
        finally:
            conn.close()

    print("  PASS: Elo math/clamping, DAG unlocks (>=0.80), FIRST_BLOOD & ZERO_BUG_10 badges")


def test_api_endpoints() -> None:
    print("[3/3] Testing FastAPI endpoints...")
    orig_db_path = main.DB_PATH
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_db = Path(tmpdir) / "api_test.db"
        db.init_db(db_path=tmp_db)
        main.DB_PATH = tmp_db
        try:
            client = TestClient(main.app)

            # Health
            r = client.get("/api/health")
            assert r.status_code == 200 and r.json()["status"] == "ok"

            # Create subject
            r = client.post("/api/subjects", json={"name": "DSA (C)", "mode": "STEM"})
            assert r.status_code == 201, r.text
            subj_id = r.json()["id"]

            r = client.get("/api/subjects")
            assert r.status_code == 200 and len(r.json()) == 1

            # Create skill nodes + edge
            n1 = client.post(
                "/api/skill-nodes",
                json={"subject_id": subj_id, "slug": "mod-pointers", "title": "Pointers", "node_type": "MODULE", "pos_x": 0, "pos_y": 0},
            ).json()["id"]
            n2 = client.post(
                "/api/skill-nodes",
                json={"subject_id": subj_id, "slug": "boss-pointers", "title": "Pointer Boss", "node_type": "BOSS", "pos_x": 200, "pos_y": 0},
            ).json()["id"]
            r_edge = client.post("/api/node-edges", json={"prerequisite_id": n1, "target_id": n2})
            assert r_edge.status_code == 201

            tree = client.get(f"/api/skill-tree/{subj_id}").json()
            assert len(tree["nodes"]) == 2 and len(tree["edges"]) == 1
            assert tree["nodes"][0]["data"]["is_unlocked"] is True
            assert tree["nodes"][1]["data"]["is_unlocked"] is False

            # Seed textbook & chunk directly
            conn = db.get_conn(tmp_db)
            try:
                with conn:
                    tb_id = conn.execute(
                        "INSERT INTO textbooks (subject_id, title, file_path) VALUES (?, ?, ?)",
                        (subj_id, "K&R C", r"D:\textbooks\knr.pdf"),
                    ).lastrowid
                    chunk_id = conn.execute(
                        """
                        INSERT INTO source_chunks (textbook_id, chapter_title, section_heading, page_start, page_end, markdown_text)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (tb_id, "Chapter 5", "5.1 Pointers and Addresses", 93, 96, "A pointer is a variable that contains the address of a variable."),
                    ).lastrowid
            finally:
                conn.close()

            # Bridge prompt
            r_prompt = client.get(f"/api/bridge/prompt/{chunk_id}")
            assert r_prompt.status_code == 200, r_prompt.text
            pdata = r_prompt.json()
            assert pdata["mode"] == "STEM"
            assert "5.1 Pointers and Addresses" in pdata["prompt_text"]
            assert "A pointer is a variable" in pdata["prompt_text"]

            # Bridge ingest using fenced raw JSON string
            raw_batch = {
                "section_heading": "5.1 Pointers and Addresses",
                "mode": "STEM",
                "questions": [
                    {
                        "q_type": "MATH_SYMBOLIC",
                        "elo_difficulty": 1200,
                        "prompt_md": "Expand $(x + 1)^2$.",
                        "options": None,
                        "answer_key": "x**2 + 2*x + 1",
                        "test_cases": None,
                        "explanation_md": "Binomial expansion.",
                        "hint_md": "Use $(a+b)^2 = a^2 + 2ab + b^2$.",
                        "chain_id": None,
                        "chain_step": 1,
                        "requires_flag": None,
                        "outputs_flag": None,
                    },
                    {
                        "q_type": "CODE_C",
                        "elo_difficulty": 1250,
                        "prompt_md": "Read two integers and print their sum.",
                        "options": None,
                        "answer_key": "a + b",
                        "test_cases": [
                            {"input": "3 4\n", "expected_output": "7", "hidden": False},
                            {"input": "-5 2\n", "expected_output": "-3", "hidden": True},
                        ],
                        "explanation_md": "Use scanf and printf.",
                        "hint_md": None,
                        "chain_id": None,
                        "chain_step": 1,
                        "requires_flag": None,
                        "outputs_flag": None,
                    },
                    {
                        "q_type": "CTF_CHAIN_STEP",
                        "elo_difficulty": 1300,
                        "prompt_md": "Enter the derived flag.",
                        "options": None,
                        "answer_key": "CTF{ptr_master}",
                        "test_cases": None,
                        "explanation_md": "Exact flag check.",
                        "hint_md": None,
                        "chain_id": "ptr-chain-1",
                        "chain_step": 1,
                        "requires_flag": None,
                        "outputs_flag": "FLAG{next_step_key}",
                    },
                ],
            }
            fenced = f"```json\n{json.dumps(raw_batch)}\n```"
            r_ingest = client.post(
                "/api/bridge/ingest",
                json={
                    "subject_id": subj_id,
                    "node_id": n1,
                    "source_chunk_id": chunk_id,
                    "batch": fenced,
                },
            )
            assert r_ingest.status_code == 201, r_ingest.text
            q_ids = r_ingest.json()["question_ids"]
            assert len(q_ids) == 3

            # Review due
            r_due = client.get(f"/api/review/due?subject_id={subj_id}")
            assert r_due.status_code == 200 and len(r_due.json()) == 3

            # Submit math wrong first (record error_type)
            r_math_wrong = client.post(
                "/api/submit",
                json={
                    "question_id": q_ids[0],
                    "answer": "x**2 + 1",
                    "time_taken_sec": 12,
                    "error_type": "CALCULATION_ERROR",
                },
            )
            assert r_math_wrong.status_code == 200
            assert r_math_wrong.json()["is_correct"] is False

            # Submit math correct
            r_math_ok = client.post(
                "/api/submit",
                json={"question_id": q_ids[0], "answer": "(x+1)^2", "time_taken_sec": 8},
            )
            assert r_math_ok.status_code == 200
            assert r_math_ok.json()["is_correct"] is True

            # Submit C code correct
            c_src = (
                "#include <stdio.h>\n"
                "int main(void) { long long a, b; if (scanf(\"%lld %lld\", &a, &b)==2) printf(\"%lld\\n\", a+b); return 0; }\n"
            )
            r_code_ok = client.post(
                "/api/submit",
                json={"question_id": q_ids[1], "answer": c_src, "time_taken_sec": 45},
            )
            assert r_code_ok.status_code == 200
            assert r_code_ok.json()["is_correct"] is True
            assert r_code_ok.json()["grading_details"]["passed"] == 2

            # Submit CTF chain step correct -> returns outputs_flag
            r_ctf_ok = client.post(
                "/api/submit",
                json={"question_id": q_ids[2], "answer": "CTF{ptr_master}", "time_taken_sec": 15},
            )
            assert r_ctf_ok.status_code == 200
            assert r_ctf_ok.json()["is_correct"] is True
            assert r_ctf_ok.json()["outputs_flag"] == "FLAG{next_step_key}"

            # Prerequisite node now at 100% -> Boss node should be unlocked!
            tree_after = client.get(f"/api/skill-tree/{subj_id}").json()
            assert tree_after["nodes"][0]["data"]["best_accuracy"] == 1.0
            assert tree_after["nodes"][1]["data"]["is_unlocked"] is True

            # Show Source endpoint
            r_src = client.get(f"/api/questions/{q_ids[0]}/source")
            assert r_src.status_code == 200
            assert r_src.json()["section_heading"] == "5.1 Pointers and Addresses"
            assert r_src.json()["page_start"] == 93

            # Error analytics
            r_err = client.get(f"/api/analytics/errors?subject_id={subj_id}")
            assert r_err.status_code == 200
            assert r_err.json()["total_missed"] == 1
            assert r_err.json()["breakdown"]["CALCULATION_ERROR"] == 1

            # Badges list
            r_badges = client.get("/api/badges")
            assert r_badges.status_code == 200
            badge_codes = {b["code"] for b in r_badges.json()}
            assert {"FIRST_BLOOD", "ZERO_BUG_10"}.issubset(badge_codes)

            print("  PASS: full API flow (subjects -> skill-tree -> bridge -> due -> submit math/C/CTF -> source -> analytics -> badges)")
        finally:
            main.DB_PATH = orig_db_path


if __name__ == "__main__":
    test_fsrs_engine()
    test_elo_engine()
    test_api_endpoints()
    print("\nALL PHASE 3 SMOKE TESTS PASSED.")
