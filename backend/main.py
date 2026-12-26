from __future__ import annotations

from contextlib import asynccontextmanager
import csv
from datetime import date, datetime, timedelta, timezone
import io
import json
import re
import sqlite3
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError

try:
    from db import DB_PATH as DEFAULT_DB_PATH
    from db import get_conn, migrate_db
    from engines.elo_engine import (
        check_and_unlock_badges,
        ensure_default_badges,
        recompute_node_unlocks,
        update_subject_elo,
    )
    from engines.fsrs_engine import ensure_fsrs_row, get_due_questions, record_fsrs_review
    from graders.code_grader import grade_c_cpp, run_custom_c_cpp
    from graders.math_grader import grade_math_symbolic
    from models import IngestionBatch
    from parsers.pdf_chunker import parse_pdf_to_chunks, save_chunks_to_db
except ImportError:
    from backend.db import DB_PATH as DEFAULT_DB_PATH
    from backend.db import get_conn, migrate_db
    from backend.engines.elo_engine import (
        check_and_unlock_badges,
        ensure_default_badges,
        recompute_node_unlocks,
        update_subject_elo,
    )
    from backend.engines.fsrs_engine import ensure_fsrs_row, get_due_questions, record_fsrs_review
    from backend.graders.code_grader import grade_c_cpp, run_custom_c_cpp
    from backend.graders.math_grader import grade_math_symbolic
    from backend.models import IngestionBatch
    from backend.parsers.pdf_chunker import parse_pdf_to_chunks, save_chunks_to_db

BACKEND_DIR = Path(__file__).resolve().parent
PROMPTS_DIR = BACKEND_DIR / "prompts"
DB_PATH: Path = DEFAULT_DB_PATH

CODE_FENCE_RE = re.compile(r"^\s*```(?:json)?\s*\n?(.*?)\n?\s*```\s*$", re.DOTALL | re.IGNORECASE)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if DB_PATH.exists():
        migrate_db(DB_PATH)
    yield


