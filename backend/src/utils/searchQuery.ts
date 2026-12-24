/**
 * Helpers for building safe, index-friendly MySQL search predicates.
 *
 * - Full-text queries sanitize MySQL boolean-mode operators (+, -, >, <, (, ), ~, *, ", @)
 *   and fall back to LIKE when no token meets InnoDB's default min token length (3).
 * - Prefix LIKE queries escape literal LIKE wildcards (% and _) and append a trailing %.
 */

export const INNODB_FT_MIN_TOKEN_SIZE = 3;

export type FullTextSearchPlan =
  | {
      mode: 'fulltext';
      booleanQuery: string;
      likePattern: string;
      raw: string;
    }
  | {
      mode: 'like';
      likePattern: string;
      raw: string;
    };

/**
 * Escapes backslashes and LIKE wildcards (`%`, `_`) so user input is matched literally.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * Normalizes an arbitrary Express query parameter into a trimmed non-empty string, or null.
 */
export function normalizeSearchInput(rawQuery: unknown): string | null {
  if (typeof rawQuery !== 'string') {
    return null;
  }
  const trimmed = rawQuery.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Builds a MySQL prefix LIKE pattern (`escaped%`) that can leverage B-tree indexes.
 */
export function buildPrefixLikePattern(rawQuery: unknown): string | null {
  const normalized = normalizeSearchInput(rawQuery);
  if (!normalized) {
    return null;
  }
  return `${escapeLikePattern(normalized)}%`;
}

/**
 * Builds a MySQL substring LIKE pattern (`%escaped%`) for mid-word matching (e.g. surnames).
 */
export function buildContainsLikePattern(rawQuery: unknown): string | null {
  const normalized = normalizeSearchInput(rawQuery);
  if (!normalized) {
    return null;
  }
  return `%${escapeLikePattern(normalized)}%`;
}

/**
 * Extracts sanitized alphanumeric tokens suitable for MySQL InnoDB FULLTEXT boolean mode.
 * Strips all boolean operators (+, -, >, <, (, ), ~, *, ", @) and punctuation.
 */
export function extractFullTextTokens(rawQuery: string): string[] {
  return rawQuery
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length >= INNODB_FT_MIN_TOKEN_SIZE);
}

/**
 * Plans a full-text search query for MySQL `MATCH (...) AGAINST (? IN BOOLEAN MODE)`.
 *
 * Returns `null` when the input is empty.
 * Returns `{ mode: 'fulltext', booleanQuery, likePattern, raw }` when at least one
 * sanitized token has length >= 3.
 * Falls back to `{ mode: 'like', likePattern, raw }` when the input is shorter than
 * the InnoDB minimum token size or consists only of operators/punctuation.
 */
export function buildFullTextSearch(rawQuery: unknown): FullTextSearchPlan | null {
  const normalized = normalizeSearchInput(rawQuery);
  if (!normalized) {
    return null;
  }

  const likePattern = `%${escapeLikePattern(normalized)}%`;
  const tokens = extractFullTextTokens(normalized);

  if (tokens.length === 0) {
    return {
      mode: 'like',
      likePattern,
      raw: normalized,
    };
  }

  // Deduplicate tokens while preserving order to keep boolean queries compact
  const uniqueTokens = Array.from(new Set(tokens));
  const booleanQuery = uniqueTokens.map((token) => `+${token}*`).join(' ');

  return {
    mode: 'fulltext',
    booleanQuery,
    likePattern,
    raw: normalized,
  };
}
