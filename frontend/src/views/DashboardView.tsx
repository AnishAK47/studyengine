import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  BookOpen,
  Download,
  Flame,
  GitFork,
  Plus,
  Save,
  TrendingUp,
} from 'lucide-react';
import { api } from '../api';
import { ModalDialog } from '../components/ModalDialog';
import type {
  AppMode,
  ErrorAnalyticsResponse,
  ErrorType,
  ForecastDay,
  HeatmapResponse,
  Subject,
  SubjectMode,
} from '../types';

interface DashboardViewProps {
  subjects: Subject[];
  appMode: AppMode;
  onSubjectsChanged: () => Promise<void>;
  onOpenSkillTree: (subjectId: number) => void;
  onOpenPractice: (subjectId: number) => void;
}

const ERROR_META: Array<{ key: ErrorType; label: string; color: string }> = [
  { key: 'CONCEPTUAL_GAP', label: 'Conceptual Gap', color: 'bg-amber-700' },
  { key: 'CALCULATION_ERROR', label: 'Calculation Error', color: 'bg-rose-700' },
  { key: 'EDGE_CASE_MISSED', label: 'Edge Case Missed', color: 'bg-indigo-700' },
  { key: 'TIME_PRESSURE', label: 'Time Pressure', color: 'bg-stone-600' },
];

function daysUntilExam(examDate: string | null | undefined): number | null {
  if (!examDate) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(examDate);
  if (!m) return null;
  const targetUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((targetUtc - todayUtc) / 86_400_000);
}

function heatmapCellColor(attempts: number): string {
  if (attempts <= 0) return 'bg-[#F0EDE6] dark:bg-[#252320]';
  if (attempts <= 2) return 'bg-emerald-200 dark:bg-emerald-900/60';
  if (attempts <= 5) return 'bg-emerald-400 dark:bg-emerald-700';
  if (attempts <= 9) return 'bg-emerald-600 dark:bg-emerald-500';
  return 'bg-emerald-800 dark:bg-emerald-400';
}

function formatShortDay(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
}

interface PacingDraft {
  exam_date: string;
  daily_new_cap: string;
}

