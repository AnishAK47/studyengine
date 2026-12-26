import { useEffect, useState } from 'react';
import { Award, Lock } from 'lucide-react';
import { api } from '../api';
import type { Badge } from '../types';

export function BadgesView() {
  const [badges, setBadges] = useState<Badge[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listBadges()
      .then((data) => {
        if (!cancelled) setBadges(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load badges');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const unlockedCount = badges.filter((b) => Boolean(b.unlocked_at)).length;

  return (
    <div className="space-y-8">
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E7E5E0] pb-6 dark:border-[#2E2B27]">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-[#78716C] dark:text-[#A39E93]">
            Achievements
          </p>
          <h1 className="font-editorial mt-1 text-3xl font-semibold tracking-tight text-[#1C1917] dark:text-[#F2EFE9]">
            Mastery Badges
          </h1>
          <p className="mt-1.5 text-sm text-[#57534E] dark:text-[#A39E93]">
            Earned automatically from boss clears and clean coding streaks.
          </p>
        </div>
        <span className="rounded-full border border-[#E7E5E0] bg-white px-3 py-1 font-mono text-xs text-[#57534E] dark:border-[#2E2B27] dark:bg-[#1C1A18] dark:text-[#A39E93]">
          {unlockedCount} / {badges.length} unlocked
        </span>
      </section>

      {error ? (
        <p className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">{error}</p>
      ) : loading ? (
        <p className="text-sm text-[#78716C] dark:text-[#A39E93]">Loading badges…</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {badges.map((badge) => {
            const unlocked = Boolean(badge.unlocked_at);
            return (
              <article
                key={badge.code}
                className={`rounded-xl border p-5 transition-colors ${
                  unlocked
                    ? 'border-amber-300 bg-white dark:border-amber-700/70 dark:bg-[#1C1A18]'
                    : 'border-dashed border-[#D6D3CB] bg-[#FAF9F6] opacity-80 dark:border-[#3D3933] dark:bg-[#1C1A18]/60'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                      unlocked
                        ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200'
                        : 'bg-stone-200 text-stone-500 dark:bg-[#252320] dark:text-[#A39E93]'
                    }`}
                  >
                    {unlocked ? (
                      <Award className="h-5 w-5" aria-hidden="true" />
                    ) : (
                      <Lock className="h-5 w-5" aria-hidden="true" />
                    )}
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${
                      unlocked
                        ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200'
                        : 'bg-stone-200 text-stone-600 dark:bg-[#252320] dark:text-[#A39E93]'
                    }`}
                  >
                    {unlocked ? 'Unlocked' : 'Locked'}
                  </span>
                </div>

                <h2 className="font-editorial mt-4 text-lg font-semibold text-[#1C1917] dark:text-[#F2EFE9]">
                  {badge.title}
                </h2>
                <p className="mt-1 text-sm leading-relaxed text-[#57534E] dark:text-[#A39E93]">
                  {badge.description}
                </p>

                <div className="mt-4 border-t border-[#F0EDE6] pt-3 font-mono text-[11px] text-[#78716C] dark:border-[#2E2B27] dark:text-[#A39E93]">
                  {badge.unlocked_at
                    ? `Unlocked ${new Date(badge.unlocked_at.replace(' ', 'T') + (badge.unlocked_at.endsWith('Z') ? '' : 'Z')).toLocaleString()}`
                    : badge.code}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
