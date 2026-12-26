import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  RefreshCw,
  Sparkles,
  Upload,
} from 'lucide-react';
import { api } from '../api';
import { CopyButton } from '../components/CopyButton';
import type {
  BridgeIngestResponse,
  BridgePromptResponse,
  LeechItem,
  RewriteLeechResponse,
  SkillFlowNode,
  Subject,
  TextbookParseResponse,
} from '../types';

interface BridgeViewProps {
  subjects: Subject[];
}

function parsePageRanges(raw: string): Array<[number, number]> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const ranges: Array<[number, number]> = [];
  for (const part of parts) {
    const match = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (match) {
      const start = Number(match[1]);
      const end = Number(match[2]);
      if (end < start) {
        throw new Error(`Invalid page range "${part}": end must be >= start.`);
      }
      ranges.push([start, end]);
    } else if (/^\d+$/.test(part)) {
      const page = Number(part);
      ranges.push([page, page]);
    } else {
      throw new Error(
        `Invalid page range "${part}". Use 0-based format like "0-10, 15-20".`
      );
    }
  }
  return ranges;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const previousFocus = document.activeElement as HTMLElement | null;
    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } finally {
      field.remove();
      previousFocus?.focus?.({ preventScroll: true });
    }
  }
}

export function BridgeView({ subjects }: BridgeViewProps) {
  const [activeTab, setActiveTab] = useState<'bridge' | 'leeches'>('bridge');

  // Step 1: Parse local PDF
  const [pdfSubjectId, setPdfSubjectId] = useState<string>('');
  const [pdfTitle, setPdfTitle] = useState('');
  const [pdfPath, setPdfPath] = useState('D:\\textbooks\\');
  const [pageRangesText, setPageRangesText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseResult, setParseResult] = useState<TextbookParseResponse | null>(null);

  // Step 2a: Fetch prompt
  const [chunkIdInput, setChunkIdInput] = useState('');
  const [loadingPrompt, setLoadingPrompt] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [promptData, setPromptData] = useState<BridgePromptResponse | null>(null);

  // Step 2b: Ingest raw JSON batch
  const [ingestSubjectId, setIngestSubjectId] = useState<string>('');
  const [skillNodes, setSkillNodes] = useState<SkillFlowNode[]>([]);
  const [ingestNodeId, setIngestNodeId] = useState<string>('');
  const [ingestChunkId, setIngestChunkId] = useState('');
  const [rawBatchJson, setRawBatchJson] = useState('');
  const [ingesting, setIngesting] = useState(false);
  const [ingestError, setIngestError] = useState<string | null>(null);
  const [ingestResult, setIngestResult] = useState<BridgeIngestResponse | null>(null);

  // Leeches state
  const [leechSubjectFilter, setLeechSubjectFilter] = useState<number | null>(null);
  const [leeches, setLeeches] = useState<LeechItem[]>([]);
  const [loadingLeeches, setLoadingLeeches] = useState(false);
  const [leechError, setLeechError] = useState<string | null>(null);
  const [copiedLeechId, setCopiedLeechId] = useState<number | null>(null);
  const [copyStatusText, setCopyStatusText] = useState('');
  const [rewritePreview, setRewritePreview] = useState<RewriteLeechResponse | null>(null);

  useEffect(() => {
    if (!pdfSubjectId && subjects.length > 0) {
      setPdfSubjectId(String(subjects[0].id));
    }
    if (!ingestSubjectId && subjects.length > 0) {
      setIngestSubjectId(String(subjects[0].id));
    }
  }, [subjects, pdfSubjectId, ingestSubjectId]);

  useEffect(() => {
    if (!ingestSubjectId) {
      setSkillNodes([]);
      setIngestNodeId('');
      return;
    }
    let cancelled = false;
    api
      .getSkillTree(Number(ingestSubjectId))
      .then((tree) => {
        if (cancelled) return;
        setSkillNodes(tree.nodes);
        if (tree.nodes.length > 0) {
          setIngestNodeId((prev) =>
            tree.nodes.some((n) => n.id === prev) ? prev : tree.nodes[0].id
          );
        } else {
          setIngestNodeId('');
        }
      })
      .catch(() => {
        if (!cancelled) setSkillNodes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [ingestSubjectId]);

  const loadLeeches = useCallback(async (subjId: number | null) => {
    setLoadingLeeches(true);
    setLeechError(null);
    try {
      const data = await api.listLeeches(subjId);
      setLeeches(data);
    } catch (err) {
      setLeechError(err instanceof Error ? err.message : 'Failed to load leeches');
    } finally {
      setLoadingLeeches(false);
    }
  }, []);

  useEffect(() => {
    void loadLeeches(leechSubjectFilter);
  }, [leechSubjectFilter, loadLeeches]);

  const handleParsePdf = async (e: FormEvent) => {
    e.preventDefault();
    if (!pdfSubjectId) {
      setParseError('Select a subject first.');
      return;
    }
    setParsing(true);
    setParseError(null);
    setParseResult(null);
    try {
      const page_ranges = parsePageRanges(pageRangesText);
      const res = await api.parseTextbook({
        subject_id: Number(pdfSubjectId),
        title: pdfTitle.trim(),
        file_path: pdfPath.trim(),
        page_ranges,
      });
      setParseResult(res);
      if (res.chunk_ids.length > 0) {
        const firstId = String(res.chunk_ids[0]);
        setChunkIdInput(firstId);
        setIngestChunkId(firstId);
        setIngestSubjectId(pdfSubjectId);
      }
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'PDF parsing failed');
    } finally {
      setParsing(false);
    }
  };

  const fetchPromptById = async (idStr: string) => {
    const id = Number(idStr);
    if (!idStr.trim() || !Number.isInteger(id) || id <= 0) {
      setPromptError('Enter a valid positive chunk ID.');
      return;
    }
    setLoadingPrompt(true);
    setPromptError(null);
    setPromptData(null);
    try {
      const data = await api.getBridgePrompt(id);
      setPromptData(data);
      setIngestChunkId(String(data.chunk_id));
    } catch (err) {
      setPromptError(err instanceof Error ? err.message : 'Failed to load prompt');
    } finally {
      setLoadingPrompt(false);
    }
  };

  const handleIngest = async (e: FormEvent) => {
    e.preventDefault();
    if (!ingestSubjectId || !ingestNodeId || !ingestChunkId) {
      setIngestError('Select a subject, skill node, and source chunk ID.');
      return;
    }
    if (!rawBatchJson.trim()) {
      setIngestError('Paste the generated JSON batch before ingesting.');
      return;
    }
    setIngesting(true);
    setIngestError(null);
    setIngestResult(null);
    try {
      const res = await api.ingestBridgeBatch({
        subject_id: Number(ingestSubjectId),
        node_id: Number(ingestNodeId),
        source_chunk_id: Number(ingestChunkId),
        batch: rawBatchJson,
      });
      setIngestResult(res);
      setRawBatchJson('');
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : 'Ingestion failed');
    } finally {
      setIngesting(false);
    }
  };

  const handleCopyRewritePrompt = async (item: LeechItem) => {
    setLeechError(null);
    setCopyStatusText('');
    try {
      const rw = await api.getRewriteLeechPrompt(item.id);
      setRewritePreview(rw);
      const ok = await copyTextToClipboard(rw.prompt_text);
      setCopiedLeechId(item.id);
      setCopyStatusText(ok ? 'Rewrite prompt copied' : 'Loaded rewrite prompt (copy failed)');
      window.setTimeout(() => {
        setCopiedLeechId((prev) => (prev === item.id ? null : prev));
      }, 2200);
    } catch (err) {
      setLeechError(err instanceof Error ? err.message : 'Failed to fetch rewrite prompt');
    }
  };

  return (
    <div className="space-y-8">
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E7E5E0] dark:border-[#2E2B27] pb-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-[#78716C] dark:text-[#969084]">
            Content Pipeline
          </p>
          <h1 className="font-editorial mt-1 text-3xl font-semibold tracking-tight text-[#1C1917] dark:text-[#F2EFE9]">
            Bridge &amp; Ingest
          </h1>
          <p className="mt-1.5 text-sm text-[#57534E] dark:text-[#A39E93]">
            Parse local textbooks from{' '}
            <code className="rounded bg-[#F2F0EB] dark:bg-[#252320] px-1.5 py-0.5 font-mono text-xs">
              D:\textbooks\
            </code>
            , copy grounded prompts, or rewrite stubborn leech cards.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Bridge sections"
          className="inline-flex rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'bridge'}
            onClick={() => setActiveTab('bridge')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === 'bridge'
                ? 'bg-[#1C1917] dark:bg-[#F2EFE9] text-[#FAF9F6] dark:text-[#141312]'
                : 'text-[#57534E] dark:text-[#A39E93] hover:text-[#1C1917] dark:hover:text-[#F2EFE9]'
            }`}
          >
            PDF &amp; Prompt Bridge
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'leeches'}
            onClick={() => setActiveTab('leeches')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === 'leeches'
                ? 'bg-[#1C1917] dark:bg-[#F2EFE9] text-[#FAF9F6] dark:text-[#141312]'
                : 'text-[#57534E] dark:text-[#A39E93] hover:text-[#1C1917] dark:hover:text-[#F2EFE9]'
            }`}
          >
            <span>Leeches</span>
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                activeTab === 'leeches'
                  ? 'bg-rose-400 text-[#1C1917]'
                  : leeches.length > 0
                    ? 'bg-rose-100 dark:bg-rose-900/45 text-rose-800 dark:text-rose-200'
                    : 'bg-stone-100 dark:bg-[#252320] text-stone-600 dark:text-[#A39E93]'
              }`}
            >
              {leeches.length}
            </span>
          </button>
        </div>
      </section>

      {activeTab === 'bridge' ? (
        <>
          {/* Step 1: Parse Local PDF */}
          <section className="rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-6">
            <div className="mb-5 flex items-center gap-2.5">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#1C1917] dark:bg-[#F2EFE9] font-mono text-xs font-semibold text-[#FAF9F6] dark:text-[#141312]">
                1
              </span>
              <h2 className="font-editorial text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                Parse Local PDF
              </h2>
              <FileText className="ml-auto h-4 w-4 text-[#A8A29E] dark:text-[#78716C]" aria-hidden="true" />
            </div>

            <form onSubmit={handleParsePdf} className="grid gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="pdf-subject" className="mb-1 block text-sm font-medium">
                  Subject
                </label>
                <select
                  id="pdf-subject"
                  required
                  value={pdfSubjectId}
                  onChange={(e) => setPdfSubjectId(e.target.value)}
                  className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                >
                  {subjects.length === 0 ? <option value="">No subjects yet</option> : null}
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.mode})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="pdf-title" className="mb-1 block text-sm font-medium">
                  Textbook Title
                </label>
                <input
                  id="pdf-title"
                  type="text"
                  required
                  value={pdfTitle}
                  onChange={(e) => setPdfTitle(e.target.value)}
                  placeholder="e.g., CLRS 4th Edition"
                  className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="pdf-path" className="mb-1 block text-sm font-medium">
                  PDF File Path
                </label>
                <input
                  id="pdf-path"
                  type="text"
                  required
                  value={pdfPath}
                  onChange={(e) => setPdfPath(e.target.value)}
                  placeholder="D:\textbooks\clrs.pdf"
                  className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-3 py-2 font-mono text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="pdf-pages" className="mb-1 block text-sm font-medium">
                  Page Ranges{' '}
                  <span className="font-normal text-[#78716C] dark:text-[#969084]">(optional, 0-based)</span>
                </label>
                <input
                  id="pdf-pages"
                  type="text"
                  value={pageRangesText}
                  onChange={(e) => setPageRangesText(e.target.value)}
                  placeholder="e.g., 0-12, 24-30"
                  className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-3 py-2 font-mono text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end md:col-span-2">
                <button
                  type="submit"
                  disabled={parsing || subjects.length === 0}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-4 py-2 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7] disabled:opacity-50"
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>{parsing ? 'Parsing PDF…' : 'Parse & Save Chunks'}</span>
                </button>
              </div>
            </form>

            {parseError ? (
              <p className="mt-4 rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                {parseError}
              </p>
            ) : null}

            {parseResult ? (
              <div className="mt-5 rounded-lg border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/35 p-4">
                <div className="flex items-center gap-2 text-sm font-medium text-emerald-900 dark:text-emerald-200">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    Saved {parseResult.chunks_saved} chunks (textbook #{parseResult.textbook_id}).
                    Click a chunk ID to load its prompt:
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {parseResult.chunk_ids.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setChunkIdInput(String(id));
                        void fetchPromptById(String(id));
                      }}
                      className="rounded-md border border-emerald-300 dark:border-emerald-700/80 bg-white dark:bg-[#1C1A18] px-2.5 py-1 font-mono text-xs font-medium text-emerald-900 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                    >
                      #{id}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </section>

          {/* Step 2: 1-Click Clipboard Bridge */}
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Prompt Generator */}
            <section className="flex flex-col rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-6">
              <div className="mb-4 flex items-center gap-2.5">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#1C1917] dark:bg-[#F2EFE9] font-mono text-xs font-semibold text-[#FAF9F6] dark:text-[#141312]">
                  2
                </span>
                <h2 className="font-editorial text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                  Copy Grounded Prompt
                </h2>
                <Sparkles className="ml-auto h-4 w-4 text-[#A8A29E] dark:text-[#78716C]" aria-hidden="true" />
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void fetchPromptById(chunkIdInput);
                }}
                className="flex gap-2"
              >
                <input
                  type="number"
                  min={1}
                  aria-label="Chunk ID"
                  value={chunkIdInput}
                  onChange={(e) => setChunkIdInput(e.target.value)}
                  placeholder="Chunk ID (e.g., 1)"
                  className="flex-1 rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-3 py-2 font-mono text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={loadingPrompt}
                  className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-4 py-2 text-sm font-medium text-[#1C1917] dark:text-[#F2EFE9] hover:bg-[#F2F0EB] dark:hover:bg-[#252320] disabled:opacity-50"
                >
                  {loadingPrompt ? 'Loading…' : 'Load Prompt'}
                </button>
              </form>

              {promptError ? (
                <p className="mt-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                  {promptError}
                </p>
              ) : null}

              {promptData ? (
                <div className="mt-4 flex flex-1 flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#F0EDE6] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] px-3 py-2">
                    <div className="min-w-0 text-xs">
                      <span className="font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                        {promptData.section_heading}
                      </span>
                      <span className="ml-2 rounded bg-stone-200 dark:bg-[#2E2B27] px-1.5 py-0.5 font-mono text-[10px] text-stone-800 dark:text-[#E5E0D7]">
                        {promptData.mode}
                      </span>
                    </div>
                    <CopyButton
                      text={promptData.prompt_text}
                      label="Copy Prompt"
                      ariaLabel="Copy generated prompt to clipboard"
                    />
                  </div>
                  <textarea
                    readOnly
                    value={promptData.prompt_text}
                    aria-label="Generated prompt text"
                    className="min-h-[260px] flex-1 resize-y rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-3 font-mono text-xs leading-relaxed text-[#44403C] dark:text-[#D4CFC5] focus:outline-none"
                  />
                </div>
              ) : (
                <p className="mt-6 text-sm text-[#78716C] dark:text-[#969084]">
                  Load any parsed chunk ID to populate the STEM or Theory prompt template ready
                  for one-click copying.
                </p>
              )}
            </section>

            {/* Raw JSON Batch Ingester */}
            <section className="flex flex-col rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-6">
              <div className="mb-4 flex items-center gap-2.5">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#1C1917] dark:bg-[#F2EFE9] font-mono text-xs font-semibold text-[#FAF9F6] dark:text-[#141312]">
                  3
                </span>
                <h2 className="font-editorial text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                  Ingest JSON Batch
                </h2>
              </div>

              <form onSubmit={handleIngest} className="flex flex-1 flex-col gap-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor="ingest-subject"
                      className="mb-1 block text-xs font-medium text-[#57534E] dark:text-[#A39E93]"
                    >
                      Subject
                    </label>
                    <select
                      id="ingest-subject"
                      required
                      value={ingestSubjectId}
                      onChange={(e) => setIngestSubjectId(e.target.value)}
                      className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-2.5 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                    >
                      {subjects.length === 0 ? <option value="">None</option> : null}
                      {subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="ingest-node"
                      className="mb-1 block text-xs font-medium text-[#57534E] dark:text-[#A39E93]"
                    >
                      Skill Node
                    </label>
                    <select
                      id="ingest-node"
                      required
                      value={ingestNodeId}
                      onChange={(e) => setIngestNodeId(e.target.value)}
                      className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-2.5 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                    >
                      {skillNodes.length === 0 ? <option value="">No nodes</option> : null}
                      {skillNodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          #{n.id} {n.data.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="ingest-chunk"
                      className="mb-1 block text-xs font-medium text-[#57534E] dark:text-[#A39E93]"
                    >
                      Chunk ID
                    </label>
                    <input
                      id="ingest-chunk"
                      type="number"
                      min={1}
                      required
                      value={ingestChunkId}
                      onChange={(e) => setIngestChunkId(e.target.value)}
                      placeholder="1"
                      className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-2.5 py-2 font-mono text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-1 flex-col">
                  <label
                    htmlFor="ingest-json"
                    className="mb-1 block text-xs font-medium text-[#57534E] dark:text-[#A39E93]"
                  >
                    Raw JSON Output (```json fences are automatically stripped)
                  </label>
                  <textarea
                    id="ingest-json"
                    value={rawBatchJson}
                    onChange={(e) => setRawBatchJson(e.target.value)}
                    placeholder={
                      '```json\n{\n  "section_heading": "...",\n  "mode": "STEM",\n  "questions": [...]\n}\n```'
                    }
                    className="min-h-[210px] flex-1 resize-y rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] p-3 font-mono text-xs leading-relaxed text-[#1C1917] dark:text-[#F2EFE9] placeholder:text-[#A8A29E] dark:placeholder:text-[#6E6A61] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
                  />
                </div>

                {ingestError ? (
                  <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                    {ingestError}
                  </p>
                ) : null}

                {ingestResult ? (
                  <p className="rounded-lg border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-sm text-emerald-900 dark:text-emerald-200">
                    Inserted {ingestResult.inserted_count} questions (IDs:{' '}
                    <span className="font-mono">{ingestResult.question_ids.join(', ')}</span>).
                  </p>
                ) : null}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={ingesting}
                    className="rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-4 py-2 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7] disabled:opacity-50"
                  >
                    {ingesting ? 'Ingesting…' : 'Ingest Questions'}
                  </button>
                </div>
              </form>
            </section>
          </div>
        </>
      ) : (
        /* Leech Manager Tab */
        <section className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-editorial text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                Flagged Leeches
              </h2>
              <p className="mt-0.5 text-sm text-[#57534E] dark:text-[#A39E93]">
                Cards with 4+ FSRS lapses. Copy a rewrite prompt to split them into cleaner
                atomic sub-questions.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Filter leeches by subject"
                value={leechSubjectFilter ?? ''}
                onChange={(e) =>
                  setLeechSubjectFilter(e.target.value ? Number(e.target.value) : null)
                }
                className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-1.5 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
              >
                <option value="">All subjects</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="Refresh leeches"
                onClick={() => void loadLeeches(leechSubjectFilter)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] text-[#57534E] dark:text-[#A39E93] hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <span role="status" className="sr-only">
            {copyStatusText}
          </span>

          {leechError ? (
            <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
              {leechError}
            </p>
          ) : null}

          {loadingLeeches ? (
            <div className="rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] px-6 py-12 text-center text-sm text-[#78716C] dark:text-[#969084]">
              Loading leeches…
            </div>
          ) : leeches.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-6 py-12 text-center">
              <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <p className="font-editorial mt-3 text-lg font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                No flagged leeches
              </p>
              <p className="mt-1 text-sm text-[#57534E] dark:text-[#A39E93]">
                Cards only appear here after 4+ FSRS lapses. Keep reviewing!
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {leeches.map((item) => {
                const isCopied = copiedLeechId === item.id;
                return (
                  <article
                    key={item.id}
                    className="rounded-xl border border-rose-200 dark:border-rose-800/70 bg-white dark:bg-[#1C1A18] p-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 dark:bg-rose-900/45 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-900 dark:text-rose-200">
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            {item.lapses} lapses
                          </span>
                          <span className="font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                            {item.subject_name}
                          </span>
                          <span className="text-[#A8A29E] dark:text-[#78716C]">·</span>
                          <span className="text-[#57534E] dark:text-[#A39E93]">{item.node_title}</span>
                          <span className="rounded border border-[#E7E5E0] dark:border-[#2E2B27] px-1.5 py-0.5 font-mono text-[10px] text-[#57534E] dark:text-[#A39E93]">
                            {item.q_type}
                          </span>
                        </div>
                        <p className="line-clamp-2 pt-1 text-sm text-[#1C1917] dark:text-[#F2EFE9]">
                          {item.prompt_md}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyRewritePrompt(item)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-3 py-1.5 text-xs font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7]"
                        >
                          {isCopied ? (
                            <Check className="h-3.5 w-3.5 text-emerald-300 dark:text-emerald-700" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>{isCopied ? 'Copied!' : 'Copy Rewrite Prompt'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIngestSubjectId(String(item.subject_id));
                            setIngestNodeId(String(item.node_id));
                            setIngestChunkId(String(item.source_chunk_id));
                            setActiveTab('bridge');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-2.5 py-1.5 text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9] hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
                        >
                          <span>Ingest</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {rewritePreview ? (
            <div className="space-y-2 rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                  Rewrite prompt preview · Question #{rewritePreview.question_id} (
                  {rewritePreview.section_heading})
                </p>
                <CopyButton text={rewritePreview.prompt_text} label="Copy Again" />
              </div>
              <textarea
                readOnly
                value={rewritePreview.prompt_text}
                aria-label="Rewrite leech prompt preview"
                className="min-h-[200px] w-full resize-y rounded-lg border border-[#E7E5E0] dark:border-[#2E2B27] bg-[#FAF9F6] dark:bg-[#141312] p-3 font-mono text-xs leading-relaxed text-[#44403C] dark:text-[#D4CFC5] focus:outline-none"
              />
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
