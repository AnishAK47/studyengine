import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  ArrowRight,
  Crown,
  GitBranchPlus,
  Lock,
  Plus,
  Sparkles,
  Unlock,
} from 'lucide-react';
import { api } from '../api';
import { ModalDialog } from '../components/ModalDialog';
import type { AppMode, NodeType, SkillNodeData, Subject } from '../types';

interface SkillTreeViewProps {
  subjects: Subject[];
  selectedSubjectId: number | null;
  appMode: AppMode;
  onSelectSubject: (subjectId: number | null) => void;
  onPracticeNode: (subjectId: number, nodeId: number) => void;
}

interface CustomNodeData extends SkillNodeData {
  appMode: AppMode;
}

function SkillNodeCard({ data, selected }: NodeProps<Node<CustomNodeData>>) {
  const isBoss = data.node_type === 'BOSS';
  const pct = Math.round((data.best_accuracy ?? 0) * 100);
  const unlocked = Boolean(data.is_unlocked);

  return (
    <div
      className={`w-56 rounded-xl border bg-white dark:bg-[#1C1A18] px-4 py-3 text-left transition-all ${
        selected
          ? 'border-[#1C1917] dark:border-[#F2EFE9] ring-2 ring-[#1C1917]/15 dark:ring-[#F2EFE9]/20'
          : isBoss
            ? 'border-amber-600/70'
            : unlocked
              ? 'border-[#D6D3CB] dark:border-[#3D3933]'
              : 'border-dashed border-[#D6D3CB] dark:border-[#3D3933] opacity-75'
      } shadow-xs`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!h-2 !w-2 !border-[#FAF9F6] !bg-[#78716C]"
      />
      <div className="flex items-center justify-between gap-2">
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
            isBoss
              ? 'bg-amber-100 dark:bg-amber-900/45 text-amber-900 dark:text-amber-200'
              : 'bg-stone-100 dark:bg-[#252320] text-stone-700 dark:text-[#D4CFC5]'
          }`}
        >
          {isBoss ? <Crown className="h-3 w-3" aria-hidden="true" /> : null}
          {data.node_type}
        </span>
        {unlocked ? (
          <Unlock className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" aria-label="Unlocked" />
        ) : (
          <Lock className="h-3.5 w-3.5 text-[#A8A29E] dark:text-[#78716C]" aria-label="Locked" />
        )}
      </div>

      <p className="font-editorial mt-2 text-sm font-semibold leading-snug text-[#1C1917] dark:text-[#F2EFE9]">
        {data.label}
      </p>
      <p className="mt-0.5 font-mono text-[10px] text-[#78716C] dark:text-[#969084]">{data.slug}</p>

      <div className="mt-3 space-y-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-[#57534E] dark:text-[#A39E93]">Best accuracy</span>
          <span className="font-mono font-medium text-[#1C1917] dark:text-[#F2EFE9]">{pct}%</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#F2F0EB] dark:bg-[#252320]">
          <div
            className={`h-full rounded-full transition-all ${
              pct >= 80 ? 'bg-emerald-700' : isBoss ? 'bg-amber-600' : 'bg-stone-700'
            }`}
            style={{ width: `${Math.min(100, pct)}%` }}
          />
        </div>
      </div>

      {data.appMode === 'CTF' && data.first_try_clear ? (
        <div className="mt-2.5 inline-flex items-center gap-1 rounded bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:text-emerald-300">
          <Sparkles className="h-3 w-3" aria-hidden="true" />
          First Blood Clear
        </div>
      ) : null}

      <Handle
        type="source"
        position={Position.Bottom}
        className="!h-2 !w-2 !border-[#FAF9F6] !bg-[#78716C]"
      />
    </div>
  );
}

const nodeTypes = {
  skillNode: SkillNodeCard,
};

export function SkillTreeView({
  subjects,
  selectedSubjectId,
  appMode,
  onSelectSubject,
  onPracticeNode,
}: SkillTreeViewProps) {
  const activeSubjectId = selectedSubjectId ?? subjects[0]?.id ?? null;

  const [nodes, setNodes] = useState<Node<CustomNodeData>[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const [nodeModalOpen, setNodeModalOpen] = useState(false);
  const [edgeModalOpen, setEdgeModalOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Add node form
  const [nodeTitle, setNodeTitle] = useState('');
  const [nodeSlug, setNodeSlug] = useState('');
  const [nodeType, setNodeType] = useState<NodeType>('MODULE');
  const [posX, setPosX] = useState('0');
  const [posY, setPosY] = useState('0');

  // Add edge form
  const [prereqId, setPrereqId] = useState('');
  const [targetId, setTargetId] = useState('');

  const loadTree = useCallback(
    async (subjId: number) => {
      setLoading(true);
      setError(null);
      try {
        const tree = await api.getSkillTree(subjId);
        setNodes(
          tree.nodes.map((n) => ({
            id: n.id,
            type: 'skillNode',
            position: n.position,
            data: { ...n.data, appMode },
          }))
        );
        setEdges(
          tree.edges.map((e) => ({
            id: e.id,
            source: e.source,
            target: e.target,
            style: { stroke: '#78716C', strokeWidth: 1.5 },
          }))
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load skill tree');
      } finally {
        setLoading(false);
      }
    },
    [appMode]
  );

  useEffect(() => {
    if (activeSubjectId !== null) {
      void loadTree(activeSubjectId);
    } else {
      setNodes([]);
      setEdges([]);
    }
  }, [activeSubjectId, loadTree]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );

  const handleCreateNode = async (e: FormEvent) => {
    e.preventDefault();
    if (activeSubjectId === null) return;
    setSaving(true);
    setFormError(null);
    try {
      await api.createSkillNode({
        subject_id: activeSubjectId,
        title: nodeTitle.trim(),
        slug: nodeSlug.trim(),
        node_type: nodeType,
        pos_x: Number(posX) || 0,
        pos_y: Number(posY) || 0,
      });
      setNodeTitle('');
      setNodeSlug('');
      setNodeType('MODULE');
      setPosX(String((nodes.length % 3) * 260));
      setPosY(String(Math.floor(nodes.length / 3) * 180));
      setNodeModalOpen(false);
      await loadTree(activeSubjectId);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create node');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateEdge = async (e: FormEvent) => {
    e.preventDefault();
    if (activeSubjectId === null) return;
    if (!prereqId || !targetId) {
      setFormError('Select both prerequisite and target nodes.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await api.createNodeEdge({
        prerequisite_id: Number(prereqId),
        target_id: Number(targetId),
      });
      setEdgeModalOpen(false);
      setPrereqId('');
      setTargetId('');
      await loadTree(activeSubjectId);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create edge');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E7E5E0] dark:border-[#2E2B27] pb-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-[#78716C] dark:text-[#969084]">
            Progression DAG
          </p>
          <h1 className="font-editorial mt-1 text-3xl font-semibold tracking-tight text-[#1C1917] dark:text-[#F2EFE9]">
            Skill Tree
          </h1>
          <p className="mt-1.5 text-sm text-[#57534E] dark:text-[#A39E93]">
            Nodes unlock automatically once every prerequisite reaches at least 80% accuracy.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Select subject"
            value={activeSubjectId ?? ''}
            onChange={(e) => {
              setSelectedNodeId(null);
              onSelectSubject(e.target.value ? Number(e.target.value) : null);
            }}
            className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm text-[#1C1917] dark:text-[#F2EFE9] focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
          >
            {subjects.length === 0 ? <option value="">No subjects</option> : null}
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.mode})
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={activeSubjectId === null}
            onClick={() => {
              setFormError(null);
              setPosX(String((nodes.length % 3) * 260));
              setPosY(String(Math.floor(nodes.length / 3) * 180));
              setNodeModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-3.5 py-2 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7] disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add Node</span>
          </button>

          <button
            type="button"
            disabled={nodes.length < 2}
            onClick={() => {
              setFormError(null);
              setEdgeModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3.5 py-2 text-sm font-medium text-[#1C1917] dark:text-[#F2EFE9] hover:bg-[#F2F0EB] dark:hover:bg-[#252320] disabled:opacity-50"
          >
            <GitBranchPlus className="h-4 w-4" aria-hidden="true" />
            <span>Add Edge</span>
          </button>
        </div>
      </section>

      {error ? (
        <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-800 dark:text-rose-200">{error}</p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[1fr_290px]">
        <div className="relative h-[560px] overflow-hidden rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18]">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-[#78716C] dark:text-[#969084]">
              Loading skill tree…
            </div>
          ) : activeSubjectId === null ? (
            <div className="flex h-full items-center justify-center text-sm text-[#78716C] dark:text-[#969084]">
              Create a subject on the Dashboard to build a skill tree.
            </div>
          ) : nodes.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <p className="font-editorial text-lg font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                Empty skill tree
              </p>
              <p className="mt-1 text-sm text-[#57534E] dark:text-[#A39E93]">
                Add MODULE or BOSS nodes and link prerequisites to structure progression.
              </p>
            </div>
          ) : (
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              fitView
              fitViewOptions={{ padding: 0.25 }}
              onNodeClick={(_event, node) => setSelectedNodeId(node.id)}
              onPaneClick={() => setSelectedNodeId(null)}
            >
              <Background color="var(--border-subtle)" gap={22} />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
        </div>

        {/* Node Inspector */}
        <aside className="rounded-xl border border-[#E7E5E0] dark:border-[#2E2B27] bg-white dark:bg-[#1C1A18] p-5">
          <h2 className="font-editorial text-lg font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
            Node Inspector
          </h2>
          {selectedNode && activeSubjectId !== null ? (
            <div className="mt-4 space-y-4">
              <div>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    selectedNode.data.node_type === 'BOSS'
                      ? 'bg-amber-100 dark:bg-amber-900/45 text-amber-900 dark:text-amber-200'
                      : 'bg-stone-100 dark:bg-[#252320] text-stone-700 dark:text-[#D4CFC5]'
                  }`}
                >
                  {selectedNode.data.node_type}
                </span>
                <h3 className="font-editorial mt-2 text-xl font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                  {selectedNode.data.label}
                </h3>
                <p className="mt-0.5 font-mono text-xs text-[#78716C] dark:text-[#969084]">
                  {selectedNode.data.slug}
                </p>
              </div>

              <dl className="space-y-2.5 border-y border-[#F0EDE6] dark:border-[#2E2B27] py-3.5 text-sm">
                <div className="flex justify-between">
                  <dt className="text-[#57534E] dark:text-[#A39E93]">Status</dt>
                  <dd className="font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                    {selectedNode.data.is_unlocked ? 'Unlocked' : 'Locked'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#57534E] dark:text-[#A39E93]">Best accuracy</dt>
                  <dd className="font-mono font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                    {Math.round(selectedNode.data.best_accuracy * 100)}%
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#57534E] dark:text-[#A39E93]">Node ID</dt>
                  <dd className="font-mono text-[#57534E] dark:text-[#A39E93]">#{selectedNode.id}</dd>
                </div>
                {appMode === 'CTF' ? (
                  <div className="flex justify-between">
                    <dt className="text-[#57534E] dark:text-[#A39E93]">First-try clear</dt>
                    <dd className="font-medium text-[#1C1917] dark:text-[#F2EFE9]">
                      {selectedNode.data.first_try_clear ? 'Yes' : 'No'}
                    </dd>
                  </div>
                ) : null}
              </dl>

              <button
                type="button"
                onClick={() => onPracticeNode(activeSubjectId, Number(selectedNode.id))}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-4 py-2.5 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7]"
              >
                <span>Practice Node</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <p className="mt-3 text-sm leading-relaxed text-[#57534E] dark:text-[#A39E93]">
              Click any node on the canvas to inspect its accuracy, unlock status, or jump
              straight into reviewing its questions.
            </p>
          )}
        </aside>
      </div>

      {/* Add Node Modal */}
      <ModalDialog
        open={nodeModalOpen}
        onClose={() => setNodeModalOpen(false)}
        title="Add Skill Node"
        subtitle="Create a MODULE or BOSS node in the current subject's DAG."
      >
        <form onSubmit={handleCreateNode} className="space-y-4">
          <div>
            <label htmlFor="node-title" className="mb-1 block text-sm font-medium">
              Title
            </label>
            <input
              id="node-title"
              type="text"
              autoFocus
              required
              value={nodeTitle}
              onChange={(e) => setNodeTitle(e.target.value)}
              placeholder="e.g., Binary Search Trees"
              className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="node-slug" className="mb-1 block text-sm font-medium">
              Slug (unique)
            </label>
            <input
              id="node-slug"
              type="text"
              required
              value={nodeSlug}
              onChange={(e) => setNodeSlug(e.target.value)}
              placeholder="e.g., dsa-trees-bst"
              className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-3 py-2 font-mono text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label htmlFor="node-type" className="mb-1 block text-sm font-medium">
                Type
              </label>
              <select
                id="node-type"
                value={nodeType}
                onChange={(e) => setNodeType(e.target.value as NodeType)}
                className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
              >
                <option value="MODULE">MODULE</option>
                <option value="BOSS">BOSS</option>
              </select>
            </div>
            <div>
              <label htmlFor="node-x" className="mb-1 block text-sm font-medium">
                Pos X
              </label>
              <input
                id="node-x"
                type="number"
                value={posX}
                onChange={(e) => setPosX(e.target.value)}
                className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-3 py-2 font-mono text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="node-y" className="mb-1 block text-sm font-medium">
                Pos Y
              </label>
              <input
                id="node-y"
                type="number"
                value={posY}
                onChange={(e) => setPosY(e.target.value)}
                className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-3 py-2 font-mono text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
              />
            </div>
          </div>

          {formError ? (
            <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
              {formError}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setNodeModalOpen(false)}
              className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-4 py-2 text-sm font-medium hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-4 py-2 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7] disabled:opacity-50"
            >
              {saving ? 'Adding…' : 'Add Node'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Add Edge Modal */}
      <ModalDialog
        open={edgeModalOpen}
        onClose={() => setEdgeModalOpen(false)}
        title="Link Prerequisite Edge"
        subtitle="Require a prerequisite node to reach 80% accuracy before unlocking the target."
      >
        <form onSubmit={handleCreateEdge} className="space-y-4">
          <div>
            <label htmlFor="edge-prereq" className="mb-1 block text-sm font-medium">
              Prerequisite Node
            </label>
            <select
              id="edge-prereq"
              autoFocus
              required
              value={prereqId}
              onChange={(e) => setPrereqId(e.target.value)}
              className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
            >
              <option value="">Select prerequisite…</option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  #{n.id} — {n.data.label} ({n.data.node_type})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="edge-target" className="mb-1 block text-sm font-medium">
              Target Node
            </label>
            <select
              id="edge-target"
              required
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="w-full rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] bg-white dark:bg-[#1C1A18] px-3 py-2 text-sm focus:border-[#1C1917] dark:focus:border-[#F2EFE9] focus:outline-none"
            >
              <option value="">Select target…</option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  #{n.id} — {n.data.label} ({n.data.node_type})
                </option>
              ))}
            </select>
          </div>

          {formError ? (
            <p className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
              {formError}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEdgeModalOpen(false)}
              className="rounded-lg border border-[#D6D3CB] dark:border-[#3D3933] px-4 py-2 text-sm font-medium hover:bg-[#F2F0EB] dark:hover:bg-[#252320]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[#1C1917] dark:bg-[#F2EFE9] px-4 py-2 text-sm font-medium text-[#FAF9F6] dark:text-[#141312] hover:bg-[#292524] dark:hover:bg-[#E5E0D7] disabled:opacity-50"
            >
              {saving ? 'Linking…' : 'Create Edge'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
