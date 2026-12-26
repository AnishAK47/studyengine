from typing import List, Literal, Optional
from pydantic import BaseModel, Field

class CodeTestCase(BaseModel):
    input: str = ""
    expected_output: str
    hidden: bool = True

class GeneratedQuestion(BaseModel):
    q_type: Literal["MCQ", "MATH_SYMBOLIC", "CODE_C", "CODE_CPP", "SHORT_THEORY", "CTF_CHAIN_STEP", "PROOF_CHECK"]
    elo_difficulty: int = Field(ge=800, le=2400)
    prompt_md: str
    options: Optional[List[str]] = None
    answer_key: str
    test_cases: Optional[List[CodeTestCase]] = None
    explanation_md: str
    hint_md: Optional[str] = None
    chain_id: Optional[str] = None
    chain_step: int = 1
    requires_flag: Optional[str] = None
    outputs_flag: Optional[str] = None

class IngestionBatch(BaseModel):
    section_heading: str
    mode: Literal["STEM", "THEORY"]
    questions: List[GeneratedQuestion]