app = FastAPI(title="Study & CTF Exam Engine", version="0.5.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _open_conn() -> sqlite3.Connection:
    return get_conn(DB_PATH)


def _strip_markdown_fences(raw_text: str) -> str:
    match = CODE_FENCE_RE.match(raw_text.strip())
    if match:
        return match.group(1).strip()
    return raw_text.strip()


def _grade_short_theory(user_answer: str, answer_key: str) -> tuple[bool, dict[str, Any]]:
    norm_user = " ".join(user_answer.lower().split())
    norm_key = " ".join(answer_key.lower().split())
    if not norm_user:
        return False, {"rubric": answer_key, "matched_terms": [], "missing_terms": []}

    if norm_user == norm_key:
        return True, {"rubric": answer_key, "match_type": "exact"}

    # Split rubric on commas/semicolons/newlines for lightweight keyword check
    terms = [t.strip() for t in re.split(r"[,;\n]+", norm_key) if len(t.strip()) >= 3]
    if not terms:
        return norm_key in norm_user, {"rubric": answer_key}

    matched = [t for t in terms if t in norm_user]
    missing = [t for t in terms if t not in norm_user]
    is_correct = len(matched) == len(terms)
    return is_correct, {
        "rubric": answer_key,
        "matched_terms": matched,
        "missing_terms": missing,
    }


def _compute_node_accuracy(conn: sqlite3.Connection, node_id: int) -> tuple[float, int]:
    """Return (accuracy_from_latest_attempts, total_prior_attempts_on_node)."""
    q_rows = conn.execute(
        "SELECT id FROM questions WHERE node_id = ?",
        (node_id,),
    ).fetchall()
    total_q = len(q_rows)
    if total_q == 0:
        return 0.0, 0

    correct_latest = 0
    for q_row in q_rows:
        latest = conn.execute(
            """
            SELECT is_correct
            FROM attempts
            WHERE question_id = ?
            ORDER BY id DESC
            LIMIT 1
            """,
            (q_row["id"],),
        ).fetchone()
        if latest is not None and bool(latest["is_correct"]):
            correct_latest += 1

    total_attempts = conn.execute(
        """
        SELECT COUNT(*)
        FROM attempts a
        JOIN questions q ON q.id = a.question_id
        WHERE q.node_id = ?
        """,
        (node_id,),
    ).fetchone()[0]
    return correct_latest / total_q, int(total_attempts)


# --- Pydantic request schemas ---


class SubjectCreate(BaseModel):
    name: str = Field(min_length=1)
    mode: Literal["STEM", "THEORY"]


class SubjectPacingUpdate(BaseModel):
    exam_date: str | None = None
    daily_new_cap: int | None = Field(default=None, ge=1, le=500)


class CodeRunRequest(BaseModel):
    source_code: str
    language: Literal["C", "CPP"]
    stdin_data: str = ""


class TextbookParseRequest(BaseModel):
    subject_id: int
    title: str = Field(min_length=1)
    file_path: str = Field(min_length=1)
    page_ranges: list[tuple[int, int]] | None = None


class SkillNodeCreate(BaseModel):
    subject_id: int
    slug: str = Field(min_length=1)
    title: str = Field(min_length=1)
    node_type: Literal["MODULE", "BOSS"] = "MODULE"
    pos_x: float = 0.0
    pos_y: float = 0.0


class NodeEdgeCreate(BaseModel):
    prerequisite_id: int
    target_id: int


class BridgeIngestRequest(BaseModel):
    subject_id: int
    node_id: int
    source_chunk_id: int
    batch: IngestionBatch | str


class SubmitAnswerRequest(BaseModel):
    question_id: int
    answer: str = ""
    time_taken_sec: int = Field(default=0, ge=0)
    used_hint: bool = False
    error_type: Literal[
        "CONCEPTUAL_GAP", "CALCULATION_ERROR", "EDGE_CASE_MISSED", "TIME_PRESSURE"
    ] | None = None
    rating_given: int | None = Field(default=None, ge=1, le=4)
    reflection_note: str | None = None
    is_correct: bool | None = None


# --- Endpoints ---


@app.get("/api/health")
def health_check() -> dict[str, str]:
    return {"status": "ok", "db_path": str(DB_PATH)}


@app.post("/api/subjects", status_code=201)
def create_subject(payload: SubjectCreate) -> dict[str, Any]:
    conn = _open_conn()
    try:
        with conn:
            cur = conn.execute(
                "INSERT INTO subjects (name, mode) VALUES (?, ?)",
                (payload.name.strip(), payload.mode),
            )
            subject_id = cur.lastrowid
        row = conn.execute(
            "SELECT * FROM subjects WHERE id = ?",
            (subject_id,),
        ).fetchone()
        return dict(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"Subject already exists: {exc}") from exc
    finally:
        conn.close()


@app.get("/api/subjects")
def list_subjects() -> list[dict[str, Any]]:
    conn = _open_conn()
    try:
        rows = conn.execute("SELECT * FROM subjects ORDER BY id ASC").fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@app.patch("/api/subjects/{subject_id}/pacing")
def update_subject_pacing(subject_id: int, payload: SubjectPacingUpdate) -> dict[str, Any]:
    fields = payload.model_fields_set
    if not fields:
        raise HTTPException(status_code=400, detail="Provide exam_date and/or daily_new_cap.")

    updates: list[str] = []
    params: list[Any] = []

    if "exam_date" in fields:
        if payload.exam_date is None or payload.exam_date == "":
            updates.append("exam_date = NULL")
        else:
            date_str = payload.exam_date.strip()[:10]
            try:
                date.fromisoformat(date_str)
            except ValueError as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid ISO exam_date: {payload.exam_date!r}. Expected YYYY-MM-DD.",
                ) from exc
            updates.append("exam_date = ?")
            params.append(date_str)

    if "daily_new_cap" in fields and payload.daily_new_cap is not None:
        updates.append("daily_new_cap = ?")
        params.append(payload.daily_new_cap)

    if not updates:
        raise HTTPException(status_code=400, detail="No valid pacing fields to update.")

    conn = _open_conn()
    try:
        with conn:
            cur = conn.execute(
                f"UPDATE subjects SET {', '.join(updates)} WHERE id = ?",
                (*params, subject_id),
            )
            if cur.rowcount == 0:
                raise HTTPException(status_code=404, detail="Subject not found.")
        row = conn.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,)).fetchone()
        return dict(row)
    finally:
        conn.close()


@app.post("/api/textbooks/parse", status_code=201)
def parse_textbook(payload: TextbookParseRequest) -> dict[str, Any]:
    conn = _open_conn()
    try:
        subj = conn.execute(
            "SELECT id FROM subjects WHERE id = ?",
            (payload.subject_id,),
        ).fetchone()
        if subj is None:
            raise HTTPException(status_code=404, detail="Subject not found.")
    finally:
        conn.close()

    try:
        chunks = parse_pdf_to_chunks(payload.file_path, page_ranges=payload.page_ranges)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    conn = _open_conn()
    try:
        with conn:
            cur = conn.execute(
                "INSERT INTO textbooks (subject_id, title, file_path) VALUES (?, ?, ?)",
                (payload.subject_id, payload.title.strip(), payload.file_path),
            )
            textbook_id = int(cur.lastrowid)
    finally:
        conn.close()

    chunk_ids = save_chunks_to_db(textbook_id, chunks, db_path=DB_PATH)
    return {
        "textbook_id": textbook_id,
        "chunks_saved": len(chunk_ids),
        "chunk_ids": chunk_ids,
    }


