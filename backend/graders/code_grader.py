from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any


def _normalize_output(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n").strip()


def _parse_warnings(stderr: str, tmpdir: str | None = None) -> list[str]:
    """Extract -Wall warning lines from compiler stderr."""
    if not stderr:
        return []
    warnings: list[str] = []
    for raw_line in stderr.splitlines():
        line = raw_line.strip()
        if "warning:" in line.lower():
            if tmpdir:
                line = line.replace(tmpdir + os.sep, "").replace(tmpdir, "")
            warnings.append(line)
    return warnings


def _resolve_compiler(language: str) -> tuple[str | None, str | None, str | None, str | None]:
    """Return (compiler_path, std_flag, src_name, error_message)."""
    lang = language.strip().upper()
    if lang == "C":
        compiler = "gcc"
        std_flag = "-std=c11"
        src_name = "solution.c"
    elif lang == "CPP":
        compiler = "g++"
        std_flag = "-std=c++17"
        src_name = "solution.cpp"
    else:
        return None, None, None, f"Unsupported language: {language!r}. Expected 'C' or 'CPP'."

    compiler_path = shutil.which(compiler)
    if not compiler_path:
        return None, None, None, f"Compiler {compiler!r} not found on PATH."

    return compiler_path, std_flag, src_name, None


def _build_run_env(compiler_path: str) -> dict[str, str]:
    compiler_dir = str(Path(compiler_path).resolve().parent)
    run_env = os.environ.copy()
    existing_path = run_env.get("PATH", "")
    if compiler_dir.lower() not in existing_path.lower().split(os.pathsep):
        run_env["PATH"] = (
            f"{compiler_dir}{os.pathsep}{existing_path}" if existing_path else compiler_dir
        )
    return run_env


def grade_c_cpp(
    source_code: str,
    language: str,
    test_cases: list[dict[str, Any]],
    compile_timeout: int = 10,
    run_timeout: int = 2,
) -> dict[str, Any]:
    """Compile and execute C or C++ source code against test cases using native MinGW."""
    compiler_path, std_flag, src_name, err = _resolve_compiler(language)
    if err or not compiler_path or not std_flag or not src_name:
        return {
            "compiled": False,
            "passed": 0,
            "total": len(test_cases),
            "compile_error": err or "Compiler resolution failed.",
            "warnings": [],
            "results": [],
        }

    run_env = _build_run_env(compiler_path)

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
        tmp_path = Path(tmpdir)
        src_path = tmp_path / src_name
        exe_path = tmp_path / "solution.exe"
        src_path.write_text(source_code, encoding="utf-8")

        compile_cmd = [
            compiler_path,
            "-O2",
            "-Wall",
            std_flag,
            str(src_path),
            "-o",
            str(exe_path),
        ]

        try:
            compile_proc = subprocess.run(
                compile_cmd,
                timeout=compile_timeout,
                capture_output=True,
                text=True,
                env=run_env,
            )
        except subprocess.TimeoutExpired:
            return {
                "compiled": False,
                "passed": 0,
                "total": len(test_cases),
                "compile_error": f"Compilation timed out after {compile_timeout}s.",
                "warnings": [],
                "results": [],
            }
        except FileNotFoundError as exc:
            return {
                "compiled": False,
                "passed": 0,
                "total": len(test_cases),
                "compile_error": f"Failed to invoke compiler: {exc}",
                "warnings": [],
                "results": [],
            }

        warnings = _parse_warnings(compile_proc.stderr, tmpdir)

        if compile_proc.returncode != 0:
            return {
                "compiled": False,
                "passed": 0,
                "total": len(test_cases),
                "compile_error": compile_proc.stderr,
                "warnings": warnings,
                "results": [],
            }

        results: list[dict[str, Any]] = []
        passed = 0

        for idx, tc in enumerate(test_cases):
            hidden = bool(tc.get("hidden", True))
            stdin_data = str(tc.get("input", ""))
            expected_norm = _normalize_output(str(tc.get("expected_output", "")))
            actual_norm = ""
            stderr_text = ""

            try:
                run_proc = subprocess.run(
                    [str(exe_path)],
                    input=stdin_data,
                    timeout=run_timeout,
                    capture_output=True,
                    text=True,
                    env=run_env,
                )
                stderr_text = run_proc.stderr
                if run_proc.returncode != 0:
                    status = "RUNTIME_ERROR"
                    actual_norm = _normalize_output(run_proc.stdout)
                else:
                    actual_norm = _normalize_output(run_proc.stdout)
                    if actual_norm == expected_norm:
                        status = "PASS"
                        passed += 1
                    else:
                        status = "WRONG_ANSWER"
            except subprocess.TimeoutExpired:
                status = "TIME_LIMIT_EXCEEDED"
            except OSError as exc:
                status = "RUNTIME_ERROR"
                stderr_text = str(exc)

            if hidden:
                results.append(
                    {
                        "case_index": idx,
                        "status": status,
                        "hidden": True,
                    }
                )
            else:
                results.append(
                    {
                        "case_index": idx,
                        "status": status,
                        "hidden": False,
                        "input": stdin_data,
                        "expected_output": expected_norm,
                        "actual_output": actual_norm,
                        "stderr": stderr_text,
                    }
                )

        return {
            "compiled": True,
            "passed": passed,
            "total": len(test_cases),
            "compile_error": None,
            "warnings": warnings,
            "results": results,
        }


def run_custom_c_cpp(
    source_code: str,
    language: str,
    stdin_data: str = "",
    compile_timeout: int = 10,
    run_timeout: int = 2,
) -> dict[str, Any]:
    """Compile and run C or C++ code against custom stdin input, capturing warnings and runtime."""
    compiler_path, std_flag, src_name, err = _resolve_compiler(language)
    if err or not compiler_path or not std_flag or not src_name:
        return {
            "compiled": False,
            "compile_error": err or "Compiler resolution failed.",
            "warnings": [],
            "status": "RUNTIME_ERROR",
            "stdout": "",
            "stderr": "",
            "runtime_ms": 0,
        }

    run_env = _build_run_env(compiler_path)

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
        tmp_path = Path(tmpdir)
        src_path = tmp_path / src_name
        exe_path = tmp_path / "solution.exe"
        src_path.write_text(source_code, encoding="utf-8")

        compile_cmd = [
            compiler_path,
            "-O2",
            "-Wall",
            std_flag,
            str(src_path),
            "-o",
            str(exe_path),
        ]

        try:
            compile_proc = subprocess.run(
                compile_cmd,
                timeout=compile_timeout,
                capture_output=True,
                text=True,
                env=run_env,
            )
        except subprocess.TimeoutExpired:
            return {
                "compiled": False,
                "compile_error": f"Compilation timed out after {compile_timeout}s.",
                "warnings": [],
                "status": "TIME_LIMIT_EXCEEDED",
                "stdout": "",
                "stderr": "",
                "runtime_ms": 0,
            }
        except FileNotFoundError as exc:
            return {
                "compiled": False,
                "compile_error": f"Failed to invoke compiler: {exc}",
                "warnings": [],
                "status": "RUNTIME_ERROR",
                "stdout": "",
                "stderr": "",
                "runtime_ms": 0,
            }

        warnings = _parse_warnings(compile_proc.stderr, tmpdir)

        if compile_proc.returncode != 0:
            return {
                "compiled": False,
                "compile_error": compile_proc.stderr,
                "warnings": warnings,
                "status": "RUNTIME_ERROR",
                "stdout": "",
                "stderr": "",
                "runtime_ms": 0,
            }

        t0 = time.perf_counter()
        try:
            run_proc = subprocess.run(
                [str(exe_path)],
                input=str(stdin_data),
                timeout=run_timeout,
                capture_output=True,
                text=True,
                env=run_env,
            )
            runtime_ms = int((time.perf_counter() - t0) * 1000)
            status = "OK" if run_proc.returncode == 0 else "RUNTIME_ERROR"
            return {
                "compiled": True,
                "compile_error": None,
                "warnings": warnings,
                "status": status,
                "stdout": run_proc.stdout,
                "stderr": run_proc.stderr,
                "runtime_ms": runtime_ms,
            }
        except subprocess.TimeoutExpired:
            runtime_ms = int((time.perf_counter() - t0) * 1000)
            return {
                "compiled": True,
                "compile_error": None,
                "warnings": warnings,
                "status": "TIME_LIMIT_EXCEEDED",
                "stdout": "",
                "stderr": f"Execution timed out after {run_timeout}s.",
                "runtime_ms": runtime_ms,
            }
        except OSError as exc:
            runtime_ms = int((time.perf_counter() - t0) * 1000)
            return {
                "compiled": True,
                "compile_error": None,
                "warnings": warnings,
                "status": "RUNTIME_ERROR",
                "stdout": "",
                "stderr": str(exc),
                "runtime_ms": runtime_ms,
            }
