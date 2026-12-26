from __future__ import annotations

import cmath
import random
import re
from typing import Any

import sympy as sp
from sympy.parsing.sympy_parser import (
    convert_xor,
    implicit_multiplication_application,
    parse_expr,
    standard_transformations,
)

TRANSFORMATIONS = standard_transformations + (
    implicit_multiplication_application,
    convert_xor,
)

FORBIDDEN_SUBSTRINGS = ("__", "[", "]", "{", "}", ";", "'", '"')
FORBIDDEN_WORDS_RE = re.compile(
    r"\b(?:import|lambda|eval|exec|open|class|getattr|setattr|delattr|globals|locals)\b"
)

SAFE_GLOBAL_DICT: dict[str, Any] = {
    "__builtins__": {},
    "Symbol": sp.Symbol,
    "Integer": sp.Integer,
    "Float": sp.Float,
    "Rational": sp.Rational,
    "Function": sp.Function,
}

SAFE_LOCAL_DICT: dict[str, Any] = {
    "pi": sp.pi,
    "E": sp.E,
    "e": sp.E,
    "I": sp.I,
    "oo": sp.oo,
    "inf": sp.oo,
    "sin": sp.sin,
    "cos": sp.cos,
    "tan": sp.tan,
    "cot": sp.cot,
    "sec": sp.sec,
    "csc": sp.csc,
    "asin": sp.asin,
    "acos": sp.acos,
    "atan": sp.atan,
    "sinh": sp.sinh,
    "cosh": sp.cosh,
    "tanh": sp.tanh,
    "asinh": sp.asinh,
    "acosh": sp.acosh,
    "atanh": sp.atanh,
    "exp": sp.exp,
    "log": sp.log,
    "ln": sp.log,
    "sqrt": sp.sqrt,
    "Abs": sp.Abs,
    "abs": sp.Abs,
    "factorial": sp.factorial,
    "gamma": sp.gamma,
    "floor": sp.floor,
    "ceiling": sp.ceiling,
    "Max": sp.Max,
    "Min": sp.Min,
    "sign": sp.sign,
    "cbrt": sp.cbrt,
}


def _validate_expr_safety(expr: str) -> None:
    if not isinstance(expr, str) or not expr.strip():
        raise ValueError("Expression must be a non-empty string.")
    for token in FORBIDDEN_SUBSTRINGS:
        if token in expr:
            raise ValueError(f"Disallowed token in expression: {token!r}")
    match = FORBIDDEN_WORDS_RE.search(expr)
    if match:
        raise ValueError(f"Disallowed identifier in expression: {match.group(0)!r}")


def _safe_parse(expr: str, variables: list[str] | None = None) -> sp.Expr:
    _validate_expr_safety(expr)
    local_dict = dict(SAFE_LOCAL_DICT)
    if variables:
        for var in variables:
            local_dict[var] = sp.Symbol(var)
    parsed = parse_expr(
        expr.strip(),
        local_dict=local_dict,
        global_dict=SAFE_GLOBAL_DICT,
        transformations=TRANSFORMATIONS,
        evaluate=True,
    )
    if not isinstance(parsed, sp.Basic):
        raise ValueError("Parsed result is not a valid SymPy expression.")
    return parsed


def _eval_complex(expr: sp.Expr, subs_map: dict[sp.Symbol, float]) -> complex | None:
    try:
        val = expr.subs(subs_map).evalf()
        cval = complex(val)
    except (ZeroDivisionError, ValueError, TypeError, OverflowError):
        return None
    if not (cmath.isfinite(cval.real) and cmath.isfinite(cval.imag)):
        return None
    return cval


def _numeric_spot_check(
    user_sym: sp.Expr,
    expected_sym: sp.Expr,
    num_points: int = 5,
    tol: float = 1e-6,
    max_attempts: int = 30,
) -> bool:
    free_syms = sorted(
        user_sym.free_symbols | expected_sym.free_symbols,
        key=lambda s: s.name,
    )
    if not free_syms:
        u_val = _eval_complex(user_sym, {})
        e_val = _eval_complex(expected_sym, {})
        if u_val is None or e_val is None:
            return False
        return abs(u_val - e_val) <= tol

    rng = random.Random(42)
    valid_points = 0
    for attempt in range(max_attempts):
        if valid_points >= num_points:
            break
        subs_map: dict[sp.Symbol, float] = {}
        for idx, sym in enumerate(free_syms):
            if (attempt + idx) % 2 == 0:
                subs_map[sym] = rng.uniform(0.5, 5.0)
            else:
                subs_map[sym] = rng.uniform(-5.0, -0.5)

        u_val = _eval_complex(user_sym, subs_map)
        e_val = _eval_complex(expected_sym, subs_map)
        if u_val is None or e_val is None:
            continue
        if abs(u_val - e_val) > tol:
            return False
        valid_points += 1

    return valid_points >= num_points


def grade_math_symbolic(
    user_expr: str,
    expected_expr: str,
    variables: list[str] | None = None,
) -> dict[str, Any]:
    """Safely parse and compare a user math expression against an expected SymPy expression."""
    user_sym: sp.Expr | None = None
    expected_sym: sp.Expr | None = None

    try:
        expected_sym = _safe_parse(expected_expr, variables=variables)
    except Exception as exc:
        return {
            "is_correct": False,
            "error": f"Failed to parse expected expression: {exc}",
            "normalized_user": str(user_expr),
            "normalized_expected": str(expected_expr),
        }

    try:
        user_sym = _safe_parse(user_expr, variables=variables)
    except Exception as exc:
        return {
            "is_correct": False,
            "error": f"Failed to parse user expression: {exc}",
            "normalized_user": str(user_expr),
            "normalized_expected": str(expected_sym),
        }

    is_correct = False
    diff = user_sym - expected_sym

    try:
        if diff == 0 or sp.expand(diff) == 0:
            is_correct = True
        else:
            simplified = sp.simplify(diff)
            if simplified == 0:
                is_correct = True
    except Exception:
        is_correct = False

    if not is_correct:
        is_correct = _numeric_spot_check(user_sym, expected_sym)

    return {
        "is_correct": bool(is_correct),
        "error": None,
        "normalized_user": str(user_sym),
        "normalized_expected": str(expected_sym),
    }