@app.post("/api/skill-nodes", status_code=201)
def create_skill_node(payload: SkillNodeCreate) -> dict[str, Any]:
    conn = _open_conn()
    try:
        with conn:
            subj = conn.execute(
                "SELECT id FROM subjects WHERE id = ?",
                (payload.subject_id,),
            ).fetchone()
            if subj is None:
                raise HTTPException(status_code=404, detail="Subject not found.")
            cur = conn.execute(
                """
                INSERT INTO skill_nodes (subject_id, slug, title, node_type, pos_x, pos_y, is_unlocked)
                VALUES (?, ?, ?, ?, ?, ?, 1)
                """,
                (
                    payload.subject_id,
                    payload.slug.strip(),
                    payload.title.strip(),
                    payload.node_type,
                    payload.pos_x,
                    payload.pos_y,
                ),
            )
            node_id = cur.lastrowid
            recompute_node_unlocks(conn, payload.subject_id)
        row = conn.execute(
            "SELECT * FROM skill_nodes WHERE id = ?",
            (node_id,),
        ).fetchone()
        return dict(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"Skill node conflict: {exc}") from exc
    finally:
        conn.close()


@app.post("/api/node-edges", status_code=201)
def create_node_edge(payload: NodeEdgeCreate) -> dict[str, Any]:
    if payload.prerequisite_id == payload.target_id:
        raise HTTPException(status_code=400, detail="A node cannot depend on itself.")

    conn = _open_conn()
    try:
        with conn:
            prereq = conn.execute(
                "SELECT id, subject_id FROM skill_nodes WHERE id = ?",
                (payload.prerequisite_id,),
            ).fetchone()
            target = conn.execute(
                "SELECT id, subject_id FROM skill_nodes WHERE id = ?",
                (payload.target_id,),
            ).fetchone()
            if prereq is None or target is None:
                raise HTTPException(status_code=404, detail="Prerequisite or target node not found.")

            conn.execute(
                "INSERT INTO node_edges (prerequisite_id, target_id) VALUES (?, ?)",
                (payload.prerequisite_id, payload.target_id),
            )
            recompute_node_unlocks(conn, int(target["subject_id"]))
        return {
            "prerequisite_id": payload.prerequisite_id,
            "target_id": payload.target_id,
        }
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"Edge already exists: {exc}") from exc
    finally:
        conn.close()


@app.get("/api/skill-tree/{subject_id}")
def get_skill_tree(subject_id: int) -> dict[str, Any]:
    conn = _open_conn()
    try:
        subj = conn.execute(
            "SELECT id FROM subjects WHERE id = ?",
            (subject_id,),
        ).fetchone()
        if subj is None:
            raise HTTPException(status_code=404, detail="Subject not found.")

        with conn:
            recompute_node_unlocks(conn, subject_id)

        node_rows = conn.execute(
            "SELECT * FROM skill_nodes WHERE subject_id = ? ORDER BY id ASC",
            (subject_id,),
        ).fetchall()
        edge_rows = conn.execute(
            """
            SELECT e.prerequisite_id, e.target_id
            FROM node_edges e
            JOIN skill_nodes t ON t.id = e.target_id
            WHERE t.subject_id = ?
            ORDER BY e.prerequisite_id ASC, e.target_id ASC
            """,
            (subject_id,),
        ).fetchall()

        nodes = [
            {
                "id": str(row["id"]),
                "type": "default",
                "position": {"x": row["pos_x"], "y": row["pos_y"]},
                "data": {
                    "label": row["title"],
                    "slug": row["slug"],
                    "node_type": row["node_type"],
                    "is_unlocked": bool(row["is_unlocked"]),
                    "best_accuracy": row["best_accuracy"],
                    "first_try_clear": bool(row["first_try_clear"]),
                },
            }
            for row in node_rows
        ]
        edges = [
            {
                "id": f"{row['prerequisite_id']}-{row['target_id']}",
                "source": str(row["prerequisite_id"]),
                "target": str(row["target_id"]),
            }
            for row in edge_rows
        ]
        return {"nodes": nodes, "edges": edges}
    finally:
        conn.close()


@app.get("/api/bridge/prompt/{chunk_id}")
def get_bridge_prompt(chunk_id: int) -> dict[str, Any]:
    conn = _open_conn()
    try:
        row = conn.execute(
            """
            SELECT
                c.id AS chunk_id,
                c.section_heading,
                c.markdown_text,
                s.mode
            FROM source_chunks c
            JOIN textbooks t ON t.id = c.textbook_id
            JOIN subjects s ON s.id = t.subject_id
            WHERE c.id = ?
            """,
            (chunk_id,),
        ).fetchone()
    finally:
        conn.close()

    if row is None:
        raise HTTPException(status_code=404, detail=f"Source chunk {chunk_id} not found.")

    mode = row["mode"]
    prompt_filename = "stem_prompt.txt" if mode == "STEM" else "theory_prompt.txt"
    prompt_path = PROMPTS_DIR / prompt_filename
    if not prompt_path.is_file():
        raise HTTPException(status_code=500, detail=f"Prompt template missing: {prompt_filename}")

    template = prompt_path.read_text(encoding="utf-8")
    prompt_text = (
        template
        .replace("{section_heading}", row["section_heading"])
        .replace("{markdown_text}", row["markdown_text"])
    )
    return {
        "chunk_id": row["chunk_id"],
        "mode": mode,
        "section_heading": row["section_heading"],
        "prompt_text": prompt_text,
    }


