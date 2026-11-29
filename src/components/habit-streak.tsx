import type { habitStreaks } from '@/lib/habits';

export function HabitStreak({ streak, showBest = false }: {
  streak: ReturnType<typeof habitStreaks>;
  showBest?: boolean;
}) {
  const partial = streak.combined > streak.full;
  const count = partial ? streak.combined : streak.full;
  const best = partial ? streak.longestCombined : streak.longest;
  const label = `${partial ? 'Streak including partial check-ins' : 'Full completion streak'} · ${count}${showBest ? ` · Best ${best}` : ''}`;
  return (
    <span className={`habit-streak-badge ${partial ? 'habit-streak-partial' : 'habit-streak-full'}`}
      role="img" aria-label={label} title={label}>
      <span aria-hidden="true">🔥</span>
      <strong>{count}</strong>
      {showBest && <small>Best {best}</small>}
    </span>
  );
}
