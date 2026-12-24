export const MIN_PAGE_SIZE = 1;
export const MAX_PAGE_SIZE = 100;

export interface PagePagination {
  page: number;
  pageSize: number;
  limit: number;
  offset: number;
}

export interface LimitOffsetPagination {
  limit: number;
  offset: number;
}

const parseStrictInt = (value: unknown): number | null => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
};

export const clampLimit = (value: unknown, defaultLimit: number): number => {
  const safeDefault = Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.trunc(defaultLimit)));
  const parsed = parseStrictInt(value);
  if (parsed === null) {
    return safeDefault;
  }
  return Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, parsed));
};

export const parsePagePagination = (
  query: Record<string, unknown>,
  defaultPageSize = 25
): PagePagination => {
  const pageSize = clampLimit(query.pageSize, defaultPageSize);
  const parsedPage = parseStrictInt(query.page);
  const page = parsedPage !== null && parsedPage >= 1 ? parsedPage : 1;
  const offset = (page - 1) * pageSize;

  return {
    page,
    pageSize,
    limit: pageSize,
    offset
  };
};

export const parseLimitOffsetPagination = (
  query: Record<string, unknown>,
  defaultLimit = 50
): LimitOffsetPagination => {
  const limit = clampLimit(query.limit, defaultLimit);
  const parsedOffset = parseStrictInt(query.offset);
  const offset = parsedOffset !== null && parsedOffset >= 0 ? parsedOffset : 0;

  return {
    limit,
    offset
  };
};

export const parseStatusFilter = (
  statusParam: unknown,
  allowedStatuses: readonly string[]
): string[] => {
  if (typeof statusParam !== 'string' || statusParam.trim() === '') {
    return [];
  }

  const allowedSet = new Set(allowedStatuses.map((s) => s.toUpperCase()));
  const requested = statusParam
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s.length > 0 && allowedSet.has(s));

  return Array.from(new Set(requested));
};