@app.post("/api/bridge/ingest", status_code=201)
def ingest_bridge_batch(payload: BridgeIngestRequest) -> dict[str, Any]:
    if isinstance(payload.batch, str):
        cleaned = _strip_markdown_fences(payload.batch)
        try:
            parsed_json = json.loads(cleaned)
            batch = IngestionBatch.model_validate(parsed_json)
        except (json.JSONDecodeError, ValidationError) as exc:
            raise HTTPException(
                status_code=422,
                detail=f"Invalid raw batch JSON: {exc}",
            ) from exc
    else:
        batch = payload.batch

    conn = _open_conn()
    inserted_ids: list[int] = []
    try:
        with conn:
            subj = conn.execute(
                "SELECT id FROM subjects WHERE id = ?",
                (payload.subject_id,),
            ).fetchone()
            node = conn.execute(
                "SELECT id FROM skill_nodes WHERE id = ?",
                (payload.node_id,),
            ).fetchone()
            chunk = conn.execute(
                "SELECT id FROM source_chunks WHERE id = ?",
                (payload.source_chunk_id,),
            ).fetchone()
            if subj is None or node is None or chunk is None:
                raise HTTPException(
                    status_code=404,
                    detail="Subject, skill node, or source chunk not found.",
                )

            for q in batch.questions:
                options_json = json.dumps(q.options) if q.options is not None else None
                test_cases_json = (
                    json.dumps([tc.model_dump() for tc in q.test_cases])
                    if q.test_cases is not None
                    else None
                )
                cur = conn.execute(
                    """
                    INSERT INTO questions (
                        subject_id,
                        node_id,
                        source_chunk_id,
                        q_type,
                        elo_difficulty,
                        prompt_md,
                        options_json,
                        answer_key,
                        test_cases_json,
                        explanation_md,
                        hint_md,
                        chain_id,
                        chain_step,
                        requires_flag,
                        outputs_flag
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        payload.subject_id,
                        payload.node_id,
                        payload.source_chunk_id,
                        q.q_type,
                        q.elo_difficulty,
                        q.prompt_md,
                        options_json,
                        q.answer_key,
                        test_cases_json,
                        q.explanation_md,
                        q.hint_md,
                        q.chain_id,
                        q.chain_step,
                        q.requires_flag,
                        q.outputs_flag,
                    ),
                )
                q_id = int(cur.lastrowid)
                ensure_fsrs_row(conn, q_id)
                inserted_ids.append(q_id)
    finally:
        conn.close()

    return {
        "inserted_count": len(inserted_ids),
        "question_ids": inserted_ids,
    }


@app.get("/api/review/due")
def list_due_reviews(
    subject_id: int | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=200),
) -> list[dict[str, Any]]:
    return get_due_questions(subject_id=subject_id, limit=limit, db_path=DB_PATH)


@app.post("/api/submit")
def submit_answer(payload: SubmitAnswerRequest) -> dict[str, Any]:
    conn = _open_conn()
    try:
        q_row = conn.execute(
            "SELECT * FROM questions WHERE id = ?",
            (payload.question_id,),
        ).fetchone()
    finally:
        conn.close()

    if q_row is None:
        raise HTTPException(status_code=404, detail="Question not found.")

    q_type = q_row["q_type"]
    answer_key = q_row["answer_key"]
    grading_details: dict[str, Any] = {}
    is_correct = False

    if q_type == "MCQ":
        user_clean = payload.answer.strip()
        key_clean = answer_key.strip()
        is_correct = user_clean.lower() == key_clean.lower()
        if not is_correct and q_row["options_json"]:
            options = json.loads(q_row["options_json"])
            if key_clean.isdigit():
                idx = int(key_clean)
                if 0 <= idx < len(options) and user_clean.lower() == str(options[idx]).strip().lower():
                    is_correct = True
            elif user_clean.isdigit():
                idx = int(user_clean)
                if 0 <= idx < len(options) and str(options[idx]).strip().lower() == key_clean.lower():
                    is_correct = True
        grading_details = {"type": "MCQ"}

    elif q_type == "MATH_SYMBOLIC":
        result = grade_math_symbolic(payload.answer, answer_key)
        is_correct = bool(result["is_correct"])
        grading_details = result

    elif q_type in ("CODE_C", "CODE_CPP"):
        language = "C" if q_type == "CODE_C" else "CPP"
        test_cases = json.loads(q_row["test_cases_json"]) if q_row["test_cases_json"] else []
        result = grade_c_cpp(payload.answer, language, test_cases)
        is_correct = bool(
            result["compiled"]
            and result["total"] > 0
            and result["passed"] == result["total"]
        )
        grading_details = result

    elif q_type == "SHORT_THEORY":
        is_correct, grading_details = _grade_short_theory(payload.answer, answer_key)

    elif q_type == "CTF_CHAIN_STEP":
        is_correct = payload.answer.strip() == answer_key.strip()
        grading_details = {"type": "CTF_CHAIN_STEP"}

    elif q_type == "PROOF_CHECK":
        if payload.is_correct is not None:
            is_correct = bool(payload.is_correct)
        elif payload.rating_given is not None:
            is_correct = payload.rating_given >= 2
        else:
            is_correct = False
        grading_details = {
            "type": "PROOF_CHECK",
            "rubric": answer_key,
            "self_graded": True,
        }

    rating_used = (
        payload.rating_given
        if payload.rating_given is not None
        else (3 if is_correct else 1)
    )
    reflection_note = payload.reflection_note.strip() if payload.reflection_note and payload.reflection_note.strip() else None

    conn = _open_conn()
    try:
        with conn:
            subject_id = int(q_row["subject_id"])
            node_id = int(q_row["node_id"])
            question_elo = int(q_row["elo_difficulty"])

            # Check prior attempts on this node before inserting the new attempt
            prior_node_attempts = int(
                conn.execute(
                    """
                    SELECT COUNT(*)
                    FROM attempts a
                    JOIN questions q ON q.id = a.question_id
                    WHERE q.node_id = ?
                    """,
                    (node_id,),
                ).fetchone()[0]
            )

            # Update subject Elo
            elo_info = update_subject_elo(conn, subject_id, question_elo, is_correct)

            # Insert attempt record
            conn.execute(
                """
                INSERT INTO attempts (
                    question_id,
                    is_correct,
                    error_type,
                    used_hint,
                    time_taken_sec,
                    rating_given,
                    elo_delta,
                    reflection_note
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.question_id,
                    1 if is_correct else 0,
                    payload.error_type if not is_correct else None,
                    1 if payload.used_hint else 0,
                    payload.time_taken_sec,
                    rating_used,
                    elo_info["delta"],
                    reflection_note,
                ),
            )

            # Update FSRS state (including leech detection)
            fsrs_res = record_fsrs_review(conn, payload.question_id, rating_used)
            next_due_at = fsrs_res["due_at"]
            is_leech = fsrs_res["is_leech"]

            # Update node accuracy and first_try_clear
            current_acc, _ = _compute_node_accuracy(conn, node_id)
            node_row = conn.execute(
                "SELECT best_accuracy, first_try_clear FROM skill_nodes WHERE id = ?",
                (node_id,),
            ).fetchone()
            new_best_acc = max(float(node_row["best_accuracy"]), current_acc)
            first_try_clear = int(bool(node_row["first_try_clear"]))
            if prior_node_attempts == 0 and is_correct and current_acc >= 0.80:
                first_try_clear = 1
            conn.execute(
                """
                UPDATE skill_nodes
                SET best_accuracy = ?, first_try_clear = ?
                WHERE id = ?
                """,
                (new_best_acc, first_try_clear, node_id),
            )

            # Check badges & recompute DAG unlocks
            unlocked_badges = check_and_unlock_badges(
                conn,
                payload.question_id,
                node_id,
                is_correct,
                payload.used_hint,
            )
            recompute_node_unlocks(conn, subject_id)
    finally:
        conn.close()

    return {
        "question_id": payload.question_id,
        "q_type": q_type,
        "is_correct": is_correct,
        "grading_details": grading_details,
        "explanation_md": q_row["explanation_md"],
        "outputs_flag": q_row["outputs_flag"] if is_correct else None,
        "elo": elo_info,
        "unlocked_badges": unlocked_badges,
        "next_due_at": next_due_at,
        "rating_used": rating_used,
        "is_leech": is_leech,
    }


