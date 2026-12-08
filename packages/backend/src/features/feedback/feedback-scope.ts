const DAY_MS = 86_400_000;
const BEIJING_OFFSET = 8 * 60 * 60_000;

export interface FeedbackPeriod { from?: string; to?: string }

export interface FeedbackSelection {
  lessonIds?: string[];
  recordIds?: string[];
  period?: FeedbackPeriod;
  /** The teacher's input from the authenticated feedback form, never from an assistant tool. */
  teacherObservation?: string;
}

function beijingDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  const date = new Date(`${value}T00:00:00+08:00`);
  return Number.isFinite(date.getTime()) && new Date(date.getTime() + BEIJING_OFFSET).toISOString().slice(0, 10) === value ? date : null;
}

export function parseFeedbackPeriod(value: unknown): FeedbackPeriod | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (!keys.length) return {};
  const { from, to } = value as Record<string, unknown>;
  if (keys.length !== 2 || typeof from !== 'string' || typeof to !== 'string' || !beijingDay(from) || !beijingDay(to) || from > to) return null;
  return { from, to };
}

export function feedbackPeriodWindow(period: FeedbackPeriod, now: Date) {
  if (period.from && period.to) {
    const start = beijingDay(period.from)!;
    const end = new Date(Math.min(beijingDay(period.to)!.getTime() + DAY_MS - 1, now.getTime()));
    return { start, end };
  }
  const today = new Date(now.getTime() + BEIJING_OFFSET).toISOString().slice(0, 10);
  return { start: new Date(beijingDay(today)!.getTime() - 29 * DAY_MS), end: now };
}
