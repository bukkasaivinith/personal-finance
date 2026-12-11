export const analyticsPeriods = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly', all: 'All time', custom: 'Custom' } as const;
export type AnalyticsRange = keyof typeof analyticsPeriods;

export function dateOffset(date: Date, days: number): string {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return `${copy.getFullYear()}-${String(copy.getMonth() + 1).padStart(2, '0')}-${String(copy.getDate()).padStart(2, '0')}`;
}

export function rangeForPreset(range: Exclude<AnalyticsRange, 'custom' | 'all'>, offset = 0) {
  const now = new Date();
  if (range === 'monthly') {
    if (offset) now.setDate(1);
    now.setMonth(now.getMonth() + offset);
    return { from: dateOffset(new Date(now.getFullYear(), now.getMonth(), 1), 0),
      to: offset === 0 ? dateOffset(now, 0) : dateOffset(new Date(now.getFullYear(), now.getMonth() + 1, 0), 0) };
  }
  if (range === 'yearly') {
    now.setFullYear(now.getFullYear() + offset);
    return { from: `${now.getFullYear()}-01-01`, to: offset === 0 ? dateOffset(now, 0) : `${now.getFullYear()}-12-31` };
  }
  if (range === 'weekly') {
    now.setDate(now.getDate() + offset * 7);
    const mondayOffset = (now.getDay() + 6) % 7;
    return { from: dateOffset(now, -mondayOffset), to: offset === 0 ? dateOffset(now, 0) : dateOffset(now, 6 - mondayOffset) };
  }
  now.setDate(now.getDate() + offset);
  const day = dateOffset(now, 0);
  return { from: day, to: day };
}