@app.get("/api/questions/{question_id}/source")
def get_question_source(question_id: int) -> dict[str, Any]:
    conn = _open_conn()
    try:
        row = conn.execute(
            """
            SELECT
                q.id AS question_id,
                c.id AS source_chunk_id,
                t.id AS textbook_id,
                t.title AS textbook_title,
                c.chapter_title,
                c.section_heading,
                c.page_start,
                c.page_end,
                c.markdown_text
            FROM questions q
            JOIN source_chunks c ON c.id = q.source_chunk_id
            JOIN textbooks t ON t.id = c.textbook_id
            WHERE q.id = ?
            """,
            (question_id,),
        ).fetchone()
    finally:
        conn.close()

    if row is None:
        raise HTTPException(status_code=404, detail="Question or source chunk not found.")
    return dict(row)


@app.get("/api/questions/{question_id}/rubric")
def get_question_rubric(question_id: int) -> dict[str, Any]:
    conn = _open_conn()
    try:
        row = conn.execute(
            "SELECT id, q_type, answer_key, explanation_md FROM questions WHERE id = ?",
            (question_id,),
        ).fetchone()
    finally:
        conn.close()

    if row is None:
        raise HTTPException(status_code=404, detail="Question not found.")
    if row["q_type"] not in ("PROOF_CHECK", "SHORT_THEORY"):
        raise HTTPException(
            status_code=403,
            detail="Rubric endpoint is only available for PROOF_CHECK and SHORT_THEORY questions.",
        )
    return {
        "question_id": int(row["id"]),
        "q_type": row["q_type"],
        "rubric": row["answer_key"],
        "explanation_md": row["explanation_md"],
    }


