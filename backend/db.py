import sqlite3
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DB_PATH = BASE_DIR / "data" / "study_engine.db"
SCHEMA_PATH = Path(__file__).resolve().parent / "schema.sql"


def get_conn(db_path: Path = DB_PATH) -> sqlite3.Connection:
    """Open a SQLite connection with Row factory, WAL mode, and foreign keys enabled."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def _table_columns(conn: sqlite3.Connection, table_name: str) -> set[str]:
    rows = conn.execute(f"PRAGMA table_info({table_name});").fetchall()
    return {str(row[1]) for row in rows}


def _ensure_proof_check_constraint(conn: sqlite3.Connection) -> None:
    """Rebuild questions table if its CHECK constraint does not yet allow 'PROOF_CHECK'."""
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'questions';"
    ).fetchone()
    if row is None or not row[0]:
        return
    ddl = str(row[0])
    if "PROOF_CHECK" in ddl:
        return

    # SQLite ignores PRAGMA foreign_keys changes inside an active transaction.
    conn.commit()
    old_fk = conn.execute("PRAGMA foreign_keys;").fetchone()[0]
    conn.execute("PRAGMA foreign_keys = OFF;")
    try:
        conn.execute("BEGIN;")
        conn.execute(
            """
            CREATE TABLE questions_new (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id      INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
                node_id         INTEGER NOT NULL REFERENCES skill_nodes(id) ON DELETE CASCADE,
                source_chunk_id INTEGER NOT NULL REFERENCES source_chunks(id) ON DELETE CASCADE,
                q_type          TEXT NOT NULL CHECK (q_type IN ('MCQ', 'MATH_SYMBOLIC', 'CODE_C', 'CODE_CPP', 'SHORT_THEORY', 'CTF_CHAIN_STEP', 'PROOF_CHECK')),
                elo_difficulty  INTEGER NOT NULL DEFAULT 1200 CHECK (elo_difficulty BETWEEN 800 AND 2400),
                prompt_md       TEXT NOT NULL,
                options_json    TEXT,
                answer_key      TEXT NOT NULL,
                test_cases_json TEXT,
                explanation_md  TEXT NOT NULL,
                hint_md         TEXT,
                chain_id        TEXT,
                chain_step      INTEGER DEFAULT 1,
                requires_flag   TEXT,
                outputs_flag    TEXT,
                created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            """
        )
        conn.execute(
            """
            INSERT INTO questions_new (
                id, subject_id, node_id, source_chunk_id, q_type, elo_difficulty,
                prompt_md, options_json, answer_key, test_cases_json, explanation_md,
                hint_md, chain_id, chain_step, requires_flag, outputs_flag, created_at
            )
            SELECT
                id, subject_id, node_id, source_chunk_id, q_type, elo_difficulty,
                prompt_md, options_json, answer_key, test_cases_json, explanation_md,
                hint_md, chain_id, chain_step, requires_flag, outputs_flag, created_at
            FROM questions;
            """
        )
        conn.execute("DROP TABLE questions;")
        conn.execute("ALTER TABLE questions_new RENAME TO questions;")
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.execute(f"PRAGMA foreign_keys = {1 if old_fk else 0};")


def migrate_conn(conn: sqlite3.Connection) -> None:
    """Apply additive Phase 5A schema migrations safely to an existing connection."""
    subject_cols = _table_columns(conn, "subjects")
    if subject_cols:
        if "exam_date" not in subject_cols:
            conn.execute("ALTER TABLE subjects ADD COLUMN exam_date TEXT;")
        if "daily_new_cap" not in subject_cols:
            conn.execute("ALTER TABLE subjects ADD COLUMN daily_new_cap INTEGER NOT NULL DEFAULT 15;")

    attempt_cols = _table_columns(conn, "attempts")
    if attempt_cols and "reflection_note" not in attempt_cols:
        conn.execute("ALTER TABLE attempts ADD COLUMN reflection_note TEXT;")

    fsrs_cols = _table_columns(conn, "fsrs_states")
    if fsrs_cols and "is_leech" not in fsrs_cols:
        conn.execute("ALTER TABLE fsrs_states ADD COLUMN is_leech BOOLEAN NOT NULL DEFAULT 0;")

    conn.commit()
    _ensure_proof_check_constraint(conn)


def migrate_db(db_path: Path = DB_PATH) -> None:
    """Apply additive migrations to the SQLite database file at db_path."""
    conn = get_conn(db_path)
    try:
        migrate_conn(conn)
    finally:
        conn.close()


def init_db(db_path: Path = DB_PATH, schema_path: Path = SCHEMA_PATH) -> None:
    """Initialize the SQLite database from schema.sql and ensure migrations are applied."""
    schema_sql = schema_path.read_text(encoding="utf-8")
    conn = get_conn(db_path)
    try:
        conn.executescript(schema_sql)
        migrate_conn(conn)
        conn.commit()
    finally:
        conn.close()


if __name__ == "__main__":
    init_db()
    conn = get_conn()
    try:
        journal_mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
        foreign_keys = conn.execute("PRAGMA foreign_keys;").fetchone()[0]
        tables = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
            ).fetchall()
        ]
    finally:
        conn.close()
    print(f"Database: {DB_PATH}")
    print(f"journal_mode={journal_mode}, foreign_keys={foreign_keys}")
    print("Tables:")
    for table in tables:
        print(f"  - {table}")
