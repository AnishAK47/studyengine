from __future__ import annotations

import re
from pathlib import Path
from typing import Any

try:
    from db import get_conn
except ImportError:
    from backend.db import get_conn

HEADING_RE = re.compile(r"^ {0,3}(#{1,3})\s+(.+?)\s*#*\s*$")
FENCE_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})")


def _expand_page_ranges(page_ranges: list[tuple[int, int]]) -> list[int]:
    """Expand 0-based inclusive (start, end) ranges into a sorted unique page list."""
    page_set: set[int] = set()
    for start, end in page_ranges:
        if start < 0 or end < start:
            raise ValueError(
                f"Invalid page range ({start}, {end}): expected 0 <= start <= end."
            )
        page_set.update(range(start, end + 1))
    return sorted(page_set)


def _merge_tiny_chunks(chunks: list[dict[str, Any]], min_chars: int) -> list[dict[str, Any]]:
    """Merge chunks shorter than min_chars into the next chunk, or previous if last."""
    if len(chunks) <= 1:
        return chunks

    merged: list[dict[str, Any]] = []
    i = 0
    while i < len(chunks):
        current = dict(chunks[i])
        if len(current["markdown_text"].strip()) < min_chars:
            if i + 1 < len(chunks):
                nxt = dict(chunks[i + 1])
                combined_text = (
                    current["markdown_text"].strip()
                    + "\n\n"
                    + nxt["markdown_text"].strip()
                ).strip()
                nxt["markdown_text"] = combined_text
                nxt["page_start"] = min(current["page_start"], nxt["page_start"])
                nxt["page_end"] = max(current["page_end"], nxt["page_end"])
                chunks[i + 1] = nxt
                i += 1
                continue
            elif merged:
                prev = merged[-1]
                prev["markdown_text"] = (
                    prev["markdown_text"].strip()
                    + "\n\n"
                    + current["markdown_text"].strip()
                ).strip()
                prev["page_end"] = max(prev["page_end"], current["page_end"])
                i += 1
                continue
        merged.append(current)
        i += 1

    return merged


def split_markdown_into_chunks(
    pages: list[tuple[int, str]],
    min_chars: int = 150,
    default_chapter: str = "Introduction",
) -> list[dict[str, Any]]:
    """Split (page_num, markdown_text) pairs by #, ##, ### headings into conceptual chunks.

    Ignores heading-like lines inside fenced code blocks (``` or ~~~) and merges
    stub chunks shorter than min_chars into adjacent chunks.
    """
    raw_chunks: list[dict[str, Any]] = []
    current_chapter = default_chapter
    current_heading = default_chapter
    buffer: list[str] = []
    chunk_page_start: int | None = None
    chunk_page_end: int | None = None

    in_fence = False
    fence_char = ""
    fence_len = 0

    def flush() -> None:
        nonlocal buffer, chunk_page_start, chunk_page_end
        text = "\n".join(buffer).strip()
        if text:
            assert chunk_page_start is not None and chunk_page_end is not None
            raw_chunks.append(
                {
                    "chapter_title": current_chapter,
                    "section_heading": current_heading,
                    "page_start": chunk_page_start,
                    "page_end": chunk_page_end,
                    "markdown_text": text,
                }
            )
        buffer = []
        chunk_page_start = None
        chunk_page_end = None

    for page_num, page_md in pages:
        for line in page_md.splitlines():
            fence_match = FENCE_RE.match(line)
            if fence_match:
                marker = fence_match.group(1)
                if not in_fence:
                    in_fence = True
                    fence_char = marker[0]
                    fence_len = len(marker)
                elif marker[0] == fence_char and len(marker) >= fence_len:
                    if not line[fence_match.end() :].strip():
                        in_fence = False
                        fence_char = ""
                        fence_len = 0

            if not in_fence:
                heading_match = HEADING_RE.match(line)
                if heading_match:
                    flush()
                    level = len(heading_match.group(1))
                    heading_text = heading_match.group(2).strip()
                    if level == 1:
                        current_chapter = heading_text
                    current_heading = heading_text
                    chunk_page_start = page_num
                    chunk_page_end = page_num
                    buffer.append(line)
                    continue

            if not buffer and not line.strip():
                continue

            if chunk_page_start is None:
                chunk_page_start = page_num
            chunk_page_end = page_num
            buffer.append(line)

    flush()
    return _merge_tiny_chunks(raw_chunks, min_chars=min_chars)


def split_markdown_text(
    markdown_text: str,
    page_num: int = 1,
    min_chars: int = 150,
    default_chapter: str = "Introduction",
) -> list[dict[str, Any]]:
    """Convenience wrapper to split a single Markdown string into chunks."""
    return split_markdown_into_chunks(
        [(page_num, markdown_text)],
        min_chars=min_chars,
        default_chapter=default_chapter,
    )


def parse_pdf_to_chunks(
    pdf_path: str,
    page_ranges: list[tuple[int, int]] | None = None,
) -> list[dict[str, Any]]:
    """Parse a PDF using pymupdf4llm page chunks and split into heading-based sections."""
    path = Path(pdf_path)
    if not path.is_file():
        raise FileNotFoundError(f"PDF file not found: {path}")

    import pymupdf4llm

    pages: list[int] | None = None
    kwargs: dict[str, Any] = {"page_chunks": True}
    if page_ranges is not None:
        pages = _expand_page_ranges(page_ranges)
        if not pages:
            return []
        kwargs["pages"] = pages

    page_items = pymupdf4llm.to_markdown(str(path), **kwargs)

    extracted_pages: list[tuple[int, str]] = []
    for idx, item in enumerate(page_items):
        if isinstance(item, dict):
            text = item.get("text", "")
            meta = item.get("metadata") or {}
            page_num = meta.get("page")
            if not isinstance(page_num, int):
                page_num = (pages[idx] + 1) if pages is not None else (idx + 1)
        else:
            text = str(item)
            page_num = (pages[idx] + 1) if pages is not None else (idx + 1)
        extracted_pages.append((page_num, text))

    return split_markdown_into_chunks(extracted_pages)


def save_chunks_to_db(
    textbook_id: int,
    chunks: list[dict[str, Any]],
    db_path: Path | None = None,
) -> list[int]:
    """Insert parsed chunk dicts into source_chunks and return the inserted row IDs."""
    if not chunks:
        return []

    conn = get_conn(db_path) if db_path is not None else get_conn()
    inserted_ids: list[int] = []
    try:
        with conn:
            for chunk in chunks:
                cursor = conn.execute(
                    """
                    INSERT INTO source_chunks (
                        textbook_id,
                        chapter_title,
                        section_heading,
                        page_start,
                        page_end,
                        markdown_text
                    )
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        textbook_id,
                        chunk["chapter_title"],
                        chunk["section_heading"],
                        chunk.get("page_start"),
                        chunk.get("page_end"),
                        chunk["markdown_text"],
                    ),
                )
                if cursor.lastrowid is not None:
                    inserted_ids.append(int(cursor.lastrowid))
    finally:
        conn.close()

    return inserted_ids