@app.get("/api/analytics/errors")
def get_error_analytics(subject_id: int | None = Query(default=None)) -> dict[str, Any]:
    conn = _open_conn()
    try:
        query = """
            SELECT
                COALESCE(a.error_type, 'UNSPECIFIED') AS error_type,
                COUNT(*) AS count
            FROM attempts a
            JOIN questions q ON q.id = a.question_id
            WHERE a.is_correct = 0
        """
        params: list[Any] = []
        if subject_id is not None:
            query += " AND q.subject_id = ?"
            params.append(subject_id)
        query += " GROUP BY COALESCE(a.error_type, 'UNSPECIFIED') ORDER BY count DESC"
        rows = conn.execute(query, params).fetchall()
    finally:
        conn.close()

    breakdown = {row["error_type"]: int(row["count"]) for row in rows}
    total_missed = sum(breakdown.values())
    return {
        "subject_id": subject_id,
        "total_missed": total_missed,
        "breakdown": breakdown,
    }


@app.get("/api/badges")
def list_badges() -> list[dict[str, Any]]:
    conn = _open_conn()
    try:
        with conn:
            ensure_default_badges(conn)
        rows = conn.execute("SELECT * FROM badges ORDER BY code ASC").fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@app.get("/api/leeches")
def list_leeches(subject_id: int | None = Query(default=None)) -> list[dict[str, Any]]:
    conn = _open_conn()
    try:
        query = """
            SELECT
                q.id,
                q.subject_id,
                s.name AS subject_name,
                q.node_id,
                n.title AS node_title,
                q.source_chunk_id,
                q.q_type,
                q.elo_difficulty,
                q.prompt_md,
                f.lapses,
                f.reps,
                f.due_at,
                f.is_leech
            FROM fsrs_states f
            JOIN questions q ON q.id = f.question_id
            JOIN skill_nodes n ON n.id = q.node_id
            JOIN subjects s ON s.id = q.subject_id
            WHERE f.is_leech = 1
        """
        params: list[Any] = []
        if subject_id is not None:
            query += " AND q.subject_id = ?"
            params.append(subject_id)
        query += " ORDER BY f.lapses DESC, q.id ASC"
        rows = conn.execute(query, params).fetchall()
    finally:
        conn.close()

    return [{**dict(r), "is_leech": bool(r["is_leech"])} for r in rows]


