import path from 'path';

export const MIN_TIMETABLE_YEAR = 2000;
export const MAX_TIMETABLE_YEAR = 2100;

export class PathContainmentError extends Error {
  constructor(message = 'Resolved path escapes allowed base directory') {
    super(message);
    this.name = 'PathContainmentError';
  }
}

export const resolveContainedPath = (baseDir: string, ...segments: string[]): string => {
  for (const segment of segments) {
    if (segment.includes('\0')) {
      throw new PathContainmentError('Path segment contains invalid null byte');
    }
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  const basePrefix = resolvedBase.endsWith(path.sep)
    ? resolvedBase
    : `${resolvedBase}${path.sep}`;

  if (!resolvedTarget.startsWith(basePrefix)) {
    throw new PathContainmentError('Resolved path escapes allowed base directory');
  }

  return resolvedTarget;
};

export type ParsedTimetableYear =
  | { valid: true; year: number | null; storageYear: string }
  | { valid: false; error: string };

const INVALID_YEAR_ERROR = `Invalid year: must be a four-digit integer between ${MIN_TIMETABLE_YEAR} and ${MAX_TIMETABLE_YEAR}`;

export const parseTimetableYear = (
  rawYear: unknown,
  now: Date = new Date()
): ParsedTimetableYear => {
  if (rawYear === undefined || rawYear === null) {
    return {
      valid: true,
      year: null,
      storageYear: now.getFullYear().toString(),
    };
  }

  if (typeof rawYear === 'string') {
    const trimmed = rawYear.trim();
    if (trimmed === '') {
      return {
        valid: true,
        year: null,
        storageYear: now.getFullYear().toString(),
      };
    }

    if (!/^\d{4}$/.test(trimmed)) {
      return { valid: false, error: INVALID_YEAR_ERROR };
    }

    const parsed = Number.parseInt(trimmed, 10);
    if (parsed < MIN_TIMETABLE_YEAR || parsed > MAX_TIMETABLE_YEAR) {
      return { valid: false, error: INVALID_YEAR_ERROR };
    }

    return {
      valid: true,
      year: parsed,
      storageYear: trimmed,
    };
  }

  if (typeof rawYear === 'number') {
    if (
      !Number.isInteger(rawYear) ||
      rawYear < MIN_TIMETABLE_YEAR ||
      rawYear > MAX_TIMETABLE_YEAR
    ) {
      return { valid: false, error: INVALID_YEAR_ERROR };
    }

    return {
      valid: true,
      year: rawYear,
      storageYear: rawYear.toString(),
    };
  }

  return { valid: false, error: INVALID_YEAR_ERROR };
};
