PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. Subjects & Elo Tracking
CREATE TABLE IF NOT EXISTS subjects (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL UNIQUE,          -- e.g., "Calculus", "DSA (C++)", "Constitutional Law"
    mode            TEXT NOT NULL CHECK (mode IN ('STEM', 'THEORY')),
    elo_rating      INTEGER NOT NULL DEFAULT 1200,
    peak_elo        INTEGER NOT NULL DEFAULT 1200,
    exam_date       TEXT,                          -- Nullable ISO date (YYYY-MM-DD) for Exam Crunch pacing
    daily_new_cap   INTEGER NOT NULL DEFAULT 15,
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. Source Textbooks & Exact Chunks (for "Show Source" grounding)
CREATE TABLE IF NOT EXISTS textbooks (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id      INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    title           TEXT NOT NULL,
    file_path       TEXT NOT NULL,                 -- Points to D:\textbooks\...
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS source_chunks (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    textbook_id     INTEGER NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
    chapter_title   TEXT NOT NULL,
    section_heading TEXT NOT NULL,                 -- e.g., "3.4 Red-Black Tree Insertion"
    page_start      INTEGER,
    page_end        INTEGER,
    markdown_text   TEXT NOT NULL,
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 3. Skill Tree (DAG Progression)
CREATE TABLE IF NOT EXISTS skill_nodes (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id      INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    slug            TEXT NOT NULL UNIQUE,          -- e.g., "dsa-trees-bst"
    title           TEXT NOT NULL,
    node_type       TEXT NOT NULL CHECK (node_type IN ('MODULE', 'BOSS')),
    pos_x           REAL DEFAULT 0,                -- React Flow coordinates
    pos_y           REAL DEFAULT 0,
    is_unlocked     BOOLEAN NOT NULL DEFAULT 0,
    best_accuracy   REAL NOT NULL DEFAULT 0.0,     -- 0.0 to 1.0 (>= 0.80 unlocks dependents)
    first_try_clear BOOLEAN NOT NULL DEFAULT 0     -- For "First Blood" badge
);

CREATE TABLE IF NOT EXISTS node_edges (
    prerequisite_id INTEGER NOT NULL REFERENCES skill_nodes(id) ON DELETE CASCADE,
    target_id       INTEGER NOT NULL REFERENCES skill_nodes(id) ON DELETE CASCADE,
    PRIMARY KEY (prerequisite_id, target_id)
);

-- 4. Questions, FSRS State & CTF Chains
CREATE TABLE IF NOT EXISTS questions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id      INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    node_id         INTEGER NOT NULL REFERENCES skill_nodes(id) ON DELETE CASCADE,
    source_chunk_id INTEGER NOT NULL REFERENCES source_chunks(id) ON DELETE CASCADE,
    q_type          TEXT NOT NULL CHECK (q_type IN ('MCQ', 'MATH_SYMBOLIC', 'CODE_C', 'CODE_CPP', 'SHORT_THEORY', 'CTF_CHAIN_STEP', 'PROOF_CHECK')),
    elo_difficulty  INTEGER NOT NULL DEFAULT 1200 CHECK (elo_difficulty BETWEEN 800 AND 2400),
    prompt_md       TEXT NOT NULL,                 -- Markdown + KaTeX ($...$ / $$...$$)
    options_json    TEXT,                          -- JSON array for MCQ
    answer_key      TEXT NOT NULL,                 -- Option index, SymPy expression, exact flag, or rubric
    test_cases_json TEXT,                          -- JSON array of {input, expected_output, hidden} for C/C++
    explanation_md  TEXT NOT NULL,
    hint_md         TEXT,
    -- CTF Chaining
    chain_id        TEXT,                          -- Groups steps in one HTB-style problem
    chain_step      INTEGER DEFAULT 1,
    requires_flag   TEXT,                          -- Placeholder token/flag from prior step
    outputs_flag    TEXT,                          -- Flag awarded on solve
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 5. FSRS Spaced Repetition Card State
CREATE TABLE IF NOT EXISTS fsrs_states (
    question_id     INTEGER PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
    card_json       TEXT NOT NULL,                 -- Serialized py-fsrs Card dict
    due_at          DATETIME NOT NULL,
    reps            INTEGER NOT NULL DEFAULT 0,
    lapses          INTEGER NOT NULL DEFAULT 0,
    is_leech        BOOLEAN NOT NULL DEFAULT 0
);

-- 6. Attempts & Error Taxonomy
CREATE TABLE IF NOT EXISTS attempts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id     INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    is_correct      BOOLEAN NOT NULL,
    error_type      TEXT CHECK (error_type IN ('CONCEPTUAL_GAP', 'CALCULATION_ERROR', 'EDGE_CASE_MISSED', 'TIME_PRESSURE')),
    used_hint       BOOLEAN NOT NULL DEFAULT 0,
    time_taken_sec  INTEGER NOT NULL,
    rating_given    INTEGER CHECK (rating_given BETWEEN 1 AND 4), -- FSRS 1=Again, 2=Hard, 3=Good, 4=Easy
    elo_delta       INTEGER NOT NULL DEFAULT 0,
    reflection_note TEXT,
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 7. Mastery Badges
CREATE TABLE IF NOT EXISTS badges (
    code            TEXT PRIMARY KEY,              -- e.g., "FIRST_BLOOD", "ZERO_BUG_10"
    title           TEXT NOT NULL,
    description     TEXT NOT NULL,
    unlocked_at     DATETIME
);
