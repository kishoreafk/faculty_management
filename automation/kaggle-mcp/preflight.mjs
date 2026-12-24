import {
  DEFAULT_SYNTHETIC_KERNEL_SLUG,
  DISABLED_TOOLS,
  ERROR_CATEGORIES,
  KAGGLE_MCP_PROVIDER_ID,
  PREFLIGHT_READ_ONLY_TOOLS,
} from './constants.mjs';
import { classifyPreflightError, extractErrorMessage } from './classifier.mjs';
import { redactSecrets, redactString } from './redact.mjs';

const ALLOWED_READ_ONLY_SET = new Set(PREFLIGHT_READ_ONLY_TOOLS);
const DISABLED_TOOL_SET = new Set(DISABLED_TOOLS);
const NOT_FOUND_PATTERN = /\b(404|not\s+found)\b/i;

/**
 * Unwraps an MCP tool response into a normalized { isError, payload, errorMessage } shape.
 * Supports both direct CallToolResult objects and { result: ... } wrappers.
 *
 * @param {unknown} response
 * @returns {{ isError: boolean, payload: unknown, errorMessage: string | null }}
 */
export function normalizeMcpResponse(response) {
  if (!response || typeof response !== 'object') {
    return {
      isError: true,
      payload: null,
      errorMessage: 'Empty or invalid response from MCP tool.',
    };
  }

  const envelope =
    response.result && typeof response.result === 'object' ? response.result : response;

  let parsedContent = null;
  if (typeof envelope.content_json === 'string') {
    try {
      parsedContent = JSON.parse(envelope.content_json);
    } catch {
      parsedContent = envelope.content_json;
    }
  }

  const isError = Boolean(
    envelope.is_error ||
      envelope.isError ||
      (parsedContent && typeof parsedContent === 'object' && (parsedContent.is_error || parsedContent.isError)),
  );

  if (isError) {
    return {
      isError: true,
      payload: parsedContent ?? envelope,
      errorMessage: extractErrorMessage(envelope),
    };
  }

  let payload = parsedContent ?? envelope;
  if (payload && typeof payload === 'object' && typeof payload.result === 'string') {
    try {
      payload = JSON.parse(payload.result);
    } catch {
      payload = payload.result;
    }
  }

  return {
    isError: false,
    payload,
    errorMessage: null,
  };
}

/**
 * Attempts to extract a kernel slug from a search_notebooks(mine=true) payload.
 * @param {unknown} payload
 * @returns {string | null}
 */
export function extractFirstKernelSlug(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.kernels)
      ? payload.kernels
      : Array.isArray(payload.notebooks)
        ? payload.notebooks
        : Array.isArray(payload.items)
          ? payload.items
          : [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.kernelSlug === 'string' && item.kernelSlug.trim()) {
      return item.kernelSlug.trim();
    }
    if (typeof item.slug === 'string' && item.slug.trim()) {
      const ref = item.slug.trim();
      return ref.includes('/') ? ref.split('/').pop() : ref;
    }
    if (typeof item.ref === 'string' && item.ref.trim()) {
      const ref = item.ref.trim();
      return ref.includes('/') ? ref.split('/').pop() : ref;
    }
  }
  return null;
}

/**
 * Wraps an MCP client to strictly allow only read-only pre-flight tools.
 * Rejects write calls (e.g. save_notebook) and disabled tools (e.g. authorize).
 *
 * @param {{ callTool: (providerId: string, call: { name: string, arguments: object }) => Promise<unknown> }} client
 */
export function createReadOnlyPreflightClient(client) {
  if (!client || typeof client.callTool !== 'function') {
    throw new TypeError('MCP client must provide a `callTool(providerId, functionCall)` method.');
  }

  return {
    async callTool(providerId, functionCall) {
      const toolName = functionCall?.name;
      if (DISABLED_TOOL_SET.has(toolName)) {
        throw new Error(
          `Tool \`${toolName}\` is disabled because of a known MCP CallToolResult["content"] contract mismatch. Rotate credentials out-of-band in workspace integration settings.`,
        );
      }
      if (!ALLOWED_READ_ONLY_SET.has(toolName)) {
        throw new Error(
          `Pre-flight health check only permits read-only tools (${PREFLIGHT_READ_ONLY_TOOLS.join(', ')}). Refused to call \`${toolName}\`.`,
        );
      }
      return client.callTool(providerId, functionCall);
    },
  };
}

/**
 * Runs the read-only Kaggle MCP pre-flight health check:
 *   1. get_user_profile
 *   2. search_notebooks(mine=true)
 *   3. get_notebook_info
 *
 * Never invokes write operations (`save_notebook`) or the broken `authorize` tool.
 *
 * @param {{ callTool: Function }} client
 * @param {object} [options]
 * @param {string} [options.providerId]
 * @param {string} [options.userName]
 * @param {string} [options.kernelSlug]
 * @param {string} [options.checkedAt]
 */
