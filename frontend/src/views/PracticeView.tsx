import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flag,
  Lightbulb,
  Play,
  RefreshCw,
  Send,
  Timer,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import { CodePreview } from '../components/CodePreview';
import { CopyButton } from '../components/CopyButton';
import { MarkdownMath } from '../components/MarkdownMath';
import { ModalDialog } from '../components/ModalDialog';
import type {
  AppMode,
  CodeGradingDetails,
  CodeRunResponse,
  DueQuestion,
  ErrorType,
  MathGradingDetails,
  QuestionRubricResponse,
  QuestionSourceResponse,
  ShortTheoryGradingDetails,
  Subject,
  SubmitResponse,
} from '../types';

interface PracticeViewProps {
  subjects: Subject[];
  selectedSubjectId: number | null;
  selectedNodeId: number | null;
  appMode: AppMode;
  onSelectSubject: (subjectId: number | null) => void;
  onClearNodeFilter: () => void;
  onSubjectsChanged: () => Promise<void>;
}

interface BlitzSummary {
  totalQuestions: number;
  answeredCount: number;
  score: number;
  netEloDelta: number;
  timePressureCount: number;
}

const ERROR_OPTIONS: Array<{ value: ErrorType; label: string }> = [
  { value: 'CONCEPTUAL_GAP', label: 'Conceptual Gap' },
  { value: 'CALCULATION_ERROR', label: 'Calculation Error' },
  { value: 'EDGE_CASE_MISSED', label: 'Edge Case Missed' },
  { value: 'TIME_PRESSURE', label: 'Time Pressure' },
];

const FSRS_BUTTONS: Array<{ rating: 1 | 2 | 3 | 4; label: string; style: string }> = [
  { rating: 1, label: 'Again', style: 'border-rose-300 dark:border-rose-700/80 text-rose-800 dark:text-rose-200 hover:bg-rose-50 dark:hover:bg-rose-950/50' },
  { rating: 2, label: 'Hard', style: 'border-amber-300 dark:border-amber-700/80 text-amber-900 dark:text-amber-200 hover:bg-amber-50 dark:hover:bg-amber-950/50' },
  { rating: 3, label: 'Good', style: 'border-emerald-300 dark:border-emerald-700/80 text-emerald-900 dark:text-emerald-200 hover:bg-emerald-50' },
  { rating: 4, label: 'Easy', style: 'border-sky-300 dark:border-sky-700/80 text-sky-900 dark:text-sky-200 hover:bg-sky-50 dark:hover:bg-sky-950/50' },
];

function isCodeDetails(d: SubmitResponse['grading_details']): d is CodeGradingDetails {
  return 'compiled' in d && 'results' in d;
}

function isMathDetails(d: SubmitResponse['grading_details']): d is MathGradingDetails {
  return 'normalized_user' in d && 'normalized_expected' in d;
}

function isTheoryDetails(
  d: SubmitResponse['grading_details']
): d is ShortTheoryGradingDetails {
  return 'rubric' in d && !('self_graded' in d);
}