export function DashboardView({
  subjects,
  appMode,
  onSubjectsChanged,
  onOpenSkillTree,
  onOpenPractice,
}: DashboardViewProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newMode, setNewMode] = useState<SubjectMode>('STEM');
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Subject pacing inline drafts
  const [pacingDrafts, setPacingDrafts] = useState<Record<number, PacingDraft>>({});
  const [savingPacingId, setSavingPacingId] = useState<number | null>(null);
  const [pacingMessage, setPacingMessage] = useState<{ id: number; text: string; ok: boolean } | null>(
    null
  );

  // Analytics state
  const [analyticsSubjectId, setAnalyticsSubjectId] = useState<number | null>(null);
  const [analytics, setAnalytics] = useState<ErrorAnalyticsResponse | null>(null);
  const [forecast, setForecast] = useState<ForecastDay[]>([]);
  const [heatmap, setHeatmap] = useState<HeatmapResponse | null>(null);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);

  useEffect(() => {
    setPacingDrafts((prev) => {
      const next: Record<number, PacingDraft> = {};
      for (const s of subjects) {
        next[s.id] = prev[s.id] ?? {
          exam_date: s.exam_date ?? '',
          daily_new_cap: String(s.daily_new_cap ?? 15),
        };
      }
      return next;
    });
  }, [subjects]);

  const loadAnalytics = useCallback(async (subjId: number | null) => {
    try {
      setAnalyticsError(null);
      const [errData, fcData, hmData] = await Promise.all([
        api.getErrorAnalytics(subjId),
        api.getForecast(7, subjId),
        api.getHeatmap(90, subjId),
      ]);
      setAnalytics(errData);
      setForecast(fcData);
      setHeatmap(hmData);
    } catch (err) {
      setAnalyticsError(err instanceof Error ? err.message : 'Failed to load analytics');
    }
  }, []);

  useEffect(() => {
    void loadAnalytics(analyticsSubjectId);
  }, [analyticsSubjectId, loadAnalytics]);

  const handleCreateSubject = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setFormError('Please enter a subject name.');
      return;
    }
    setCreating(true);
    setFormError(null);
    try {
      await api.createSubject({ name: trimmed, mode: newMode });
      setNewName('');
      setNewMode('STEM');
      setModalOpen(false);
      await onSubjectsChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create subject');
    } finally {
      setCreating(false);
    }
  };

  const handleSavePacing = async (subjectId: number) => {
    const draft = pacingDrafts[subjectId];
    if (!draft) return;
    const cap = Number(draft.daily_new_cap);
    if (!Number.isInteger(cap) || cap < 1) {
      setPacingMessage({ id: subjectId, text: 'Cap must be >= 1', ok: false });
      return;
    }
    setSavingPacingId(subjectId);
    setPacingMessage(null);
    try {
      await api.updateSubjectPacing(subjectId, {
        exam_date: draft.exam_date.trim() ? draft.exam_date.trim() : null,
        daily_new_cap: cap,
      });
      await onSubjectsChanged();
      setPacingMessage({ id: subjectId, text: 'Saved', ok: true });
      window.setTimeout(() => {
        setPacingMessage((curr) => (curr?.id === subjectId ? null : curr));
      }, 2000);
    } catch (err) {
      setPacingMessage({
        id: subjectId,
        text: err instanceof Error ? err.message : 'Failed',
        ok: false,
      });
    } finally {
      setSavingPacingId(null);
    }
  };

  const totalMissed = analytics?.total_missed ?? 0;
  const unspecifiedCount = analytics?.breakdown?.UNSPECIFIED ?? 0;
  const maxForecast = Math.max(1, ...forecast.map((d) => d.due_count));
  const csvHref =
    analyticsSubjectId != null
      ? `/api/export/csv?subject_id=${analyticsSubjectId}`
      : '/api/export/csv';

  return (
    <div className="space-y-10">
      {/* Header */}
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E7E5E0] dark:border-[#2E2B27] pb-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-[#78716C] dark:text-[#969084]">
            Overview
          </p>
          <h1 className="font-editorial mt-1 text-3xl font-semibold tracking-tight text-[#1C1917] dark:text-[#F2EFE9]">
            Study Dashboard
          </h1>
          <p className="mt-1.5 text-sm text-[#57534E] dark:text-[#A39E93]">
            {appMode === 'CTF'
              ? 'Track mastery across subjects, Elo ratings, exam pacing, and error patterns.'
              : 'Distraction-free view of your subjects, pacing, and conceptual error patterns.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/export/json"
            download="study_engine_backup.json"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9] transition-colors hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export JSON</span>
          </a>
          <a
            href={csvHref}
            download="study_engine_anki.csv"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9] transition-colors hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export Anki CSV</span>
          </a>
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setModalOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-4 py-2 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] transition-colors hover:bg-[#292524] dark:hover:bg-[#E5E0D7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C1917]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Subject</span>
          </button>
        </div>
      </section>

      {/* Subjects Grid */}
      <section aria-labelledby="subjects-heading">
        <div className="mb-4 flex items-center justify-between">
          <h2
            id="subjects-heading"
            className="font-editorial text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]"
          >
            Subjects
          </h2>
          <span className="text-xs text-[#78716C] dark:text-[#969084]">
            {subjects.length} {subjects.length === 1 ? 'subject' : 'subjects'}
          </span>
        </div>

        {subjects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-6 py-12 text-center">
            <BookOpen className="mx-auto h-8 w-8 text-[#A8A29E] dark:text-[#78716C]" aria-hidden="true" />
            <p className="font-editorial mt-3 text-lg font-medium text-[#1C1917] dark:text-[#F2EFE9]">
              No subjects yet
            </p>
            <p className="mt-1 text-sm text-[#57534E] dark:text-[#A39E93]">
              Create your first subject (e.g. Calculus, DSA in C++, or Constitutional Law).
            </p>
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="mt-5 inline-flex items-center gap-1.5 rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#F2EFE9] transition-colors hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Create Subject</span>
            </button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {subjects.map((subject) => {
              const draft = pacingDrafts[subject.id] ?? {
                exam_date: subject.exam_date ?? '',
                daily_new_cap: String(subject.daily_new_cap ?? 15),
              };
              const daysLeft = daysUntilExam(subject.exam_date);
              const isCrunch = daysLeft !== null && daysLeft >= 0 && daysLeft <= 14;
              const msg = pacingMessage?.id === subject.id ? pacingMessage : null;

              return (
                <article
                  key={subject.id}
                  className="flex flex-col justify-between rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-5 transition-shadow hover:shadow-sm"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="font-editorial text-lg font-semibold leading-snug text-[#1C1917] dark:text-[#F2EFE9]">
                        {subject.name}
                      </h3>
                      <span
                        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide ${
                          subject.mode === 'STEM'
                            ? 'border-stone-300 dark:border-[#3D3933] bg-stone-100 dark:bg-[#252320] text-stone-800 dark:text-[#E5E0D7]'
                            : 'border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 text-amber-900 dark:text-amber-200'
                        }`}
                      >
                        {subject.mode}
                      </span>
                    </div>

                    {isCrunch ? (
                      <div className="mt-2.5 inline-flex items-center gap-1 rounded-full border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-2.5 py-0.5 text-[11px] font-semibold text-rose-800 dark:text-rose-200">
                        <Flame className="h-3 w-3" aria-hidden="true" />
                        <span>
                          Exam Crunch Active · {daysLeft === 0 ? 'Today' : `${daysLeft}d`}
                        </span>
                      </div>
                    ) : null}

                    {appMode === 'CTF' ? (
                      <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-[#F0EDE6] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-3">
                        <div>
                          <p className="text-[11px] font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]">
                            Current Elo
                          </p>
                          <p className="mt-0.5 font-mono text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                            {subject.elo_rating}
                          </p>
                        </div>
                        <div>
                          <p className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]">
                            <TrendingUp className="h-3 w-3" aria-hidden="true" />
                            Peak Elo
                          </p>
                          <p className="mt-0.5 font-mono text-xl font-semibold text-[#57534E] dark:text-[#A39E93]">
                            {subject.peak_elo}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    {/* Inline Pacing Controls */}
                    <div className="mt-4 rounded-lg border border-[#F0EDE6] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-3">
                      <div className="grid grid-cols-[1fr_72px] gap-2">
                        <div>
                          <label
                            htmlFor={`exam-date-${subject.id}`}
                            className="mb-1 block text-[10px] font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                          >
                            Exam Date
                          </label>
                          <input
                            id={`exam-date-${subject.id}`}
                            type="date"
                            value={draft.exam_date}
                            onChange={(e) =>
                              setPacingDrafts((prev) => ({
                                ...prev,
                                [subject.id]: { ...draft, exam_date: e.target.value },
                              }))
                            }
                            className="w-full rounded border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-2 py-1 text-xs text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`daily-cap-${subject.id}`}
                            className="mb-1 block text-[10px] font-medium uppercase tracking-wider text-[#78716C] dark:text-[#969084]"
                          >
                            New/Day
                          </label>
                          <input
                            id={`daily-cap-${subject.id}`}
                            type="number"
                            min={1}
                            max={500}
                            value={draft.daily_new_cap}
                            onChange={(e) =>
                              setPacingDrafts((prev) => ({
                                ...prev,
                                [subject.id]: { ...draft, daily_new_cap: e.target.value },
                              }))
                            }
                            className="w-full rounded border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-2 py-1 font-mono text-xs text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                          />
                        </div>
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        <span
                          className={`text-[11px] ${
                            msg ? (msg.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-300') : 'text-transparent'
                          }`}
                        >
                          {msg?.text ?? '.'}
                        </span>
                        <button
                          type="button"
                          disabled={savingPacingId === subject.id}
                          onClick={() => void handleSavePacing(subject.id)}
                          className="inline-flex items-center gap-1 rounded border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-2 py-0.5 text-[11px] font-medium text-[#1C1917] dark:text-[#F2EFE9] hover:bg-[#F2F0EB] dark:hover:bg-[#252320] disabled:opacity-50"
                        >
                          <Save className="h-3 w-3" aria-hidden="true" />
                          <span>{savingPacingId === subject.id ? 'Saving…' : 'Save'}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center gap-2 border-t border-[#F0EDE6] dark:border-[#2E2B27] pt-4">
                    <button
                      type="button"
                      onClick={() => onOpenPractice(subject.id)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-3 py-2 text-xs font-medium text-[#FAF9F6] dark:text-[#141312] transition-colors hover:bg-[#292524] dark:hover:bg-[#E5E0D7]"
                    >
                      <span>Practice</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenSkillTree(subject.id)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9] transition-colors hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
                    >
                      <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Skill Tree</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Analytics Filter Row */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E7E5E0] dark:border-[#2E2B27] pb-3">
          <h2 className="font-editorial text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
            Study Analytics
          </h2>
          <div className="flex items-center gap-2.5">
            <label htmlFor="error-subject-filter" className="text-xs font-medium text-[#57534E] dark:text-[#A39E93]">
              Scope
            </label>
            <select
              id="error-subject-filter"
              value={analyticsSubjectId ?? ''}
              onChange={(e) =>
                setAnalyticsSubjectId(e.target.value ? Number(e.target.value) : null)
              }
              className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-1.5 text-sm text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
            >
              <option value="">All subjects</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {analyticsError ? (
          <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
            {analyticsError}
          </p>
        ) : (
          <>
            {/* 7-Day Review Forecast + Error Taxonomy */}
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-6">
                <h3 className="font-editorial text-lg font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                  7-Day Review Forecast
                </h3>
                <p className="mt-0.5 text-xs text-[#57534E] dark:text-[#A39E93]">
                  Due FSRS cards scheduled over the next week (overdue cards grouped in today).
                </p>
                <div className="mt-6 grid grid-cols-7 items-end gap-2">
                  {forecast.map((day, i) => {
                    const heightPct = Math.round((day.due_count / maxForecast) * 100);
                    return (
                      <div key={day.date} className="flex flex-col items-center gap-1.5">
                        <span className="font-mono text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                          {day.due_count}
                        </span>
                        <div className="flex h-28 w-full items-end rounded-md bg-[#F2F0EB] dark:bg-[#252320] p-1">
                          <div
                            className={`w-full rounded-sm transition-all duration-300 ${
                              i === 0 ? 'bg-[#1C1917] dark:bg-[#F2EFE9]' : 'bg-stone-500 dark:bg-stone-400'
                            }`}
                            style={{
                              height: day.due_count > 0 ? `${Math.max(10, heightPct)}%` : '0%',
                            }}
                            title={`${day.date}: ${day.due_count} due`}
                          />
                        </div>
                        <span className="text-[10px] font-medium text-[#78716C] dark:text-[#969084]">
                          {i === 0 ? 'Today' : formatShortDay(day.date)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-6">
                <div className="flex items-baseline justify-between">
                  <h3 className="font-editorial text-lg font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                    Error Taxonomy
                  </h3>
                  <span className="font-mono text-xs text-[#57534E] dark:text-[#A39E93]">
                    {totalMissed} missed
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-[#57534E] dark:text-[#A39E93]">
                  Breakdown of missed attempts by mistake category.
                </p>
                <div className="mt-5 space-y-3.5">
                  {ERROR_META.map(({ key, label, color }) => {
                    const count = analytics?.breakdown?.[key] ?? 0;
                    const pct = totalMissed > 0 ? Math.round((count / totalMissed) * 100) : 0;
                    return (
                      <div key={key} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium text-[#1C1917] dark:text-[#F2EFE9]">{label}</span>
                          <span className="font-mono text-xs text-[#57534E] dark:text-[#A39E93]">
                            {count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-[#F2F0EB] dark:bg-[#252320]">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${color}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  {unspecifiedCount > 0 ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-sm">
                        <span className="font-medium text-[#57534E] dark:text-[#A39E93]">Unspecified</span>
                        <span className="font-mono text-xs text-[#78716C] dark:text-[#969084]">
                          {unspecifiedCount} (
                          {Math.round((unspecifiedCount / totalMissed) * 100)}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#F2F0EB] dark:bg-[#252320]">
                        <div
                          className="h-full rounded-full bg-stone-400 transition-all duration-300"
                          style={{
                            width: `${Math.round((unspecifiedCount / totalMissed) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            {/* 90-Day Activity Heatmap & Lapse Hotspots */}
            <div className="grid gap-6 lg:grid-cols-[1fr_290px]">
              <div className="rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-editorial text-lg font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                      90-Day Activity Heatmap
                    </h3>
                    <p className="mt-0.5 text-xs text-[#57534E] dark:text-[#A39E93]">
                      Daily study attempts and accuracy over the last 90 days.
                    </p>
                  </div>
                  <div className="flex items-center gap-1 text-[10px] text-[#78716C] dark:text-[#969084]">
                    <span>Less</span>
                    <span className="h-2.5 w-2.5 rounded-xs bg-[#F0EDE6] dark:bg-[#252320]" />
                    <span className="h-2.5 w-2.5 rounded-xs bg-emerald-200 dark:bg-emerald-900/60" />
                    <span className="h-2.5 w-2.5 rounded-xs bg-emerald-400 dark:bg-emerald-700" />
                    <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-500" />
                    <span className="h-2.5 w-2.5 rounded-xs bg-emerald-800 dark:bg-emerald-400" />
                    <span>More</span>
                  </div>
                </div>
                <div className="mt-5 overflow-x-auto pb-1">
                  <div className="inline-grid grid-flow-col grid-rows-7 gap-1">
                    {(heatmap?.daily ?? []).map((cell) => (
                      <div
                        key={cell.date}
                        title={`${cell.date} · ${cell.attempts} attempt${
                          cell.attempts === 1 ? '' : 's'
                        }${
                          cell.attempts > 0
                            ? ` · ${Math.round(cell.accuracy * 100)}% accuracy`
                            : ''
                        }`}
                        className={`h-3.5 w-3.5 rounded-xs transition-colors ${heatmapCellColor(
                          cell.attempts
                        )}`}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-6">
                <h3 className="font-editorial text-lg font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                  Lapse Hotspots
                </h3>
                <p className="mt-0.5 text-xs text-[#57534E] dark:text-[#A39E93]">
                  Top decaying skill nodes by total FSRS lapses.
                </p>
                {heatmap && heatmap.lapses_by_node.length > 0 ? (
                  <ul className="mt-4 space-y-2.5">
                    {heatmap.lapses_by_node.slice(0, 6).map((item) => (
                      <li
                        key={item.node_id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#F0EDE6] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] px-3 py-2 text-sm"
                      >
                        <span className="truncate font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                          {item.title}
                        </span>
                        <span className="shrink-0 rounded bg-rose-100 dark:bg-rose-900/45 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-rose-800 dark:text-rose-200">
                          {item.lapses}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-4 text-xs text-[#78716C] dark:text-[#969084]">No lapses recorded yet.</p>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      {/* Create Subject Modal */}
      <ModalDialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="New Subject"
        subtitle="Add a STEM or theory-focused subject to start building its skill tree."
      >
        <form onSubmit={handleCreateSubject} className="space-y-4">
          <div>
            <label
              htmlFor="subject-name-input"
              className="mb-1.5 block text-sm font-medium text-[#1C1917] dark:text-[#F2EFE9]"
            >
              Subject Name
            </label>
            <input
              id="subject-name-input"
              type="text"
              autoFocus
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g., DSA (C++), Calculus, Constitutional Law"
              className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3.5 py-2 text-sm text-[#1C1917] dark:text-[#F2EFE9] placeholder:text-[#A8A29E] dark:placeholder:text-[#6E6A61] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
            />
          </div>

          <fieldset>
            <legend className="mb-1.5 block text-sm font-medium text-[#1C1917] dark:text-[#F2EFE9]">
              Subject Mode
            </legend>
            <div className="grid grid-cols-2 gap-3">
              {(['STEM', 'THEORY'] as const).map((m) => (
                <label
                  key={m}
                  className={`flex cursor-pointer items-center justify-between rounded-lg border px-3.5 py-2.5 text-sm transition-colors ${
                    newMode === m
                      ? 'border-[#1C1917] dark:border-[#F2EFE9] bg-[#FAF9F6] dark:bg-[#141312] font-medium text-[#1C1917] dark:text-[#F2EFE9]'
                      : 'border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] text-[#57534E] dark:text-[#A39E93] hover:bg-[#FAF9F6] dark:hover:bg-[#252320]'
                  }`}
                >
                  <span>{m}</span>
                  <input
                    type="radio"
                    name="subject-mode"
                    value={m}
                    checked={newMode === m}
                    onChange={() => setNewMode(m)}
                    className="accent-[#1C1917] dark:accent-[#F2EFE9]"
                  />
                </label>
              ))}
            </div>
          </fieldset>

          {formError ? (
            <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
              {formError}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#F2EFE9] hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-4 py-2 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7] disabled:opacity-50"
            >
              {creating ? 'Creating…' : 'Create Subject'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