@app.get("/api/bridge/rewrite-leech/{question_id}")
def get_rewrite_leech_prompt(question_id: int) -> dict[str, Any]:
    conn = _open_conn()
    try:
        row = conn.execute(
            """
            SELECT
                q.id AS question_id,
                q.q_type,
                q.elo_difficulty,
                q.prompt_md,
                q.answer_key,
                q.explanation_md,
                c.section_heading,
                c.markdown_text,
                s.mode,
                COALESCE(f.lapses, 0) AS lapses
            FROM questions q
            JOIN source_chunks c ON c.id = q.source_chunk_id
            JOIN subjects s ON s.id = q.subject_id
            LEFT JOIN fsrs_states f ON f.question_id = q.id
            WHERE q.id = ?
            """,
            (question_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail=f"Question {question_id} not found.")

        err_rows = conn.execute(
            """
            SELECT COALESCE(error_type, 'UNSPECIFIED') AS err, COUNT(*) AS cnt
            FROM attempts
            WHERE question_id = ? AND is_correct = 0
            GROUP BY COALESCE(error_type, 'UNSPECIFIED')
            ORDER BY cnt DESC
            """,
            (question_id,),
        ).fetchall()

        note_rows = conn.execute(
            """
            SELECT reflection_note
            FROM attempts
            WHERE question_id = ?
              AND reflection_note IS NOT NULL
              AND TRIM(reflection_note) != ''
            ORDER BY id DESC
            LIMIT 10
            """,
            (question_id,),
        ).fetchall()
    finally:
        conn.close()

    error_counts = {str(r["err"]): int(r["cnt"]) for r in err_rows}
    reflection_notes = [str(r["reflection_note"]) for r in note_rows]
    notes_block = "\n".join(f"- {n}" for n in reflection_notes) if reflection_notes else "(none recorded)"
    errors_block = (
        "\n".join(f"- {k}: {v}" for k, v in error_counts.items())
        if error_counts
        else "(none recorded)"
    )

    allowed_types = (
        "MCQ | MATH_SYMBOLIC | CODE_C | CODE_CPP | CTF_CHAIN_STEP | PROOF_CHECK"
        if row["mode"] == "STEM"
        else "MCQ | SHORT_THEORY | PROOF_CHECK"
    )

    prompt_text = f"""You are a strict exam tutor diagnosing a "leech" flashcard that a student has repeatedly failed ({row['lapses']} lapses).

Using ONLY the original textbook excerpt below, rewrite this weak question by either:
- Splitting it into 2 cleaner, smaller atomic sub-questions targeting the exact misconception, OR
- Adding a targeted counterexample / hypothesis-trap question that isolates the stumbling block.

OUTPUT RULES:
1. Return ONLY valid raw JSON matching the exact schema below. No markdown fences, no commentary.
2. Escape ALL LaTeX backslashes properly for JSON (e.g. "\\\\frac{{a}}{{b}}"). Wrap math in $...$ or $$...$$.

ORIGINAL QUESTION (id={row['question_id']}, type={row['q_type']}, elo={row['elo_difficulty']}):
Prompt: {row['prompt_md']}
Answer key: {row['answer_key']}
Explanation: {row['explanation_md']}

RECORDED ERROR COUNTS:
{errors_block}

STUDENT REFLECTION NOTES:
{notes_block}

JSON SCHEMA:
{{
  "section_heading": "{row['section_heading']}",
  "mode": "{row['mode']}",
  "questions": [
    {{
      "q_type": "{allowed_types}",
      "elo_difficulty": {max(800, min(2400, int(row['elo_difficulty']) - 50))},
      "prompt_md": "...",
      "options": null,
      "answer_key": "...",
      "test_cases": null,
      "explanation_md": "...",
      "hint_md": "...",
      "chain_id": null,
      "chain_step": 1,
      "requires_flag": null,
      "outputs_flag": null
    }}
  ]
}}

TEXTBOOK SECTION ({row['section_heading']}):
\"\"\"
{row['markdown_text']}
\"\"\"
"""
    return {
        "question_id": row["question_id"],
        "mode": row["mode"],
        "section_heading": row["section_heading"],
        "lapses": int(row["lapses"]),
        "error_counts": error_counts,
        "reflection_notes": reflection_notes,
        "prompt_text": prompt_text,
    }


@app.post("/api/code/run")
def run_custom_code(payload: CodeRunRequest) -> dict[str, Any]:
    return run_custom_c_cpp(
        source_code=payload.source_code,
        language=payload.language,
        stdin_data=payload.stdin_data,
    )


@app.get("/api/blitz/start")
def start_blitz(
    subject_id: int = Query(...),
    count: int = Query(default=10, ge=1, le=50),
    duration_sec: int = Query(default=900, ge=60, le=7200),
) -> dict[str, Any]:
    conn = _open_conn()
    try:
        subj = conn.execute(
            "SELECT id, elo_rating FROM subjects WHERE id = ?",
            (subject_id,),
        ).fetchone()
        if subj is None:
            raise HTTPException(status_code=404, detail="Subject not found.")
        subject_elo = int(subj["elo_rating"])

        rows = conn.execute(
            """
            SELECT
                q.id,
                q.subject_id,
                q.node_id,
                n.title AS node_title,
                q.source_chunk_id,
                q.q_type,
                q.elo_difficulty,
                q.prompt_md,
                q.options_json,
                q.test_cases_json,
                q.hint_md,
                q.chain_id,
                q.chain_step,
                q.requires_flag
            FROM questions q
            JOIN skill_nodes n ON n.id = q.node_id
            WHERE q.subject_id = ?
            ORDER BY ABS(q.elo_difficulty - ?) ASC, q.id ASC
            LIMIT ?
            """,
            (subject_id, subject_elo, count),
        ).fetchall()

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

    questions: list[dict[str, Any]] = []
    for row in rows:
        options = json.loads(row["options_json"]) if row["options_json"] else None
        sample_tests: list[dict[str, Any]] | None = None
        if row["test_cases_json"]:
            all_tests = json.loads(row["test_cases_json"])
            sample_tests = [tc for tc in all_tests if not tc.get("hidden", True)]
        questions.append(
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
                "last_reflection_note": last_notes.get(int(row["id"])),
            }
        )

    return {
        "subject_id": subject_id,
        "subject_elo": subject_elo,
        "duration_sec": duration_sec,
        "count": len(questions),
        "questions": questions,
    }


@app.get("/api/analytics/forecast")
def get_review_forecast(
    days: int = Query(default=7, ge=1, le=60),
    subject_id: int | None = Query(default=None),
) -> list[dict[str, Any]]:
    today_utc = datetime.now(timezone.utc).date()
    day_keys = [(today_utc + timedelta(days=i)).isoformat() for i in range(days)]
    buckets: dict[str, int] = {k: 0 for k in day_keys}
    today_str = day_keys[0]
    end_str = day_keys[-1]

    conn = _open_conn()
    try:
        query = """
            SELECT f.due_at
            FROM fsrs_states f
            JOIN questions q ON q.id = f.question_id
        """
        params: list[Any] = []
        if subject_id is not None:
            query += " WHERE q.subject_id = ?"
            params.append(subject_id)
        rows = conn.execute(query, params).fetchall()
    finally:
        conn.close()

    for row in rows:
        due_raw = str(row["due_at"])[:10]
        if due_raw <= today_str:
            buckets[today_str] += 1
        elif due_raw <= end_str and due_raw in buckets:
            buckets[due_raw] += 1

    return [{"date": d, "due_count": buckets[d]} for d in day_keys]


