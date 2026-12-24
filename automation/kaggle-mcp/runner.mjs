import { DISABLED_TOOLS, KAGGLE_MCP_PROVIDER_ID } from './constants.mjs';
import { classifyPreflightError } from './classifier.mjs';
import {
  formatPreflightReport,
  normalizeMcpResponse,
  runPreflightCheck,
} from './preflight.mjs';
import { redactSecrets } from './redact.mjs';
import { validateNotebookDefinition } from './validator.mjs';

const DISABLED_TOOL_SET = new Set(DISABLED_TOOLS);

/**
 * Executes a guarded Kaggle notebook sync (`save_notebook`):
 *   1. Validates the notebook definition (including explicit dataset bindings and no embedded secrets).
 *   2. Runs the read-only pre-flight health check (`get_user_profile`, `search_notebooks(mine=true)`, `get_notebook_info`).
 *   3. Records redacted pre-flight status in the run output.
 *   4. Blocks `save_notebook` if validation or pre-flight fails, returning exact remediation steps.
 *
 * @param {{ callTool: Function }} client
 * @param {object} notebookDefinition
 * @param {object} [options]
 * @param {string} [options.providerId]
 * @param {string} [options.userName]
 * @param {string} [options.kernelSlug]
 * @param {string} [options.checkedAt]
 */
export async function syncNotebookWithPreflight(client, notebookDefinition, options = {}) {
  if (!client || typeof client.callTool !== 'function') {
    throw new TypeError('MCP client must provide a `callTool(providerId, functionCall)` method.');
  }

  const providerId = options.providerId || KAGGLE_MCP_PROVIDER_ID;

  // Guardrail 1: Restrict automated notebook execution to validated definitions with explicit dataset bindings
  const validation = validateNotebookDefinition(notebookDefinition);
  if (!validation.valid) {
    return redactSecrets({
      status: 'blocked',
      reason: 'invalid_notebook_definition',
      providerId,
      preflight: null,
      validationErrors: validation.errors,
      saveResult: null,
      remediation: [
        'Fix the notebook definition validation errors (ensure valid slug, language, kernelType, explicit datasetDataSources bindings, and no embedded secrets) before retrying.',
      ],
    });
  }

  const [slugOwner, slugName] = validation.normalized.slug.split('/');
  const userName = options.userName || slugOwner;
  const kernelSlug = options.kernelSlug || slugName;

  // Guardrail 2: Always run read-only pre-flight check before any save_notebook write call
  const preflight = await runPreflightCheck(client, {
    providerId,
    userName,
    kernelSlug,
    checkedAt: options.checkedAt,
  });

  const formattedReport = formatPreflightReport(preflight);

  if (preflight.status !== 'passed') {
    return redactSecrets({
      status: 'blocked',
      reason: 'preflight_failed',
      providerId,
      preflight,
      saveResult: null,
      remediation: preflight.summary.remediation,
      formattedReport,
    });
  }

  // Guardrail 3: Never invoke disabled tools such as `authorize`
  const writeToolName = 'save_notebook';
  if (DISABLED_TOOL_SET.has(writeToolName)) {
    throw new Error(`Tool \`${writeToolName}\` is disabled.`);
  }

  try {
    const rawSaveResponse = await client.callTool(providerId, {
      name: writeToolName,
      arguments: {
        request: validation.normalized,
      },
    });
    const normalizedSave = normalizeMcpResponse(rawSaveResponse);

    if (normalizedSave.isError) {
      const classified = classifyPreflightError(normalizedSave.errorMessage, {
        tool: writeToolName,
        providerId,
      });
      return redactSecrets({
        status: 'failed',
        reason: 'save_notebook_failed',
        providerId,
        preflight,
        saveResult: {
          status: 'failed',
          category: classified.category,
          message: classified.message,
        },
        remediation: [classified.remediation],
        formattedReport,
      });
    }

    return redactSecrets({
      status: 'succeeded',
      reason: null,
      providerId,
      preflight,
      saveResult: {
        status: 'passed',
        slug: validation.normalized.slug,
        datasetDataSources: validation.normalized.datasetDataSources,
        payload: normalizedSave.payload,
      },
      remediation: [],
      formattedReport,
    });
  } catch (error) {
    const classified = classifyPreflightError(error, {
      tool: writeToolName,
      providerId,
    });
    return redactSecrets({
      status: 'failed',
      reason: 'save_notebook_error',
      providerId,
      preflight,
      saveResult: {
        status: 'failed',
        category: classified.category,
        message: classified.message,
      },
      remediation: [classified.remediation],
      formattedReport,
    });
  }
}