function parseRubricSteps(rubric: string): string[] {
  const parts = rubric
    .split(/[;\n|]+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [rubric.trim()];
}

function formatMMSS(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function KeyCap({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-w-[18px] items-center justify-center rounded border border-[#D6D3CB] dark:border-[#3D3933] bg-[#F2F0EB] dark:bg-[#252320] px-1 py-0.5 font-mono text-[10px] font-medium leading-none text-[#57534E] dark:text-[#A39E93]">
      {children}
    </kbd>
  );
}

export function PracticeView({
  subjects,
  selectedSubjectId,
  selectedNodeId,
  appMode,
  onSelectSubject,
  onClearNodeFilter,
  onSubjectsChanged,
}: PracticeViewProps) {
  const [allDue, setAllDue] = useState<DueQuestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [skippedIds, setSkippedIds] = useState<Set<number>>(new Set());

  // Blitz sprint state
  const [blitzActive, setBlitzActive] = useState(false);
  const [blitzLoading, setBlitzLoading] = useState(false);
  const [blitzQueue, setBlitzQueue] = useState<DueQuestion[]>([]);
  const [blitzIndex, setBlitzIndex] = useState(0);
  const [blitzRemainingSec, setBlitzRemainingSec] = useState(900);
  const [blitzStats, setBlitzStats] = useState<BlitzSummary>({
    totalQuestions: 0,
    answeredCount: 0,
    score: 0,
    netEloDelta: 0,
    timePressureCount: 0,
  });
  const [blitzSummary, setBlitzSummary] = useState<BlitzSummary | null>(null);

  // Per-question state
  const [answer, setAnswer] = useState('');
  const [showHint, setShowHint] = useState(false);
  const [usedHint, setUsedHint] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<SubmitResponse | null>(null);
  const [selectedErrorType, setSelectedErrorType] = useState<ErrorType | ''>('');
  const [reflectionNote, setReflectionNote] = useState('');
  const [advancing, setAdvancing] = useState(false);

  // PROOF_CHECK rubric state
  const [rubricLoading, setRubricLoading] = useState(false);
  const [rubricData, setRubricData] = useState<QuestionRubricResponse | null>(null);
  const [checkedSteps, setCheckedSteps] = useState<Set<number>>(new Set());

  // Custom C/C++ stdin runner state
  const [runnerOpen, setRunnerOpen] = useState(false);
  const [customStdin, setCustomStdin] = useState('');
  const [runningCode, setRunningCode] = useState(false);
  const [runResult, setRunResult] = useState<CodeRunResponse | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  // Elapsed timer per card
  const [elapsedSec, setElapsedSec] = useState(0);
  const timerStartRef = useRef<number>(Date.now());

  // Source drawer
  const [sourceOpen, setSourceOpen] = useState(false);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceData, setSourceData] = useState<QuestionSourceResponse | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);

  // Refs to avoid stale closures in Blitz auto-submit
  const blitzQueueRef = useRef<DueQuestion[]>([]);
  const blitzIndexRef = useRef(0);
  const blitzStatsRef = useRef<BlitzSummary>(blitzStats);
  const resultRef = useRef<SubmitResponse | null>(null);
  const answerRef = useRef('');
  const autoSubmittingRef = useRef(false);

  useEffect(() => {
    blitzQueueRef.current = blitzQueue;
    blitzIndexRef.current = blitzIndex;
    blitzStatsRef.current = blitzStats;
    resultRef.current = result;
    answerRef.current = answer;
  }, [blitzQueue, blitzIndex, blitzStats, result, answer]);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const items = await api.getDueQuestions(selectedSubjectId, 50);
      setAllDue(items);
      setSkippedIds(new Set());
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load due questions');
    } finally {
      setLoading(false);
    }
  }, [selectedSubjectId]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const reviewQueue = useMemo(() => {
    return allDue.filter((q) => {
      if (skippedIds.has(q.id)) return false;
      if (selectedNodeId !== null && q.node_id !== selectedNodeId) return false;
      return true;
    });
  }, [allDue, selectedNodeId, skippedIds]);

  const currentQuestion = blitzActive
    ? blitzQueue[blitzIndex] ?? null
    : reviewQueue[0] ?? null;

  useEffect(() => {
    setAnswer('');
    setShowHint(false);
    setUsedHint(false);
    setResult(null);
    setSubmitError(null);
    setSelectedErrorType('');
    setReflectionNote('');
    setRubricData(null);
    setCheckedSteps(new Set());
    setRunResult(null);
    setRunError(null);
    timerStartRef.current = Date.now();
    setElapsedSec(0);
  }, [currentQuestion?.id, blitzActive, blitzIndex]);

  useEffect(() => {
    if (!currentQuestion || result) return;
    const interval = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - timerStartRef.current) / 1000));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [currentQuestion, result]);

  const finishBlitzOnTimeout = useCallback(async () => {
    if (autoSubmittingRef.current) return;
    autoSubmittingRef.current = true;
    const queue = blitzQueueRef.current;
    const startIdx = resultRef.current ? blitzIndexRef.current + 1 : blitzIndexRef.current;
    const remaining = queue.slice(startIdx);
    const stats: BlitzSummary = { ...blitzStatsRef.current };

    for (let i = 0; i < remaining.length; i++) {
      const q = remaining[i];
      const submittedAnswer = i === 0 && !resultRef.current ? answerRef.current : '';
      try {
        const res = await api.submitAnswer({
          question_id: q.id,
          answer: submittedAnswer,
          time_taken_sec: 0,
          used_hint: false,
          error_type: 'TIME_PRESSURE',
          rating_given: 1,
          is_correct: false,
        });
        stats.netEloDelta += res.elo.delta;
        stats.timePressureCount += 1;
      } catch {
        stats.timePressureCount += 1;
      }
    }

    setBlitzActive(false);
    setBlitzSummary(stats);
    autoSubmittingRef.current = false;
    await onSubjectsChanged();
    await loadQueue();
  }, [loadQueue, onSubjectsChanged]);

  // Blitz countdown timer
  useEffect(() => {
    if (!blitzActive) return;
    const interval = window.setInterval(() => {
      setBlitzRemainingSec((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          void finishBlitzOnTimeout();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [blitzActive, finishBlitzOnTimeout]);

  const handleStartBlitz = async () => {
    const targetSubjectId = selectedSubjectId ?? subjects[0]?.id ?? null;
    if (targetSubjectId === null) {
      setLoadError('Create a subject first to start a Blitz sprint.');
      return;
    }
    setBlitzLoading(true);
    setLoadError(null);
    setBlitzSummary(null);
    try {
      const data = await api.startBlitz(targetSubjectId, 10, 900);
      if (data.questions.length === 0) {
        setLoadError('No questions available in this subject for a Blitz sprint.');
        return;
      }
      autoSubmittingRef.current = false;
      setBlitzQueue(data.questions);
      setBlitzIndex(0);
      setBlitzRemainingSec(data.duration_sec);
      setBlitzStats({
        totalQuestions: data.questions.length,
        answeredCount: 0,
        score: 0,
        netEloDelta: 0,
        timePressureCount: 0,
      });
      setBlitzActive(true);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to start Blitz sprint');
    } finally {
      setBlitzLoading(false);
    }
  };

  const handleSubmit = useCallback(async () => {
    if (!currentQuestion || result || submitting) return;
    if (currentQuestion.q_type === 'PROOF_CHECK') {
      // For PROOF_CHECK, submit triggers Reveal Rubric if not yet revealed
      if (!rubricData) {
        setRubricLoading(true);
        setSubmitError(null);
        try {
          const data = await api.getQuestionRubric(currentQuestion.id);
          setRubricData(data);
        } catch (err) {
          setSubmitError(err instanceof Error ? err.message : 'Failed to load rubric');
        } finally {
          setRubricLoading(false);
        }
      }
      return;
    }
    if (!answer.trim()) {
      setSubmitError('Enter an answer before submitting.');
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await api.submitAnswer({
        question_id: currentQuestion.id,
        answer,
        time_taken_sec: elapsedSec,
        used_hint: usedHint,
      });
      setResult(res);
      if (blitzActive) {
        setBlitzStats((prev) => ({
          ...prev,
          answeredCount: prev.answeredCount + 1,
          score: prev.score + (res.is_correct ? 1 : 0),
          netEloDelta: prev.netEloDelta + res.elo.delta,
        }));
      }
      await onSubjectsChanged();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setSubmitting(false);
    }
  }, [
    answer,
    blitzActive,
    currentQuestion,
    elapsedSec,
    onSubjectsChanged,
    result,
    rubricData,
    submitting,
    usedHint,
  ]);

  const advanceAfterRating = useCallback(() => {
    if (!currentQuestion) return;
    if (blitzActive) {
      if (blitzIndex + 1 >= blitzQueue.length) {
        setBlitzActive(false);
        setBlitzSummary(blitzStatsRef.current);
        void loadQueue();
      } else {
        setBlitzIndex((prev) => prev + 1);
      }
    } else {
      setSkippedIds((prev) => {
        const next = new Set(prev);
        next.add(currentQuestion.id);
        return next;
      });
    }
  }, [blitzActive, blitzIndex, blitzQueue.length, currentQuestion, loadQueue]);

  const handleRateAndNext = useCallback(
    async (rating: 1 | 2 | 3 | 4) => {
      if (!currentQuestion || advancing) return;
      const trimmedNote = reflectionNote.trim() || null;

      // Self-graded PROOF_CHECK submission
      if (currentQuestion.q_type === 'PROOF_CHECK' && rubricData && !result) {
        setAdvancing(true);
        setSubmitError(null);
        try {
          const selfCorrect = rating >= 2;
          const res = await api.submitAnswer({
            question_id: currentQuestion.id,
            answer,
            time_taken_sec: elapsedSec,
            used_hint: usedHint,
            rating_given: rating,
            is_correct: selfCorrect,
            error_type: !selfCorrect && selectedErrorType ? selectedErrorType : null,
            reflection_note: trimmedNote,
          });
          if (blitzActive) {
            setBlitzStats((prev) => {
              const updated = {
                ...prev,
                answeredCount: prev.answeredCount + 1,
                score: prev.score + (res.is_correct ? 1 : 0),
                netEloDelta: prev.netEloDelta + res.elo.delta,
              };
              blitzStatsRef.current = updated;
              return updated;
            });
          }
          await onSubjectsChanged();
          advanceAfterRating();
        } catch (err) {
          setSubmitError(err instanceof Error ? err.message : 'Failed to save proof rating');
        } finally {
          setAdvancing(false);
        }
        return;
      }

      if (!result) return;
      setAdvancing(true);
      setSubmitError(null);
      try {
        const needsUpdate =
          rating !== result.rating_used ||
          (!result.is_correct && Boolean(selectedErrorType)) ||
          Boolean(trimmedNote);
        if (needsUpdate) {
          await api.submitAnswer({
            question_id: currentQuestion.id,
            answer,
            time_taken_sec: elapsedSec,
            used_hint: usedHint,
            error_type: !result.is_correct && selectedErrorType ? selectedErrorType : null,
            rating_given: rating,
            reflection_note: trimmedNote,
          });
        }
        advanceAfterRating();
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : 'Failed to save rating');
      } finally {
        setAdvancing(false);
      }
    },
    [
      advanceAfterRating,
      advancing,
      answer,
      blitzActive,
      currentQuestion,
      elapsedSec,
      onSubjectsChanged,
      reflectionNote,
      result,
      rubricData,
      selectedErrorType,
      usedHint,
    ]
  );

  const handleToggleSource = useCallback(async () => {
    if (!currentQuestion) return;
    if (sourceOpen) {
      setSourceOpen(false);
      return;
    }
    setSourceOpen(true);
    setSourceLoading(true);
    setSourceError(null);
    setSourceData(null);
    try {
      const src = await api.getQuestionSource(currentQuestion.id);
      setSourceData(src);
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : 'Failed to load source');
    } finally {
      setSourceLoading(false);
    }
  }, [currentQuestion, sourceOpen]);

  const handleRunCustomCode = async () => {
    if (!currentQuestion || !answer.trim()) {
      setRunError('Write some C or C++ code before running.');
      return;
    }
    setRunningCode(true);
    setRunError(null);
    setRunResult(null);
    try {
      const lang = currentQuestion.q_type === 'CODE_CPP' ? 'CPP' : 'C';
      const res = await api.runCustomCode({
        source_code: answer,
        language: lang,
        stdin_data: customStdin,
      });
      setRunResult(res);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Custom run failed');
    } finally {
      setRunningCode(false);
    }
  };

  // Global keyboard-first review shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!currentQuestion) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);

      // Ctrl+Enter / Cmd+Enter works everywhere (including code/textareas)
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (!result && !(currentQuestion.q_type === 'PROOF_CHECK' && rubricData)) {
          e.preventDefault();
          void handleSubmit();
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // Single-key shortcuts only when not typing in an editable control
      if (isEditable) return;

      const keyLower = e.key.toLowerCase();
      if (keyLower === 'h' && currentQuestion.hint_md) {
        e.preventDefault();
        setShowHint((prev) => !prev);
        setUsedHint(true);
        return;
      }
      if (keyLower === 's') {
        e.preventDefault();
        void handleToggleSource();
        return;
      }
      if (
        (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') &&
        (result || (currentQuestion.q_type === 'PROOF_CHECK' && rubricData))
      ) {
        e.preventDefault();
        void handleRateAndNext(Number(e.key) as 1 | 2 | 3 | 4);
        return;
      }
      if (
        e.key === 'Enter' &&
        !result &&
        !(currentQuestion.q_type === 'PROOF_CHECK' && rubricData)
      ) {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        void handleSubmit();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    currentQuestion,
    handleRateAndNext,
    handleSubmit,
    handleToggleSource,
    result,
    rubricData,
  ]);

  const handleCodeTabKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${answer.slice(0, start)}    ${answer.slice(end)}`;
      setAnswer(next);
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 4;
      });
    }
  };

  const handleSingleLineEnter = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.isComposing || e.keyCode === 229) return;
      if (!result) void handleSubmit();
    }
  };

  const canRate = Boolean(
    result || (currentQuestion?.q_type === 'PROOF_CHECK' && rubricData)
  );
  const rubricSteps = useMemo(
    () => (rubricData ? parseRubricSteps(rubricData.rubric) : []),
    [rubricData]
  );

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {/* Header & Filter Bar */}
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E7E5E0] dark:border-[#2E2B27] pb-5">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-[#78716C] dark:text-[#969084]">
            Active Recall
          </p>
          <h1 className="font-editorial mt-1 text-3xl font-semibold tracking-tight text-[#1C1917] dark:text-[#F2EFE9]">
            Practice &amp; Review
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!blitzActive ? (
            <>
              <select
                aria-label="Filter by subject"
                value={selectedSubjectId ?? ''}
                onChange={(e) => {
                  onClearNodeFilter();
                  onSelectSubject(e.target.value ? Number(e.target.value) : null);
                }}
                className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-1.5 text-sm text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
              >
                <option value="">All subjects</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>

              {selectedNodeId !== null ? (
                <button
                  type="button"
                  onClick={onClearNodeFilter}
                  className="inline-flex items-center gap-1 rounded-full border border-stone-300 dark:border-[#3D3933] bg-stone-100 dark:bg-[#252320] px-2.5 py-1 text-xs font-medium text-stone-800 dark:text-[#E5E0D7] hover:bg-stone-200 dark:hover:bg-[#2E2B27]"
                >
                  <span>Node #{selectedNodeId}</span>
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}

              <span className="rounded-full border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] px-2.5 py-1 font-mono text-xs text-[#57534E] dark:text-[#A39E93]">
                {reviewQueue.length} due
              </span>

              <button
                type="button"
                disabled={blitzLoading || subjects.length === 0}
                onClick={() => void handleStartBlitz()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/35 px-3 py-1.5 text-xs font-semibold text-amber-950 dark:text-amber-100 transition-colors hover:bg-amber-100 dark:hover:bg-amber-900/60 disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{blitzLoading ? 'Starting…' : '15-Min Blitz'}</span>
              </button>

              <button
                type="button"
                onClick={() => void loadQueue()}
                aria-label="Refresh due queue"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] text-[#57534E] dark:text-[#A39E93] hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          ) : (
            <div className="flex items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-sm font-semibold ${
                  blitzRemainingSec <= 60
                    ? 'border-rose-300 dark:border-rose-700/80 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200'
                    : 'border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/35 text-amber-950 dark:text-amber-100'
                }`}
              >
                <Timer className="h-4 w-4" aria-hidden="true" />
                {formatMMSS(blitzRemainingSec)}
              </span>
              <span className="font-mono text-xs text-[#57534E] dark:text-[#A39E93]">
                Card {Math.min(blitzIndex + 1, blitzQueue.length)} / {blitzQueue.length}
              </span>
              <button
                type="button"
                onClick={() => {
                  setBlitzActive(false);
                  setBlitzSummary(blitzStats);
                }}
                className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-2.5 py-1 text-xs font-medium text-[#57534E] dark:text-[#A39E93] hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
              >
                Exit Blitz
              </button>
            </div>
          )}
        </div>
      </section>

      {loadError ? (
        <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-800 dark:text-rose-200">{loadError}</p>
      ) : null}

      {/* Blitz Summary Card */}
      {blitzSummary && !blitzActive ? (
        <section className="rounded-xl border border-amber-300 dark:border-amber-700/80 bg-white dark:bg-[#1C1A18] p-6 sm:p-8">
          <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
            <Zap className="h-5 w-5" aria-hidden="true" />
            <h2 className="font-editorial text-2xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
              Blitz Sprint Complete
            </h2>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]">
                Score
              </p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                {blitzSummary.score} / {blitzSummary.totalQuestions}
              </p>
            </div>
            {appMode === 'CTF' ? (
              <div className="rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-4">
                <p className="text-[11px] font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]">
                  Net Elo Delta
                </p>
                <p
                  className={`mt-1 font-mono text-2xl font-semibold ${
                    blitzSummary.netEloDelta >= 0 ? 'text-emerald-800 dark:text-emerald-300' : 'text-rose-800 dark:text-rose-200'
                  }`}
                >
                  {blitzSummary.netEloDelta >= 0
                    ? `+${blitzSummary.netEloDelta}`
                    : blitzSummary.netEloDelta}
                </p>
              </div>
            ) : null}
            <div className="rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]">
                Time Pressure
              </p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                {blitzSummary.timePressureCount}
              </p>
            </div>
          </div>
          <div className="mt-6 flex justify-end">
            <button
              type="button"
              onClick={() => setBlitzSummary(null)}
              className="rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-4 py-2 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7]"
            >
              Return to Review Queue
            </button>
          </div>
        </section>
      ) : null}

      {loading && !blitzActive ? (
        <div className="rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] px-6 py-16 text-center text-sm text-[#78716C] dark:text-[#969084]">
          Loading review queue…
        </div>
      ) : !currentQuestion && !blitzSummary ? (
        <div className="rounded-xl border border-dashed border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-6 py-16 text-center">
          <CheckCircle2 className="mx-auto h-9 w-9 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
          <p className="font-editorial mt-3 text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
            All caught up
          </p>
          <p className="mt-1 text-sm text-[#57534E] dark:text-[#A39E93]">
            No due questions match the current filter. Ingest more questions in Bridge or launch
            a 15-Min Blitz sprint.
          </p>
        </div>
      ) : currentQuestion ? (
        <article className="space-y-6 rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-6 sm:p-8">
          {/* Question metadata */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F0EDE6] dark:border-[#2E2B27] pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[#F2F0EB] dark:bg-[#252320] px-2.5 py-0.5 text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                {currentQuestion.node_title}
              </span>
              <span className="rounded border border-[#E7E5E0] dark:border-[#2E2B27] px-2 py-0.5 font-mono text-[11px] font-medium text-[#57534E] dark:text-[#A39E93]">
                {currentQuestion.q_type}
              </span>
              {appMode === 'CTF' ? (
                <span className="rounded border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-900 dark:text-amber-200">
                  Elo {currentQuestion.elo_difficulty}
                </span>
              ) : null}
              {currentQuestion.is_leech ? (
                <span className="inline-flex items-center gap-1 rounded border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-rose-800 dark:text-rose-200">
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  Leech
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-3 text-xs text-[#78716C] dark:text-[#969084]">
              <span className="inline-flex items-center gap-1 font-mono">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {formatMMSS(elapsedSec)}
              </span>
              <button
                type="button"
                onClick={() => void handleToggleSource()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#D6D3CB] dark:border-[#3D3933] px-2.5 py-1 text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9] hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
              >
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Show Source</span>
                <KeyCap>S</KeyCap>
              </button>
            </div>
          </div>

          {/* CTF chain banner */}
          {appMode === 'CTF' &&
          (currentQuestion.chain_id || currentQuestion.requires_flag) ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/35 px-3.5 py-2 text-xs text-amber-950 dark:text-amber-100">
              <Flag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {currentQuestion.chain_id ? (
                <span>
                  Chain <strong className="font-mono">{currentQuestion.chain_id}</strong> ·
                  Step {currentQuestion.chain_step}
                </span>
              ) : null}
              {currentQuestion.requires_flag ? (
                <span>
                  · Requires prior flag:{' '}
                  <code className="rounded bg-amber-100 dark:bg-amber-900/45 px-1 py-0.5 font-mono">
                    {currentQuestion.requires_flag}
                  </code>
                </span>
              ) : null}
            </div>
          ) : null}

          {/* Prompt */}
          <MarkdownMath content={currentQuestion.prompt_md} />

          {/* Hint toggle */}
          {currentQuestion.hint_md ? (
            <div>
              <button
                type="button"
                onClick={() => {
                  setShowHint((prev) => !prev);
                  setUsedHint(true);
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#57534E] dark:text-[#A39E93] underline-offset-4 hover:text-[#1C1917] dark:hover:text-[#F2EFE9] hover:underline"
              >
                <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{showHint ? 'Hide Hint' : 'Show Hint'}</span>
                <KeyCap>H</KeyCap>
              </button>
              {showHint ? (
                <div className="mt-2 rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] px-4 py-3 text-sm text-[#44403C] dark:text-[#D4CFC5]">
                  <MarkdownMath content={currentQuestion.hint_md} />
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Input tailored by q_type */}
          <div className="space-y-4 pt-1">
            {currentQuestion.q_type === 'MCQ' ? (
              <fieldset className="space-y-2.5" disabled={Boolean(result)}>
                <legend className="sr-only">Choose an answer</legend>
                {(currentQuestion.options ?? []).map((opt, idx) => {
                  const value = String(idx);
                  const checked = answer === value;
                  return (
                    <label
                      key={idx}
                      className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 text-sm transition-colors ${
                        checked
                          ? 'border-[#1C1917] dark:border-[#F2EFE9] bg-[#FAF9F6] dark:bg-[#141312]'
                          : 'border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] hover:bg-[#FAF9F6] dark:hover:bg-[#252320]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="mcq-option"
                        value={value}
                        checked={checked}
                        onChange={() => setAnswer(value)}
                        className="mt-1 accent-[#1C1917] dark:accent-[#F2EFE9]"
                      />
                      <div className="min-w-0 flex-1">
                        <MarkdownMath content={opt} />
                      </div>
                    </label>
                  );
                })}
              </fieldset>
            ) : null}

            {currentQuestion.q_type === 'MATH_SYMBOLIC' ? (
              <div>
                <label
                  htmlFor="math-answer"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                >
                  Symbolic Expression (SymPy syntax, e.g., (x+1)^2 or x**2 + 2*x + 1)
                </label>
                <input
                  id="math-answer"
                  type="text"
                  disabled={Boolean(result)}
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  onKeyDown={handleSingleLineEnter}
                  placeholder="Enter expression…"
                  className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-[#FAF9F6] dark:bg-[#141312] px-4 py-3 font-mono text-sm text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:bg-white dark:focus:bg-[#1C1A18] focus:outline-none disabled:opacity-70"
                />
              </div>
            ) : null}

            {currentQuestion.q_type === 'CODE_C' || currentQuestion.q_type === 'CODE_CPP' ? (
              <div className="space-y-3">
                {currentQuestion.sample_test_cases &&
                currentQuestion.sample_test_cases.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]">
                      Sample Test Cases
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {currentQuestion.sample_test_cases.map((tc, i) => (
                        <div
                          key={i}
                          className="rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-2.5 font-mono text-xs"
                        >
                          <div className="text-[#78716C] dark:text-[#969084]">Input:</div>
                          <pre className="whitespace-pre-wrap text-[#1C1917] dark:text-[#F2EFE9]">
                            {tc.input || '(empty)'}
                          </pre>
                          <div className="mt-1.5 text-[#78716C] dark:text-[#969084]">Expected:</div>
                          <pre className="whitespace-pre-wrap text-[#1C1917] dark:text-[#F2EFE9]">
                            {tc.expected_output}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div>
                  <label
                    htmlFor="code-answer"
                    className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                  >
                    {currentQuestion.q_type === 'CODE_CPP' ? 'C++17 Source' : 'C11 Source'}
                  </label>
                  <textarea
                    id="code-answer"
                    disabled={Boolean(result)}
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    onKeyDown={handleCodeTabKey}
                    spellCheck={false}
                    placeholder={
                      currentQuestion.q_type === 'CODE_CPP'
                        ? '#include <iostream>\nint main() {\n    \n    return 0;\n}'
                        : '#include <stdio.h>\nint main(void) {\n    \n    return 0;\n}'
                    }
                    className="min-h-[200px] w-full resize-y rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] p-3.5 font-mono text-xs leading-relaxed text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none disabled:opacity-75"
                  />
                </div>

                <CodePreview
                  code={answer}
                  language={currentQuestion.q_type === 'CODE_CPP' ? 'CPP' : 'C'}
                />

                {/* Collapsible Custom Stdin Runner */}
                <div className="overflow-hidden rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312]">
                  <button
                    type="button"
                    aria-expanded={runnerOpen}
                    onClick={() => setRunnerOpen((prev) => !prev)}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9] hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Play className="h-3.5 w-3.5 text-[#57534E] dark:text-[#A39E93]" aria-hidden="true" />
                      Custom Input (Run)
                    </span>
                    {runnerOpen ? (
                      <ChevronUp className="h-3.5 w-3.5 text-[#78716C] dark:text-[#969084]" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 text-[#78716C] dark:text-[#969084]" aria-hidden="true" />
                    )}
                  </button>
                  {runnerOpen ? (
                    <div className="space-y-3 border-t border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-3.5">
                      <div>
                        <label
                          htmlFor="custom-stdin"
                          className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                        >
                          Custom stdin
                        </label>
                        <textarea
                          id="custom-stdin"
                          value={customStdin}
                          onChange={(e) => setCustomStdin(e.target.value)}
                          placeholder="Paste sample input here…"
                          className="min-h-[68px] w-full resize-y rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-[#FAF9F6] dark:bg-[#141312] p-2.5 font-mono text-xs text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                        />
                      </div>
                      <div className="flex items-center justify-end">
                        <button
                          type="button"
                          disabled={runningCode}
                          onClick={() => void handleRunCustomCode()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#1C1917] dark:border-[#F2EFE9] bg-white dark:bg-[#1C1A18] px-3 py-1.5 text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9] hover:bg-[#FAF9F6] dark:hover:bg-[#252320] disabled:opacity-50"
                        >
                          <Play className="h-3 w-3" aria-hidden="true" />
                          <span>{runningCode ? 'Compiling & Running…' : 'Run Code'}</span>
                        </button>
                      </div>

                      {runError ? (
                        <p className="rounded bg-rose-50 dark:bg-rose-950/40 px-2.5 py-1.5 text-xs text-rose-800 dark:text-rose-200">
                          {runError}
                        </p>
                      ) : null}

                      {runResult ? (
                        <div className="space-y-2 rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                runResult.compiled && runResult.status === 'OK'
                                  ? 'bg-emerald-100 dark:bg-emerald-900/45 text-emerald-900 dark:text-emerald-200'
                                  : 'bg-rose-100 dark:bg-rose-900/45 text-rose-900 dark:text-rose-200'
                              }`}
                            >
                              {!runResult.compiled ? 'COMPILE_ERROR' : runResult.status}
                            </span>
                            {runResult.compiled ? (
                              <span className="font-mono text-[11px] text-[#57534E] dark:text-[#A39E93]">
                                {runResult.runtime_ms} ms
                              </span>
                            ) : null}
                          </div>

                          {runResult.warnings.length > 0 ? (
                            <div className="rounded border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 p-2 text-amber-950 dark:text-amber-100">
                              <p className="mb-1 inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider">
                                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                Compiler Warnings (-Wall) · {runResult.warnings.length}
                              </p>
                              <ul className="space-y-0.5 font-mono text-[11px]">
                                {runResult.warnings.map((w, idx) => (
                                  <li key={idx} className="break-all">
                                    {w}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}

                          {!runResult.compiled ? (
                            <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px] text-rose-900 dark:text-rose-200">
                              {runResult.compile_error}
                            </pre>
                          ) : (
                            <>
                              <div>
                                <span className="text-[#78716C] dark:text-[#969084]">stdout:</span>
                                <pre className="mt-0.5 max-h-36 overflow-auto whitespace-pre-wrap rounded border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-2 font-mono text-[#1C1917] dark:text-[#F2EFE9]">
                                  {runResult.stdout || '(empty)'}
                                </pre>
                              </div>
                              {runResult.stderr ? (
                                <div>
                                  <span className="text-[#78716C] dark:text-[#969084]">stderr:</span>
                                  <pre className="mt-0.5 max-h-28 overflow-auto whitespace-pre-wrap rounded border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 p-2 font-mono text-rose-900 dark:text-rose-200">
                                    {runResult.stderr}
                                  </pre>
                                </div>
                              ) : null}
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {currentQuestion.q_type === 'SHORT_THEORY' ? (
              <div>
                <label
                  htmlFor="theory-answer"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                >
                  Written Response
                </label>
                <textarea
                  id="theory-answer"
                  disabled={Boolean(result)}
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  placeholder="Write a concise, precise answer covering all key distinctions…"
                  className="min-h-[120px] w-full resize-y rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] p-3.5 text-sm leading-relaxed text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none disabled:opacity-75"
                />
              </div>
            ) : null}

            {currentQuestion.q_type === 'PROOF_CHECK' ? (
              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="proof-answer"
                    className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                  >
                    Key Proof Steps / Counterexample Scratchpad
                  </label>
                  <textarea
                    id="proof-answer"
                    disabled={Boolean(rubricData)}
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    placeholder="Outline the key proof steps, lemmas, hypotheses used, or counterexample…"
                    className="min-h-[140px] w-full resize-y rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] p-3.5 text-sm leading-relaxed text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none disabled:opacity-75"
                  />
                </div>

                {!rubricData ? (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={rubricLoading}
                      onClick={() => void handleSubmit()}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-5 py-2.5 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7] disabled:opacity-50"
                    >
                      <span>{rubricLoading ? 'Loading Rubric…' : 'Reveal Rubric'}</span>
                      <KeyCap>Ctrl+↵</KeyCap>
                    </button>
                  </div>
                ) : (
                  <section className="space-y-4 rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-5">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#57534E] dark:text-[#A39E93]">
                        Self-Check Rubric Checklist
                      </h3>
                      <p className="mt-0.5 text-xs text-[#78716C] dark:text-[#969084]">
                        Tick every required step present in your proof, then rate honestly below.
                      </p>
                      <div className="mt-3 space-y-2">
                        {rubricSteps.map((step, idx) => {
                          const checked = checkedSteps.has(idx);
                          return (
                            <label
                              key={idx}
                              className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] px-3.5 py-2.5 text-sm text-[#1C1917] dark:text-[#F2EFE9]"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  setCheckedSteps((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(idx)) next.delete(idx);
                                    else next.add(idx);
                                    return next;
                                  });
                                }}
                                className="mt-1 accent-[#1C1917] dark:accent-[#F2EFE9]"
                              />
                              <span className={checked ? 'line-through opacity-70' : ''}>
                                {step}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div className="rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-4">
                      <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534E] dark:text-[#A39E93]">
                        Explanation
                      </h4>
                      <MarkdownMath content={rubricData.explanation_md} />
                    </div>

                    {currentQuestion.last_reflection_note ? (
                      <div className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-950 dark:text-amber-100">
                        <span className="font-semibold">Previous reflection:</span>{' '}
                        {currentQuestion.last_reflection_note}
                      </div>
                    ) : null}

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="proof-error-type"
                          className="mb-1 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                        >
                          Error Type (if missed)
                        </label>
                        <select
                          id="proof-error-type"
                          value={selectedErrorType}
                          onChange={(e) => setSelectedErrorType(e.target.value as ErrorType | '')}
                          className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                        >
                          <option value="">Unspecified</option>
                          {ERROR_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="proof-reflection"
                          className="mb-1 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                        >
                          Reflection Note (optional)
                        </label>
                        <input
                          id="proof-reflection"
                          type="text"
                          value={reflectionNote}
                          onChange={(e) => setReflectionNote(e.target.value)}
                          placeholder="e.g., missed compactness hypothesis"
                          className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                        />
                      </div>
                    </div>
                  </section>
                )}
              </div>
            ) : null}

            {currentQuestion.q_type === 'CTF_CHAIN_STEP' ? (
              <div>
                <label
                  htmlFor="flag-answer"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                >
                  Flag / Step Answer
                </label>
                <input
                  id="flag-answer"
                  type="text"
                  disabled={Boolean(result)}
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  onKeyDown={handleSingleLineEnter}
                  placeholder="CTF{...}"
                  className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-[#FAF9F6] dark:bg-[#141312] px-4 py-3 font-mono text-sm text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:bg-white dark:focus:bg-[#1C1A18] focus:outline-none disabled:opacity-70"
                />
              </div>
            ) : null}

            {submitError ? (
              <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                {submitError}
              </p>
            ) : null}

            {!result && currentQuestion.q_type !== 'PROOF_CHECK' ? (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmit()}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-5 py-2.5 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7] disabled:opacity-50"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  <span>{submitting ? 'Grading…' : 'Submit Answer'}</span>
                  <kbd className="rounded border border-stone-600 dark:border-stone-400 bg-stone-800 dark:bg-stone-200 px-1 py-0.5 font-mono text-[10px] text-stone-200 dark:text-stone-900">
                    {currentQuestion.q_type === 'CODE_C' ||
                    currentQuestion.q_type === 'CODE_CPP' ||
                    currentQuestion.q_type === 'SHORT_THEORY'
                      ? 'Ctrl+↵'
                      : '↵'}
                  </kbd>
                </button>
              </div>
            ) : null}
          </div>

          {/* Post-submit panel */}
          {result ? (
            <section className="space-y-5 border-t border-[#E7E5E0] dark:border-[#2E2B27] pt-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  {result.is_correct ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 dark:bg-emerald-900/45 px-3 py-1 text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Passed
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-100 dark:bg-rose-900/45 px-3 py-1 text-sm font-semibold text-rose-900 dark:text-rose-200">
                      <XCircle className="h-4 w-4" aria-hidden="true" />
                      Needs Review
                    </span>
                  )}

                  {appMode === 'CTF' ? (
                    <span
                      className={`rounded-md px-2 py-0.5 font-mono text-xs font-semibold ${
                        result.elo.delta >= 0
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                          : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
                      }`}
                    >
                      Elo {result.elo.delta >= 0 ? `+${result.elo.delta}` : result.elo.delta} →{' '}
                      {result.elo.new_elo}
                    </span>
                  ) : null}
                </div>

                {appMode === 'CTF' && result.unlocked_badges.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {result.unlocked_badges.map((code) => (
                      <span
                        key={code}
                        className="rounded-full bg-amber-100 dark:bg-amber-900/45 px-2.5 py-0.5 text-xs font-semibold text-amber-900 dark:text-amber-200"
                      >
                        Badge unlocked: {code}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              {/* Unlocked CTF flag */}
              {appMode === 'CTF' && result.is_correct && result.outputs_flag ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/35 px-4 py-3">
                  <div className="flex items-center gap-2 text-sm text-amber-950 dark:text-amber-100">
                    <Flag className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Flag unlocked:</span>
                    <code className="rounded bg-white dark:bg-[#1C1A18] px-2 py-0.5 font-mono font-semibold">
                      {result.outputs_flag}
                    </code>
                  </div>
                  <CopyButton text={result.outputs_flag} label="Copy Flag" />
                </div>
              ) : null}

              {/* Previous reflection note callout */}
              {currentQuestion.last_reflection_note ? (
                <div className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-950 dark:text-amber-100">
                  <span className="font-semibold">Previous reflection:</span>{' '}
                  {currentQuestion.last_reflection_note}
                </div>
              ) : null}

              {/* Math grading details */}
              {isMathDetails(result.grading_details) ? (
                <div className="rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-3.5 text-xs">
                  {result.grading_details.error ? (
                    <p className="text-rose-800 dark:text-rose-200">{result.grading_details.error}</p>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <span className="text-[#78716C] dark:text-[#969084]">Parsed yours: </span>
                        <code className="font-mono text-[#1C1917] dark:text-[#F2EFE9]">
                          {result.grading_details.normalized_user}
                        </code>
                      </div>
                      <div>
                        <span className="text-[#78716C] dark:text-[#969084]">Expected: </span>
                        <code className="font-mono text-[#1C1917] dark:text-[#F2EFE9]">
                          {result.grading_details.normalized_expected}
                        </code>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}

              {/* Short theory rubric */}
              {isTheoryDetails(result.grading_details) ? (
                <div className="space-y-1.5 rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-3.5 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-[#57534E] dark:text-[#A39E93]">
                    Rubric
                  </p>
                  <p className="text-[#1C1917] dark:text-[#F2EFE9]">{result.grading_details.rubric}</p>
                </div>
              ) : null}

              {/* Code grading details */}
              {isCodeDetails(result.grading_details) ? (
                <div className="space-y-2.5">
                  {result.grading_details.warnings &&
                  result.grading_details.warnings.length > 0 ? (
                    <div className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 p-3 text-xs text-amber-950 dark:text-amber-100">
                      <p className="mb-1 inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider">
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        Compiler Warnings (-Wall) · {result.grading_details.warnings.length}
                      </p>
                      <ul className="space-y-0.5 font-mono text-[11px]">
                        {result.grading_details.warnings.map((w, idx) => (
                          <li key={idx} className="break-all">
                            {w}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {!result.grading_details.compiled ? (
                    <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 p-3.5">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-900 dark:text-rose-200">
                        <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Compilation Error
                      </p>
                      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-xs text-rose-900 dark:text-rose-200">
                        {result.grading_details.compile_error}
                      </pre>
                    </div>
                  ) : (
                    <>
                      <p className="text-xs font-medium text-[#57534E] dark:text-[#A39E93]">
                        Test Cases: {result.grading_details.passed} /{' '}
                        {result.grading_details.total} passed
                      </p>
                      <div className="space-y-1.5">
                        {result.grading_details.results.map((tc) => (
                          <div
                            key={tc.case_index}
                            className="rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] px-3 py-2 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-mono font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                                Case #{tc.case_index + 1}{' '}
                                {tc.hidden ? (
                                  <span className="text-[#78716C] dark:text-[#969084]">(hidden)</span>
                                ) : null}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                  tc.status === 'PASS'
                                    ? 'bg-emerald-100 dark:bg-emerald-900/45 text-emerald-900 dark:text-emerald-200'
                                    : 'bg-rose-100 dark:bg-rose-900/45 text-rose-900 dark:text-rose-200'
                                }`}
                              >
                                {tc.status}
                              </span>
                            </div>
                            {!tc.hidden && tc.status !== 'PASS' ? (
                              <div className="mt-2 grid gap-2 border-t border-[#E7E5E0] dark:border-[#2E2B27] pt-2 font-mono sm:grid-cols-2">
                                <div>
                                  <span className="text-[#78716C] dark:text-[#969084]">Expected:</span>{' '}
                                  {tc.expected_output}
                                </div>
                                <div>
                                  <span className="text-[#78716C] dark:text-[#969084]">Actual:</span>{' '}
                                  {tc.actual_output || '(empty)'}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              ) : null}

              {/* Explanation */}
              <div className="rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#57534E] dark:text-[#A39E93]">
                  Explanation
                </h3>
                <MarkdownMath content={result.explanation_md} />
              </div>

              {/* Error type & post-mortem reflection note */}
              <div className="grid gap-3 sm:grid-cols-2">
                {!result.is_correct ? (
                  <div>
                    <label
                      htmlFor="error-type-select"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                    >
                      Tag Error Type (optional)
                    </label>
                    <select
                      id="error-type-select"
                      value={selectedErrorType}
                      onChange={(e) => setSelectedErrorType(e.target.value as ErrorType | '')}
                      className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                    >
                      <option value="">Unspecified</option>
                      {ERROR_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                <div className={result.is_correct ? 'sm:col-span-2' : ''}>
                  <label
                    htmlFor="reflection-note-input"
                    className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                  >
                    Reflection Note (optional)
                  </label>
                  <input
                    id="reflection-note-input"
                    type="text"
                    value={reflectionNote}
                    onChange={(e) => setReflectionNote(e.target.value)}
                    placeholder="e.g., forgot null terminator, missed compactness hypothesis"
                    className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm placeholder:text-[#A8A29E] dark:placeholder:text-[#6E6A61] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                  />
                </div>
              </div>
            </section>
          ) : null}

          {/* FSRS rating bar (post-submit or PROOF_CHECK rubric review) */}
          {canRate ? (
            <div className="space-y-2 border-t border-[#F0EDE6] dark:border-[#2E2B27] pt-4">
              <p className="text-xs font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]">
                Rate Recall &amp; Continue (FSRS)
              </p>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {FSRS_BUTTONS.map(({ rating, label, style }) => (
                  <button
                    key={rating}
                    type="button"
                    disabled={advancing}
                    onClick={() => void handleRateAndNext(rating)}
                    className={`inline-flex items-center justify-center gap-2 rounded-lg border bg-white dark:bg-[#1C1A18] px-3 py-2.5 text-sm font-medium transition-colors disabled:opacity-50 ${style}`}
                  >
                    <KeyCap>{String(rating)}</KeyCap>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </article>
      ) : null}

      {/* Show Source Drawer */}
      <ModalDialog
        open={sourceOpen}
        onClose={() => setSourceOpen(false)}
        variant="drawer"
        title={sourceData?.section_heading ?? 'Source Excerpt'}
        subtitle={
          sourceData
            ? `${sourceData.textbook_title} · ${sourceData.chapter_title}${
                sourceData.page_start != null
                  ? ` · pp. ${sourceData.page_start}${
                      sourceData.page_end && sourceData.page_end !== sourceData.page_start
                        ? `–${sourceData.page_end}`
                        : ''
                    }`
                  : ''
              }`
            : 'Grounded textbook excerpt'
        }
      >
        {sourceLoading ? (
          <p className="text-sm text-[#78716C] dark:text-[#969084]">Loading source excerpt…</p>
        ) : sourceError ? (
          <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
            {sourceError}
          </p>
        ) : sourceData ? (
          <MarkdownMath content={sourceData.markdown_text} />
        ) : null}
      </ModalDialog>
    </div>
  );
}
