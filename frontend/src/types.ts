export type SubjectMode = 'STEM' | 'THEORY';
export type NodeType = 'MODULE' | 'BOSS';
export type QuestionType =
  | 'MCQ'
  | 'MATH_SYMBOLIC'
  | 'CODE_C'
  | 'CODE_CPP'
  | 'SHORT_THEORY'
  | 'CTF_CHAIN_STEP'
  | 'PROOF_CHECK';

export type ErrorType =
  | 'CONCEPTUAL_GAP'
  | 'CALCULATION_ERROR'
  | 'EDGE_CASE_MISSED'
  | 'TIME_PRESSURE';

export type AppMode = 'CTF' | 'ZEN';
export type NavView = 'dashboard' | 'skill-tree' | 'bridge' | 'practice' | 'badges';

export interface HealthResponse {
  status: string;
  db_path: string;
}

export interface Subject {
  id: number;
  name: string;
  mode: SubjectMode;
  elo_rating: number;
  peak_elo: number;
  exam_date: string | null;
  daily_new_cap: number;
  created_at: string;
}

export interface TextbookParseResponse {
  textbook_id: number;
  chunks_saved: number;
  chunk_ids: number[];
}

export interface SkillNodeData extends Record<string, unknown> {
  label: string;
  slug: string;
  node_type: NodeType;
  is_unlocked: boolean;
  best_accuracy: number;
  first_try_clear: boolean;
}

export interface SkillFlowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: SkillNodeData;
}

export interface SkillFlowEdge {
  id: string;
  source: string;
  target: string;
}

export interface SkillTreeResponse {
  nodes: SkillFlowNode[];
  edges: SkillFlowEdge[];
}

export interface BridgePromptResponse {
  chunk_id: number;
  mode: SubjectMode;
  section_heading: string;
  prompt_text: string;
}

export interface BridgeIngestResponse {
  inserted_count: number;
  question_ids: number[];
}

export interface SampleTestCase {
  input: string;
  expected_output: string;
  hidden: boolean;
}

export interface DueQuestion {
  id: number;
  subject_id: number;
  node_id: number;
  node_title: string;
  source_chunk_id: number;
  q_type: QuestionType;
  elo_difficulty: number;
  prompt_md: string;
  options: string[] | null;
  sample_test_cases: SampleTestCase[] | null;
  hint_md: string | null;
  chain_id: string | null;
  chain_step: number;
  requires_flag: string | null;
  due_at?: string;
  reps?: number;
  lapses?: number;
  is_leech?: boolean;
  last_reflection_note?: string | null;
}

export interface CodeTestResult {
  case_index: number;
  status: 'PASS' | 'WRONG_ANSWER' | 'TIME_LIMIT_EXCEEDED' | 'RUNTIME_ERROR';
  hidden: boolean;
  input?: string;
  expected_output?: string;
  actual_output?: string;
  stderr?: string;
}

export interface CodeGradingDetails {
  compiled: boolean;
  passed: number;
  total: number;
  compile_error: string | null;
  warnings?: string[];
  results: CodeTestResult[];
}

export interface ProofGradingDetails {
  type: 'PROOF_CHECK';
  rubric: string;
  self_graded: boolean;
}

export interface MathGradingDetails {
  is_correct: boolean;
  error: string | null;
  normalized_user: string;
  normalized_expected: string;
}

export interface ShortTheoryGradingDetails {
  rubric: string;
  match_type?: string;
  matched_terms?: string[];
  missing_terms?: string[];
}

export interface EloUpdateInfo {
  old_elo: number;
  new_elo: number;
  delta: number;
  peak_elo: number;
}

export interface SubmitResponse {
  question_id: number;
  q_type: QuestionType;
  is_correct: boolean;
  grading_details:
    | CodeGradingDetails
    | MathGradingDetails
    | ShortTheoryGradingDetails
    | ProofGradingDetails
    | { type: string };
  explanation_md: string;
  outputs_flag: string | null;
  elo: EloUpdateInfo;
  unlocked_badges: string[];
  next_due_at: string;
  rating_used: number;
  is_leech?: boolean;
}

export interface QuestionSourceResponse {
  question_id: number;
  source_chunk_id: number;
  textbook_id: number;
  textbook_title: string;
  chapter_title: string;
  section_heading: string;
  page_start: number | null;
  page_end: number | null;
  markdown_text: string;
}

export interface ErrorAnalyticsResponse {
  subject_id: number | null;
  total_missed: number;
  breakdown: Record<string, number>;
}

export interface Badge {
  code: string;
  title: string;
  description: string;
  unlocked_at: string | null;
}

export interface CodeRunResponse {
  compiled: boolean;
  compile_error: string | null;
  warnings: string[];
  status: 'OK' | 'TIME_LIMIT_EXCEEDED' | 'RUNTIME_ERROR';
  stdout: string;
  stderr: string;
  runtime_ms: number;
}

export interface LeechItem {
  id: number;
  subject_id: number;
  subject_name: string;
  node_id: number;
  node_title: string;
  source_chunk_id: number;
  q_type: QuestionType;
  elo_difficulty: number;
  prompt_md: string;
  lapses: number;
  reps: number;
  due_at: string;
  is_leech: boolean;
}

export interface RewriteLeechResponse {
  question_id: number;
  mode: SubjectMode;
  section_heading: string;
  lapses: number;
  error_counts: Record<string, number>;
  reflection_notes: string[];
  prompt_text: string;
}

export interface BlitzStartResponse {
  subject_id: number;
  subject_elo: number;
  duration_sec: number;
  count: number;
  questions: DueQuestion[];
}

export interface ForecastDay {
  date: string;
  due_count: number;
}

export interface HeatmapDay {
  date: string;
  attempts: number;
  correct: number;
  accuracy: number;
}

export interface LapseHotspot {
  node_id: number;
  title: string;
  lapses: number;
}

export interface HeatmapResponse {
  days: number;
  subject_id: number | null;
  daily: HeatmapDay[];
  lapses_by_node: LapseHotspot[];
}

export interface QuestionRubricResponse {
  question_id: number;
  q_type: QuestionType;
  rubric: string;
  explanation_md: string;
}
