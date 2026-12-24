const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN =
  /(?:api[_-]?key|token|secret|password|passwd|credential|authorization|cookie|kaggle[_-]?key|bearer)/i;

const SECRET_VALUE_PATTERNS = [
  // Bearer / Basic auth headers
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  // Kaggle API token prefixes (e.g. KGAT_...)
  /\bKGAT_[A-Za-z0-9_-]{8,}\b/g,
  // Key-value secret assignments in text, logs, or URLs
  /(\b(?:KAGGLE_KEY|KAGGLE_API_TOKEN|KAGGLE_TOKEN|API_KEY|ACCESS_TOKEN|REFRESH_TOKEN|AUTH_TOKEN|SECRET_KEY|PASSWORD|TOKEN)\s*[:=]\s*["']?)([^\s"',;}\]]+)/gi,
  // Query parameter tokens
  /([?&](?:api_key|token|access_token|key|secret|password)=)([^&\s"']+)/gi,
  // JSON-encoded sensitive fields inside stringified payloads
  /("(?:api[_-]?key|token|access_token|refresh_token|secret|password|kaggle_key|authorization|credential)"\s*:\s*")([^"]+)(")/gi,
];

/**
 * Redacts API tokens, auth headers, and secret patterns from a string.
 * @param {string} input
 * @returns {string}
 */
export function redactString(input) {
  if (typeof input !== 'string') {
    return input;
  }

  let sanitized = input;
  sanitized = sanitized.replace(SECRET_VALUE_PATTERNS[0], `$1 ${REDACTED}`);
  sanitized = sanitized.replace(SECRET_VALUE_PATTERNS[1], REDACTED);
  sanitized = sanitized.replace(SECRET_VALUE_PATTERNS[2], `$1${REDACTED}`);
  sanitized = sanitized.replace(SECRET_VALUE_PATTERNS[3], `$1${REDACTED}`);
  sanitized = sanitized.replace(SECRET_VALUE_PATTERNS[4], `$1${REDACTED}$3`);
  return sanitized;
}

/**
 * Recursively redacts sensitive keys and secret patterns from arbitrary values.
 * @param {unknown} value
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
export function redactSecrets(value, seen = new WeakSet()) {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactString(value);
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Error) {
    return redactString(value.message || String(value));
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, seen));
  }

  const output = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = REDACTED;
    } else {
      output[key] = redactSecrets(entry, seen);
    }
  }
  return output;
}
