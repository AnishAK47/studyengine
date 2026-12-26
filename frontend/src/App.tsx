import { useCallback, useEffect, useState } from 'react';
import {
  Award,
  BookOpenCheck,
  GitFork,
  LayoutDashboard,
  Moon,
  Shield,
  Sparkles,
  Sun,
  UploadCloud,
} from 'lucide-react';
import { api } from './api';
import type { AppMode, NavView, Subject } from './types';
import { BadgesView } from './views/BadgesView';
import { BridgeView } from './views/BridgeView';
import { DashboardView } from './views/DashboardView';
import { PracticeView } from './views/PracticeView';
import { SkillTreeView } from './views/SkillTreeView';

const MODE_STORAGE_KEY = 'study_engine_app_mode';
const THEME_STORAGE_KEY = 'study_engine_theme';

type ThemeMode = 'light' | 'dark';

function readInitialMode(): AppMode {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    return saved === 'ZEN' ? 'ZEN' : 'CTF';
  } catch {
    return 'CTF';
  }
}

function readInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export default function App() {
  const [view, setView] = useState<NavView>('dashboard');
  const [appMode, setAppMode] = useState<AppMode>(readInitialMode);
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const loadSubjects = useCallback(async () => {
    try {
      const list = await api.listSubjects();
      setSubjects(list);
    } catch {
      // Handled gracefully by backend status indicator
    }
  }, []);

  useEffect(() => {
    api
      .health()
      .then(() => setBackendOnline(true))
      .catch(() => setBackendOnline(false));
    void loadSubjects();
  }, [loadSubjects]);

  const handleSetMode = (nextMode: AppMode) => {
    setAppMode(nextMode);
    try {
      localStorage.setItem(MODE_STORAGE_KEY, nextMode);
    } catch {
      // ignore storage errors
    }
    if (nextMode === 'ZEN' && view === 'badges') {
      setView('dashboard');
    }
  };

  const navItems: Array<{ id: NavView; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'skill-tree', label: 'Skill Tree', icon: GitFork },
    { id: 'bridge', label: 'Bridge', icon: UploadCloud },
    { id: 'practice', label: 'Practice', icon: BookOpenCheck },
    ...(appMode === 'CTF'
      ? [{ id: 'badges' as const, label: 'Badges', icon: Award }]
      : []),
  ];

  return (
    <div className="min-h-dvh bg-[#FAF9F6] text-[#1C1917] transition-colors dark:bg-[#141312] dark:text-[#F2EFE9]">
      <header className="sticky top-0 z-20 border-b border-[#E7E5E0] bg-[#FAF9F6]/90 backdrop-blur-sm dark:border-[#2E2B27] dark:bg-[#141312]/90">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
          {/* Brand */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setView('dashboard')}
              className="flex items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C1917] dark:focus-visible:outline-[#F2EFE9]"
            >
              <span className="font-editorial text-lg font-semibold tracking-tight text-[#1C1917] dark:text-[#F2EFE9]">
                Study Engine
              </span>
            </button>
            <span
              title={
                backendOnline === true
                  ? 'Backend online (127.0.0.1:8000)'
                  : backendOnline === false
                    ? 'Backend offline'
                    : 'Checking backend…'
              }
              className={`h-2 w-2 rounded-full ${
                backendOnline === true
                  ? 'bg-emerald-600'
                  : backendOnline === false
                    ? 'bg-rose-500'
                    : 'bg-stone-300 dark:bg-stone-600'
              }`}
            />
          </div>

          {/* Primary Navigation */}
          <nav aria-label="Main navigation" className="flex flex-wrap items-center gap-1">
            {navItems.map(({ id, label, icon: Icon }) => {
              const active = view === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setView(id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C1917] dark:focus-visible:outline-[#F2EFE9] ${
                    active
                      ? 'bg-[#1C1917] font-medium text-[#FAF9F6] dark:bg-[#F2EFE9] dark:text-[#141312]'
                      : 'text-[#57534E] hover:bg-[#F0EDE6] hover:text-[#1C1917] dark:text-[#A39E93] dark:hover:bg-[#252320] dark:hover:text-[#F2EFE9]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          {/* CTF / Zen Mode + Light / Dark Theme Toggle */}
          <div className="flex items-center gap-2">
            <div
              role="group"
              aria-label="Interface mode"
              className="inline-flex rounded-lg border border-[#E7E5E0] bg-white p-0.5 dark:border-[#2E2B27] dark:bg-[#1C1A18]"
            >
              <button
                type="button"
                aria-pressed={appMode === 'CTF'}
                onClick={() => handleSetMode('CTF')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  appMode === 'CTF'
                    ? 'bg-[#1C1917] text-[#FAF9F6] dark:bg-[#F2EFE9] dark:text-[#141312]'
                    : 'text-[#57534E] hover:text-[#1C1917] dark:text-[#A39E93] dark:hover:text-[#F2EFE9]'
                }`}
              >
                <Shield className="h-3 w-3" aria-hidden="true" />
                <span>CTF Mode</span>
              </button>
              <button
                type="button"
                aria-pressed={appMode === 'ZEN'}
                onClick={() => handleSetMode('ZEN')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  appMode === 'ZEN'
                    ? 'bg-[#1C1917] text-[#FAF9F6] dark:bg-[#F2EFE9] dark:text-[#141312]'
                    : 'text-[#57534E] hover:text-[#1C1917] dark:text-[#A39E93] dark:hover:text-[#F2EFE9]'
                }`}
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                <span>Zen Mode</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E7E5E0] bg-white text-[#57534E] transition-colors hover:bg-[#F2F0EB] hover:text-[#1C1917] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C1917] dark:border-[#2E2B27] dark:bg-[#1C1A18] dark:text-[#A39E93] dark:hover:bg-[#252320] dark:hover:text-[#F2EFE9] dark:focus-visible:outline-[#F2EFE9]"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        {view === 'dashboard' ? (
          <DashboardView
            subjects={subjects}
            appMode={appMode}
            onSubjectsChanged={loadSubjects}
            onOpenSkillTree={(subjectId) => {
              setSelectedSubjectId(subjectId);
              setView('skill-tree');
            }}
            onOpenPractice={(subjectId) => {
              setSelectedSubjectId(subjectId);
              setSelectedNodeId(null);
              setView('practice');
            }}
          />
        ) : null}

        {view === 'skill-tree' ? (
          <SkillTreeView
            subjects={subjects}
            selectedSubjectId={selectedSubjectId}
            appMode={appMode}
            onSelectSubject={setSelectedSubjectId}
            onPracticeNode={(subjectId, nodeId) => {
              setSelectedSubjectId(subjectId);
              setSelectedNodeId(nodeId);
              setView('practice');
            }}
          />
        ) : null}

        {view === 'bridge' ? <BridgeView subjects={subjects} /> : null}

        {view === 'practice' ? (
          <PracticeView
            subjects={subjects}
            selectedSubjectId={selectedSubjectId}
            selectedNodeId={selectedNodeId}
            appMode={appMode}
            onSelectSubject={setSelectedSubjectId}
            onClearNodeFilter={() => setSelectedNodeId(null)}
            onSubjectsChanged={loadSubjects}
          />
        ) : null}

        {view === 'badges' ? <BadgesView /> : null}
      </main>
    </div>
  );
}