@app.get("/api/analytics/heatmap")
def get_activity_heatmap(
    days: int = Query(default=90, ge=1, le=365),
    subject_id: int | None = Query(default=None),
) -> dict[str, Any]:
    today_utc = datetime.now(timezone.utc).date()
    start_date = (today_utc - timedelta(days=days - 1)).isoformat()

    conn = _open_conn()
    try:
        daily_query = """
            SELECT
                DATE(a.created_at) AS day,
                COUNT(*) AS total_attempts,
                SUM(CASE WHEN a.is_correct = 1 THEN 1 ELSE 0 END) AS correct_attempts
            FROM attempts a
            JOIN questions q ON q.id = a.question_id
            WHERE DATE(a.created_at) >= ?
        """
        daily_params: list[Any] = [start_date]
        if subject_id is not None:
            daily_query += " AND q.subject_id = ?"
            daily_params.append(subject_id)
        daily_query += " GROUP BY DATE(a.created_at) ORDER BY day ASC"
        daily_rows = conn.execute(daily_query, daily_params).fetchall()

        lapse_query = """
            SELECT
                n.id AS node_id,
                n.title AS title,
                SUM(f.lapses) AS total_lapses
            FROM fsrs_states f
            JOIN questions q ON q.id = f.question_id
            JOIN skill_nodes n ON n.id = q.node_id
        """
        lapse_params: list[Any] = []
        if subject_id is not None:
            lapse_query += " WHERE q.subject_id = ?"
            lapse_params.append(subject_id)
        lapse_query += " GROUP BY n.id, n.title HAVING SUM(f.lapses) > 0 ORDER BY total_lapses DESC"
        lapse_rows = conn.execute(lapse_query, lapse_params).fetchall()
    finally:
        conn.close()

    by_day = {
        str(r["day"]): (int(r["total_attempts"]), int(r["correct_attempts"] or 0))
        for r in daily_rows
    }
    daily: list[dict[str, Any]] = []
    for offset in range(days):
        d = (today_utc - timedelta(days=days - 1 - offset)).isoformat()
        total, correct = by_day.get(d, (0, 0))
        daily.append(
            {
                "date": d,
                "attempts": total,
                "correct": correct,
                "accuracy": round(correct / total, 4) if total > 0 else 0.0,
            }
        )

    lapses_by_node = [
        {"node_id": int(r["node_id"]), "title": str(r["title"]), "lapses": int(r["total_lapses"])}
        for r in lapse_rows
    ]
    return {
        "days": days,
        "subject_id": subject_id,
        "daily": daily,
        "lapses_by_node": lapses_by_node,
    }


@app.get("/api/export/json")
def export_database_json() -> Response:
    tables = [
        "subjects",
        "textbooks",
        "source_chunks",
        "skill_nodes",
        "node_edges",
        "questions",
        "fsrs_states",
        "attempts",
        "badges",
    ]
    payload: dict[str, Any] = {
        "exported_at": datetime.now(timezone.utc).isoformat(),
    }
    conn = _open_conn()
    try:
        for table in tables:
            rows = conn.execute(f"SELECT * FROM {table}").fetchall()
            payload[table] = [dict(r) for r in rows]
    finally:
        conn.close()

    body = json.dumps(payload, indent=2, ensure_ascii=False)
    return Response(
        content=body,
        media_type="application/json",
        headers={"Content-Disposition": 'attachment; filename="study_engine_backup.json"'},
    )


@app.get("/api/export/csv")
def export_questions_csv(subject_id: int | None = Query(default=None)) -> Response:
    conn = _open_conn()
    try:
        query = """
            SELECT
                q.prompt_md,
                q.answer_key,
                q.explanation_md,
                c.section_heading,
                q.q_type,
                q.elo_difficulty
            FROM questions q
            JOIN source_chunks c ON c.id = q.source_chunk_id
        """
        params: list[Any] = []
        if subject_id is not None:
            query += " WHERE q.subject_id = ?"
            params.append(subject_id)
        query += " ORDER BY q.id ASC"
        rows = conn.execute(query, params).fetchall()
    finally:
        conn.close()

    fieldnames = [
        "prompt_md",
        "answer_key",
        "explanation_md",
        "section_heading",
        "q_type",
        "elo_difficulty",
    ]
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=fieldnames)
    writer.writeheader()
    for row in rows:
        writer.writerow({k: row[k] for k in fieldnames})

    return Response(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="study_engine_anki.csv"'},
    )


# --- Serve built React SPA from frontend/dist (single-port mode) ---

FRONTEND_DIST = BACKEND_DIR.parent / "frontend" / "dist"
if FRONTEND_DIST.is_dir():
    _assets_dir = FRONTEND_DIST / "assets"
    if _assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(_assets_dir)), name="assets")

    _dist_root = FRONTEND_DIST.resolve()
    _index_html = _dist_root / "index.html"

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str) -> FileResponse:
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found.")
        if full_path:
            candidate = (_dist_root / full_path).resolve()
            if candidate.is_relative_to(_dist_root) and candidate.is_file():
                return FileResponse(candidate)
        return FileResponse(_index_html)