export async function runPreflightCheck(client, options = {}) {
  const providerId = options.providerId || KAGGLE_MCP_PROVIDER_ID;
  const userName = options.userName || 'kishoreafk';
  const explicitKernelSlug =
    typeof options.kernelSlug === 'string' && options.kernelSlug.trim()
      ? options.kernelSlug.trim()
      : null;
  const checkedAt = options.checkedAt || new Date().toISOString();

  const readOnlyClient = createReadOnlyPreflightClient(client);
  const probes = [];

  async function executeProbe(toolName, args) {
    try {
      const rawResponse = await readOnlyClient.callTool(providerId, {
        name: toolName,
        arguments: args,
      });
      const normalized = normalizeMcpResponse(rawResponse);
      if (normalized.isError) {
        const classified = classifyPreflightError(normalized.errorMessage, {
          tool: toolName,
          providerId,
        });
        return {
          ok: false,
          payload: null,
          record: {
            tool: toolName,
            status: 'failed',
            category: classified.category,
            message: classified.message,
            remediation: classified.remediation,
          },
        };
      }
      return {
        ok: true,
        payload: normalized.payload,
        record: {
          tool: toolName,
          status: 'passed',
          category: null,
          message: 'OK',
          remediation: null,
        },
      };
    } catch (error) {
      const classified = classifyPreflightError(error, {
        tool: toolName,
        providerId,
      });
      return {
        ok: false,
        payload: null,
        record: {
          tool: toolName,
          status: 'failed',
          category: classified.category,
          message: classified.message,
          remediation: classified.remediation,
        },
      };
    }
  }

  // Probe 1: get_user_profile (verifies network reachability and Kaggle API identity)
  const profileProbe = await executeProbe('get_user_profile', {
    request: {
      userName,
      hasUserName: true,
      userIdentifierCase: 'UserName',
    },
  });
  probes.push(profileProbe.record);

  // If network is unreachable, short-circuit remaining probes with clear diagnostics
  if (
    !profileProbe.ok &&
    profileProbe.record.category === ERROR_CATEGORIES.NETWORK_REACHABILITY
  ) {
    probes.push(
      {
        tool: 'search_notebooks',
        status: 'skipped',
        category: ERROR_CATEGORIES.NETWORK_REACHABILITY,
        message: 'Skipped because get_user_profile failed due to network reachability.',
        remediation: null,
      },
      {
        tool: 'get_notebook_info',
        status: 'skipped',
        category: ERROR_CATEGORIES.NETWORK_REACHABILITY,
        message: 'Skipped because get_user_profile failed due to network reachability.',
        remediation: null,
      },
    );
  } else {
    // Probe 2: search_notebooks(mine=true) (verifies authenticated user session)
    const searchProbe = await executeProbe('search_notebooks', {
      request: {
        mine: true,
        hasMine: true,
      },
    });
    probes.push(searchProbe.record);

    // Probe 3: get_notebook_info (verifies kernels.get permission)
    const discoveredSlug = searchProbe.ok ? extractFirstKernelSlug(searchProbe.payload) : null;
    const usingSyntheticSlug = !explicitKernelSlug && !discoveredSlug;
    const targetKernelSlug =
      explicitKernelSlug || discoveredSlug || DEFAULT_SYNTHETIC_KERNEL_SLUG;

    const infoProbe = await executeProbe('get_notebook_info', {
      request: {
        userName,
        kernelSlug: targetKernelSlug,
      },
    });

    // If we had to use a synthetic fallback slug because the authenticated account has no
    // notebooks yet, a 404 Not Found confirms auth + kernels.get permission succeeded.
    if (
      !infoProbe.ok &&
      usingSyntheticSlug &&
      searchProbe.ok &&
      NOT_FOUND_PATTERN.test(infoProbe.record.message)
    ) {
      probes.push({
        tool: 'get_notebook_info',
        status: 'passed',
        category: null,
        message: `Authenticated kernels.get probe confirmed (synthetic slug "${targetKernelSlug}" returned 404).`,
        remediation: null,
      });
    } else {
      probes.push(infoProbe.record);
    }
  }

  const failedProbes = probes.filter((probe) => probe.status === 'failed');
  const passedProbes = probes.filter((probe) => probe.status === 'passed');
  const skippedProbes = probes.filter((probe) => probe.status === 'skipped');

  const remediation = Array.from(
    new Set(
      failedProbes
        .map((probe) => probe.remediation)
        .filter((item) => typeof item === 'string' && item.length > 0),
    ),
  );

  const primaryCategory = failedProbes.length > 0 ? failedProbes[0].category : null;

  const report = {
    status: failedProbes.length === 0 ? 'passed' : 'failed',
    providerId,
    userName,
    checkedAt,
    readOnly: true,
    authorizeToolDisabled: true,
    probes,
    summary: {
      passed: passedProbes.length,
      failed: failedProbes.length,
      skipped: skippedProbes.length,
      primaryCategory,
      categories: Array.from(
        new Set(failedProbes.map((probe) => probe.category).filter(Boolean)),
      ),
      remediation,
    },
  };

  return redactSecrets(report);
}

/**
 * Formats a redacted PreflightReport into a concise operator-friendly summary.
 * @param {object} report
 * @returns {string}
 */
export function formatPreflightReport(report) {
  const safe = redactSecrets(report);
  const lines = [
    `Kaggle MCP Pre-flight Status: ${safe.status.toUpperCase()}`,
    `Provider ID: ${safe.providerId}`,
    `User: ${safe.userName}`,
    `Checked At: ${safe.checkedAt}`,
    `Read-only probes: yes | authorize tool disabled: yes`,
    '',
    'Probe Results:',
  ];

  for (const probe of safe.probes || []) {
    const categoryTag = probe.category ? ` [${probe.category}]` : '';
    lines.push(
      `  - ${probe.tool}: ${probe.status.toUpperCase()}${categoryTag} — ${probe.message}`,
    );
  }

  if (safe.summary?.remediation?.length > 0) {
    lines.push('', 'Remediation Steps:');
    safe.summary.remediation.forEach((step, idx) => {
      lines.push(`  ${idx + 1}. ${step}`);
    });
  }

  return redactString(lines.join('\n'));
}
