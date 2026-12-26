import type {
  Badge,
  BlitzStartResponse,
  BridgeIngestResponse,
  BridgePromptResponse,
  CodeRunResponse,
  DueQuestion,
  ErrorAnalyticsResponse,
  ErrorType,
  ForecastDay,
  HealthResponse,
  HeatmapResponse,
  LeechItem,
  NodeType,
  QuestionRubricResponse,
  QuestionSourceResponse,
  RewriteLeechResponse,
  SkillTreeResponse,
  Subject,
  SubjectMode,
  SubmitResponse,
  TextbookParseResponse,
} from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const data = (await response.json()) as { detail?: unknown };
      if (typeof data.detail === 'string') {
        message = data.detail;
      } else if (data.detail) {
        message = JSON.stringify(data.detail);
      }
    } catch {
      const text = await response.text().catch(() => '');
      if (text) message = text;
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export const api = {
  health: () => request<HealthResponse>('/api/health'),

  listSubjects: () => request<Subject[]>('/api/subjects'),

  createSubject: (payload: { name: string; mode: SubjectMode }) =>
    request<Subject>('/api/subjects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSubjectPacing: (
    subjectId: number,
    payload: { exam_date?: string | null; daily_new_cap?: number }
  ) =>
    request<Subject>(`/api/subjects/${subjectId}/pacing`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  parseTextbook: (payload: {
    subject_id: number;
    title: string;
    file_path: string;
    page_ranges?: Array<[number, number]> | null;
  }) =>
    request<TextbookParseResponse>('/api/textbooks/parse', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSkillTree: (subjectId: number) =>
    request<SkillTreeResponse>(`/api/skill-tree/${subjectId}`),

  createSkillNode: (payload: {
    subject_id: number;
    slug: string;
    title: string;
    node_type: NodeType;
    pos_x: number;
    pos_y: number;
  }) =>
    request<{ id: number; slug: string; title: string }>('/api/skill-nodes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createNodeEdge: (payload: { prerequisite_id: number; target_id: number }) =>
    request<{ prerequisite_id: number; target_id: number }>('/api/node-edges', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getBridgePrompt: (chunkId: number) =>
    request<BridgePromptResponse>(`/api/bridge/prompt/${chunkId}`),

  ingestBridgeBatch: (payload: {
    subject_id: number;
    node_id: number;
    source_chunk_id: number;
    batch: string | Record<string, unknown>;
  }) =>
    request<BridgeIngestResponse>('/api/bridge/ingest', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getDueQuestions: (subjectId?: number | null, limit = 50) => {
    const params = new URLSearchParams();
    if (subjectId != null) params.set('subject_id', String(subjectId));
    params.set('limit', String(limit));
    return request<DueQuestion[]>(`/api/review/due?${params.toString()}`);
  },

  submitAnswer: (payload: {
    question_id: number;
    answer: string;
    time_taken_sec: number;
    used_hint: boolean;
    error_type?: ErrorType | null;
    rating_given?: number | null;
    reflection_note?: string | null;
    is_correct?: boolean | null;
  }) =>
    request<SubmitResponse>('/api/submit', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getQuestionSource: (questionId: number) =>
    request<QuestionSourceResponse>(`/api/questions/${questionId}/source`),

  getQuestionRubric: (questionId: number) =>
    request<QuestionRubricResponse>(`/api/questions/${questionId}/rubric`),

  getErrorAnalytics: (subjectId?: number | null) => {
    const qs = subjectId != null ? `?subject_id=${subjectId}` : '';
    return request<ErrorAnalyticsResponse>(`/api/analytics/errors${qs}`);
  },

  getForecast: (days = 7, subjectId?: number | null) => {
    const params = new URLSearchParams({ days: String(days) });
    if (subjectId != null) params.set('subject_id', String(subjectId));
    return request<ForecastDay[]>(`/api/analytics/forecast?${params.toString()}`);
  },

  getHeatmap: (days = 90, subjectId?: number | null) => {
    const params = new URLSearchParams({ days: String(days) });
    if (subjectId != null) params.set('subject_id', String(subjectId));
    return request<HeatmapResponse>(`/api/analytics/heatmap?${params.toString()}`);
  },

  listLeeches: (subjectId?: number | null) => {
    const qs = subjectId != null ? `?subject_id=${subjectId}` : '';
    return request<LeechItem[]>(`/api/leeches${qs}`);
  },

  getRewriteLeechPrompt: (questionId: number) =>
    request<RewriteLeechResponse>(`/api/bridge/rewrite-leech/${questionId}`),

  runCustomCode: (payload: {
    source_code: string;
    language: 'C' | 'CPP';
    stdin_data?: string;
  }) =>
    request<CodeRunResponse>('/api/code/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  startBlitz: (subjectId: number, count = 10, durationSec = 900) => {
    const params = new URLSearchParams({
      subject_id: String(subjectId),
      count: String(count),
      duration_sec: String(durationSec),
    });
    return request<BlitzStartResponse>(`/api/blitz/start?${params.toString()}`);
  },

  listBadges: () => request<Badge[]>('/api/badges'),
};
