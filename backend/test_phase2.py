from __future__ import annotations

import sys
import tempfile
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import db
from graders.code_grader import grade_c_cpp
from graders.math_grader import grade_math_symbolic
from parsers.pdf_chunker import (
    parse_pdf_to_chunks,
    save_chunks_to_db,
    split_markdown_text,
)


def test_math_grader() -> None:
    print("[1/3] Testing math_grader...")
    r1 = grade_math_symbolic("(x + 1)^2", "x**2 + 2*x + 1")
    assert r1["is_correct"] is True and r1["error"] is None, f"Unexpected: {r1}"

    r2 = grade_math_symbolic("x + 2", "x + 3")
    assert r2["is_correct"] is False and r2["error"] is None, f"Unexpected: {r2}"

    r3 = grade_math_symbolic("2x + 1", "1 + 2*x", variables=["x"])
    assert r3["is_correct"] is True, f"Implicit mult failed: {r3}"

    r4 = grade_math_symbolic("sin(x)^2 + cos(x)^2", "1")
    assert r4["is_correct"] is True, f"Trig identity failed: {r4}"

    r5 = grade_math_symbolic("__import__('os').system('echo bad')", "0")
    assert r5["is_correct"] is False and r5["error"] is not None, f"Safety check failed: {r5}"

    print(f"  PASS: {r1['normalized_user']} == {r1['normalized_expected']}")
    print(f"  PASS: {r2['normalized_user']} != {r2['normalized_expected']}")
    print(f"  PASS: implicit mult & trig identity & unsafe expression blocked ({r5['error']})")


def test_code_grader() -> None:
    print("[2/3] Testing code_grader...")
    test_cases = [
        {"input": "2 3\n", "expected_output": "5", "hidden": False},
        {"input": "0 0\n", "expected_output": "0", "hidden": True},
        {"input": "-10 4\n", "expected_output": "-6", "hidden": True},
    ]

    c_code = r"""
#include <stdio.h>
int main(void) {
    long long a, b;
    if (scanf("%lld %lld", &a, &b) == 2) {
        printf("%lld\n", a + b);
    }
    return 0;
}
"""
    res_c = grade_c_cpp(c_code, "C", test_cases)
    assert res_c["compiled"] is True, f"C compile failed: {res_c['compile_error']}"
    assert res_c["passed"] == 3 and res_c["total"] == 3, f"C tests failed: {res_c}"
    assert "expected_output" in res_c["results"][0]
    assert "expected_output" not in res_c["results"][1]
    assert "expected_output" not in res_c["results"][2]
    print(f"  PASS: C a+b {res_c['passed']}/{res_c['total']} (hidden output redacted)")

    cpp_code = r"""
#include <iostream>
int main() {
    long long a, b;
    if (std::cin >> a >> b) {
        std::cout << (a + b) << "\n";
    }
    return 0;
}
"""
    res_cpp = grade_c_cpp(cpp_code, "CPP", test_cases)
    assert res_cpp["compiled"] is True, f"C++ compile failed: {res_cpp['compile_error']}"
    assert res_cpp["passed"] == 3 and res_cpp["total"] == 3, f"C++ tests failed: {res_cpp}"
    print(f"  PASS: C++ a+b {res_cpp['passed']}/{res_cpp['total']}")

    inf_loop_code = r"""
int main(void) {
    while (1) {}
    return 0;
}
"""
    res_tle = grade_c_cpp(
        inf_loop_code,
        "C",
        [{"input": "", "expected_output": "0", "hidden": False}],
        run_timeout=1,
    )
    assert res_tle["compiled"] is True
    assert res_tle["passed"] == 0
    assert res_tle["results"][0]["status"] == "TIME_LIMIT_EXCEEDED", f"Expected TLE: {res_tle}"
    print("  PASS: infinite loop triggered TIME_LIMIT_EXCEEDED")

    bad_code = "int main(void) { return missing_var; }"
    res_ce = grade_c_cpp(bad_code, "C", test_cases)
    assert res_ce["compiled"] is False and res_ce["compile_error"], f"Expected compile error: {res_ce}"
    print("  PASS: syntax error returned compiled=False")


def test_pdf_chunker() -> None:
    print("[3/3] Testing pdf_chunker...")
    assert callable(parse_pdf_to_chunks)
    assert callable(save_chunks_to_db)

    sample_md = """# Chapter 1: Trees

Short intro.

## 1.1 Binary Search Trees

A binary search tree stores keys in sorted order such that every key in the left subtree is strictly smaller than the node's key, and every key in the right subtree is strictly larger.

```python
# This comment must NOT split the section
def find(node, key):
    return node
```

### 1.1.1 Complexity Note

For a balanced BST with n nodes, search, insertion, and deletion run in O(log n) worst-case time. In contrast, an unbalanced BST can degenerate to a linked list with O(n) operations.

## 1.2 Tiny Tail

Too short.
"""
    chunks = split_markdown_text(sample_md, page_num=1, min_chars=150)
    assert len(chunks) == 2, f"Expected 2 merged chunks, got {len(chunks)}: {chunks}"
    assert chunks[0]["chapter_title"] == "Chapter 1: Trees"
    assert chunks[0]["section_heading"] == "1.1 Binary Search Trees"
    assert "Short intro." in chunks[0]["markdown_text"]
    assert "# This comment must NOT split the section" in chunks[0]["markdown_text"]
    assert chunks[1]["section_heading"] == "1.1.1 Complexity Note"
    assert "Too short." in chunks[1]["markdown_text"]
    for c in chunks:
        assert set(c.keys()) == {
            "chapter_title",
            "section_heading",
            "page_start",
            "page_end",
            "markdown_text",
        }
    print(f"  PASS: heading splitter produced {len(chunks)} properly merged chunks")

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_db = Path(tmpdir) / "test.db"
        db.init_db(db_path=tmp_db)
        conn = db.get_conn(tmp_db)
        try:
            with conn:
                subj_id = conn.execute(
                    "INSERT INTO subjects (name, mode) VALUES (?, ?)",
                    ("DSA Test", "STEM"),
                ).lastrowid
                tb_id = conn.execute(
                    "INSERT INTO textbooks (subject_id, title, file_path) VALUES (?, ?, ?)",
                    (subj_id, "CLRS Test", r"D:\textbooks\clrs.pdf"),
                ).lastrowid
        finally:
            conn.close()

        ids = save_chunks_to_db(tb_id, chunks, db_path=tmp_db)
        assert len(ids) == len(chunks), f"Expected {len(chunks)} inserted IDs, got {ids}"
        conn = db.get_conn(tmp_db)
        try:
            count = conn.execute("SELECT COUNT(*) FROM source_chunks").fetchone()[0]
        finally:
            conn.close()
        assert count == len(chunks)
        print(f"  PASS: save_chunks_to_db inserted {count} rows (ids={ids})")


if __name__ == "__main__":
    test_math_grader()
    test_code_grader()
    test_pdf_chunker()
    print("\nALL PHASE 2 SMOKE TESTS PASSED.")
