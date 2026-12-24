import { ERROR_CATEGORIES, KAGGLE_MCP_PROVIDER_ID } from './constants.mjs';
import { redactString } from './redact.mjs';

const NETWORK_PATTERNS = [
  /\bECONNREFUSED\b/i,
  /\bECONNRESET\b/i,
  /\bENOTFOUND\b/i,
  /\bETIMEDOUT\b/i,
  /\bEHOSTUNREACH\b/i,
  /\bENETUNREACH\b/i,
  /\bfetch failed\b/i,
  /\bsocket hang up\b/i,
  /\bnetwork error\b/i,
  /\bconnection refused\b/i,
  /\bconnection timed out\b/i,
  /\bdns\b.*\b(fail|error|lookup)\b/i,
  /\b(502|503|504)\b.*\b(bad gateway|service unavailable|gateway timeout)\b/i,
  /\bunreachable\b/i,
  /\btimeout\b/i,
];

const CONTRACT_MISMATCH_PATTERNS = [
  /McpSchema\$Content/i,
  /CallToolResult\["content"\]/i,
  /JsonToken\.VALUE_STRING/i,
  /Cannot deserialize value/i,
];

const PERMISSION_PATTERNS = [
  /Permission\s+['"]?kernels\.[a-z_]+['"]?\s+was\s+denied/i,
  /Permission\s+['"][^'"]+['"]\s+was\s+denied/i,
  /\bPERMISSION_DENIED\b/i,
  /\bkernels\.(get|list|push|run)\b.*\b(denied|forbidden|missing)\b/i,
  /\binsufficient\s+(scope|scopes|permission|permissions)\b/i,
  /\bmissing\s+(kernel\s+)?(scope|scopes|permission|permissions)\b/i,
  /\b403\b.*\bforbidden\b/i,
  /\bforbidden\b/i,
];

const AUTH_PATTERNS = [
  /\bUnauthenticated\b/i,
  /\bUnauthorized\b/i,
  /\b401\b/,
  /\binvalid\s+(credentials|token|api\s*key)\b/i,
  /\bexpired\s+(credentials|token|session)\b/i,
  /\bauthentication\s+(required|failed)\b/i,
  /\bnot\s+authenticated\b/i,
];

/**
 * Extracts a human-readable error message from an Error, string, or MCP CallToolResult payload.
 * @param {unknown} raw
 * @returns {string}
 */
export function extractErrorMessage(raw) {
  if (!raw) {
    return 'Unknown error';
  }
  if (typeof raw === 'string') {
    return raw;
  }
  if (raw instanceof Error) {
    const codePrefix = raw.code ? `${raw.code}: ` : '';
    return `${codePrefix}${raw.message || String(raw)}`;
  }
  if (typeof raw === 'object') {
    const unwrapped = raw.result && typeof raw.result === 'object' ? raw.result : raw;
    if (typeof unwrapped.error_message === 'string' && unwrapped.error_message.trim()) {
      return unwrapped.error_message;
    }
    if (typeof unwrapped.error === 'string' && unwrapped.error.trim()) {
      return unwrapped.error;
    }
    if (typeof unwrapped.message === 'string' && unwrapped.message.trim()) {
      return unwrapped.message;
    }
    if (typeof unwrapped.content_json === 'string') {
      try {
        const parsed = JSON.parse(unwrapped.content_json);
        if (typeof parsed.result === 'string' && parsed.result.trim()) {
          return parsed.result;
        }
        if (typeof parsed.error_message === 'string' && parsed.error_message.trim()) {
          return parsed.error_message;
        }
      } catch {
        return unwrapped.content_json;
      }
    }
    return JSON.stringify(unwrapped);
  }
  return String(raw);
}

/**
 * Classifies a pre-flight error into network reachability, missing authentication,
 * missing kernel permissions, MCP contract mismatch, or unknown error.
 *
 * @param {unknown} errorOrResult
 * @param {object} [context]
 * @param {string} [context.tool]
 * @param {string} [context.providerId]
 * @returns {{ category: string, tool: string | null, message: string, remediation: string }}
 */
export function classifyPreflightError(errorOrResult, context = {}) {
  const tool = context.tool || null;
  const providerId = context.providerId || KAGGLE_MCP_PROVIDER_ID;
  const rawMessage = extractErrorMessage(errorOrResult);
  const message = redactString(rawMessage);

  if (CONTRACT_MISMATCH_PATTERNS.some((pattern) => pattern.test(rawMessage))) {
    return {
      category: ERROR_CATEGORIES.MCP_CONTRACT_MISMATCH,
      tool,
      message,
      remediation:
        `MCP tool contract mismatch on provider ${providerId}` +
        (tool ? ` (${tool})` : '') +
        '. Do not call the broken `authorize` tool; rotate Kaggle user credentials out-of-band in workspace MCP integration settings (see docs/kaggle-mcp-auth.md).',
    };
  }

  if (NETWORK_PATTERNS.some((pattern) => pattern.test(rawMessage))) {
    return {
      category: ERROR_CATEGORIES.NETWORK_REACHABILITY,
      tool,
      message,
      remediation:
        `Network reachability failure contacting Kaggle MCP provider ${providerId}. ` +
        'Verify outbound connectivity, DNS resolution, and MCP server health, then re-run the pre-flight check.',
    };
  }

  if (PERMISSION_PATTERNS.some((pattern) => pattern.test(rawMessage))) {
    return {
      category: ERROR_CATEGORIES.MISSING_KERNEL_PERMISSIONS,
      tool,
      message,
      remediation:
        `Kaggle credentials on MCP provider ${providerId} lack required kernel permissions (e.g. kernels.get / kernels.list / kernels.push). ` +
        'Update the workspace MCP provider credentials out-of-band with a Kaggle token that grants kernel read, write, and execution scopes. Do not store credentials in this repository.',
    };
  }

  if (AUTH_PATTERNS.some((pattern) => pattern.test(rawMessage))) {
    return {
      category: ERROR_CATEGORIES.MISSING_AUTHENTICATION,
      tool,
      message,
      remediation:
        `Kaggle MCP provider ${providerId} is unauthenticated or its credentials have expired. ` +
        'Re-authenticate the provider out-of-band in workspace integration settings with a valid Kaggle user token (do not call `authorize` and do not commit credentials or .env files to the repository).',
    };
  }

  return {
    category: ERROR_CATEGORIES.UNKNOWN_ERROR,
    tool,
    message,
    remediation:
      `Unexpected error from Kaggle MCP provider ${providerId}` +
      (tool ? ` during ${tool}` : '') +
      '. Inspect the redacted pre-flight report and workspace MCP server logs before retrying.',
  };
}
