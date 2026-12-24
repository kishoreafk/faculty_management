import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  ERROR_CATEGORIES,
  KAGGLE_MCP_PROVIDER_ID,
  classifyPreflightError,
  createReadOnlyPreflightClient,
  formatPreflightReport,
  redactSecrets,
  runPreflightCheck,
  syncNotebookWithPreflight,
  validateNotebookDefinition,
} from '../index.mjs';
import { main as runCli } from '../cli.mjs';

const VALID_NOTEBOOK = {
  slug: 'kishoreafk/faculty-analytics-kernel',
  text: 'import pandas as pd\nprint("Validated notebook run")',
  language: 'python',
  kernelType: 'notebook',
  kernelExecutionType: 'SaveAndRunAll',
  datasetDataSources: ['kishoreafk/faculty-metrics-dataset'],
};

function createMockMcpClient(handlers) {
  const calls = [];
  return {
    calls,
    async callTool(providerId, functionCall) {
      calls.push({ providerId, name: functionCall.name, arguments: functionCall.arguments });
      const handler = handlers[functionCall.name];
      if (!handler) {
        throw new Error(`Unexpected MCP tool call: ${functionCall.name}`);
      }
      return typeof handler === 'function' ? handler(functionCall.arguments, providerId) : handler;
    },
  };
}

describe('Kaggle MCP error classification', () => {
  it('classifies network reachability errors', () => {
    const err = Object.assign(new Error('connect ECONNREFUSED 104.18.0.1:443'), {
      code: 'ECONNREFUSED',
    });
    const classified = classifyPreflightError(err, { tool: 'get_user_profile' });
    assert.equal(classified.category, ERROR_CATEGORIES.NETWORK_REACHABILITY);
    assert.match(classified.remediation, /Network reachability/i);
  });

  it('classifies missing authentication errors', () => {
    const classified = classifyPreflightError(
      { is_error: true, error_message: 'Unauthenticated' },
      { tool: 'search_notebooks' },
    );
    assert.equal(classified.category, ERROR_CATEGORIES.MISSING_AUTHENTICATION);
    assert.match(classified.remediation, /out-of-band/i);
    assert.match(classified.remediation, new RegExp(KAGGLE_MCP_PROVIDER_ID));
  });

  it('classifies missing kernel permissions errors', () => {
    const classified = classifyPreflightError(
      { is_error: true, error_message: "Permission 'kernels.get' was denied" },
      { tool: 'get_notebook_info' },
    );
    assert.equal(classified.category, ERROR_CATEGORIES.MISSING_KERNEL_PERMISSIONS);
    assert.match(classified.remediation, /kernels\.get/i);
  });

  it('classifies authorize CallToolResult["content"] deserialization mismatch', () => {
    const classified = classifyPreflightError(
      'MCP CallTool RPC failed: Cannot deserialize value of type `java.util.ArrayList<io.modelcontextprotocol.spec.McpSchema$Content>` from String value (token `JsonToken.VALUE_STRING`) through reference chain: io.modelcontextprotocol.spec.McpSchema$CallToolResult["content"]',
      { tool: 'authorize' },
    );
    assert.equal(classified.category, ERROR_CATEGORIES.MCP_CONTRACT_MISMATCH);
    assert.match(classified.remediation, /Do not call the broken `authorize` tool/i);
  });
});

describe('Secret redaction', () => {
  it('redacts tokens, auth headers, Kaggle keys, and sensitive object properties', () => {
    const dirty = {
      status: 'failed',
      apiKey: 'super-secret-api-key',
      nested: {
        kaggle_key: '1234567890abcdef',
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
      },
      message:
        'Auth failed with Bearer tok_live_99999999 and KGAT_abcdefghijklmnop and KAGGLE_KEY=mysecret123?token=abc123',
    };

    const sanitized = redactSecrets(dirty);
    const serialized = JSON.stringify(sanitized);

    assert.equal(sanitized.apiKey, '[REDACTED]');
    assert.equal(sanitized.nested.kaggle_key, '[REDACTED]');
    assert.equal(sanitized.nested.authorization, '[REDACTED]');
    assert.doesNotMatch(serialized, /super-secret-api-key/);
    assert.doesNotMatch(serialized, /1234567890abcdef/);
    assert.doesNotMatch(serialized, /tok_live_99999999/);
    assert.doesNotMatch(serialized, /KGAT_abcdefghijklmnop/);
    assert.doesNotMatch(serialized, /mysecret123/);
    assert.doesNotMatch(serialized, /abc123/);
  });
});

describe('Read-only pre-flight guard', () => {
  it('blocks save_notebook and disabled authorize tool during pre-flight', async () => {
    const mockClient = createMockMcpClient({});
    const guarded = createReadOnlyPreflightClient(mockClient);

    await assert.rejects(
      () => guarded.callTool(KAGGLE_MCP_PROVIDER_ID, { name: 'save_notebook', arguments: {} }),
      /only permits read-only tools/i,
    );

    await assert.rejects(
      () => guarded.callTool(KAGGLE_MCP_PROVIDER_ID, { name: 'authorize', arguments: {} }),
      /disabled/i,
    );

    assert.equal(mockClient.calls.length, 0);
  });
});

describe('runPreflightCheck', () => {
  it('reproduces live unauthenticated session and reports both missing auth and missing kernel permissions', async () => {
    const client = createMockMcpClient({
      get_user_profile: {
        result: {
          is_error: false,
          content_json: JSON.stringify({
            result: JSON.stringify({ user_id: 26248032, user_name: 'kishoreafk' }),
          }),
        },
      },
      search_notebooks: {
        result: {
          is_error: true,
          error_message: 'Unauthenticated',
        },
      },
      get_notebook_info: {
        result: {
          is_error: true,
          error_message: "Permission 'kernels.get' was denied",
        },
      },
    });

    const report = await runPreflightCheck(client, {
      userName: 'kishoreafk',
      checkedAt: '2026-12-24T00:00:00.000Z',
    });

    assert.equal(report.status, 'failed');
    assert.equal(report.readOnly, true);
    assert.equal(report.authorizeToolDisabled, true);
    assert.deepEqual(
      client.calls.map((c) => c.name),
      ['get_user_profile', 'search_notebooks', 'get_notebook_info'],
    );
    assert.equal(report.probes[0].status, 'passed');
    assert.equal(report.probes[1].category, ERROR_CATEGORIES.MISSING_AUTHENTICATION);
    assert.equal(report.probes[2].category, ERROR_CATEGORIES.MISSING_KERNEL_PERMISSIONS);
    assert.equal(report.summary.failed, 2);
    assert.ok(report.summary.remediation.length >= 2);

    const formatted = formatPreflightReport(report);
    assert.match(formatted, /Kaggle MCP Pre-flight Status: FAILED/);
    assert.match(formatted, /missing_authentication/);
    assert.match(formatted, /missing_kernel_permissions/);
  });

  it('short-circuits remaining probes on network reachability failure', async () => {
    const client = createMockMcpClient({
      get_user_profile: () => {
        const err = new Error('fetch failed: ETIMEDOUT');
        err.code = 'ETIMEDOUT';
        throw err;
      },
    });

    const report = await runPreflightCheck(client, { userName: 'kishoreafk' });

    assert.equal(report.status, 'failed');
    assert.equal(report.summary.primaryCategory, ERROR_CATEGORIES.NETWORK_REACHABILITY);
    assert.equal(report.probes[0].status, 'failed');
    assert.equal(report.probes[1].status, 'skipped');
    assert.equal(report.probes[2].status, 'skipped');
    assert.deepEqual(
      client.calls.map((c) => c.name),
      ['get_user_profile'],
    );
  });

  it('passes when all read-only probes succeed and discovers kernelSlug dynamically', async () => {
    const client = createMockMcpClient({
      get_user_profile: {
        is_error: false,
        content_json: JSON.stringify({ result: JSON.stringify({ user_name: 'kishoreafk' }) }),
      },
      search_notebooks: {
        is_error: false,
        content_json: JSON.stringify({
          result: JSON.stringify({
            kernels: [{ ref: 'kishoreafk/faculty-analytics-kernel' }],
          }),
        }),
      },
      get_notebook_info: (args) => {
        assert.equal(args.request.kernelSlug, 'faculty-analytics-kernel');
        return { is_error: false, content_json: JSON.stringify({ result: '{"ok":true}' }) };
      },
    });

    const report = await runPreflightCheck(client, { userName: 'kishoreafk' });
    assert.equal(report.status, 'passed');
    assert.equal(report.summary.passed, 3);
    assert.equal(report.summary.failed, 0);
  });

  it('treats 404 on synthetic fallback probe slug as passed when authenticated account has zero notebooks', async () => {
    const client = createMockMcpClient({
      get_user_profile: { is_error: false, content_json: '{"result":"{}"}' },
      search_notebooks: { is_error: false, content_json: '{"result":"[]"}' },
      get_notebook_info: { is_error: true, error_message: '404 Not Found' },
    });

    const report = await runPreflightCheck(client, { userName: 'kishoreafk' });
    assert.equal(report.status, 'passed');
    assert.equal(report.probes[2].status, 'passed');
  });
});

describe('validateNotebookDefinition & syncNotebookWithPreflight', () => {
  it('rejects notebook definitions missing explicit dataset bindings or containing secrets', () => {
    const missingDatasets = validateNotebookDefinition({
      ...VALID_NOTEBOOK,
      datasetDataSources: [],
    });
    assert.equal(missingDatasets.valid, false);
    assert.match(missingDatasets.errors.join(' '), /datasetDataSources/);

    const embeddedSecret = validateNotebookDefinition({
      ...VALID_NOTEBOOK,
      text: 'token = "KGAT_1234567890abcdef"',
    });
    assert.equal(embeddedSecret.valid, false);
    assert.match(embeddedSecret.errors.join(' '), /embedded credentials/i);
  });

  it('blocks save_notebook when pre-flight fails against an unauthenticated session', async () => {
    let saveCalled = false;
    const client = createMockMcpClient({
      get_user_profile: { is_error: false, content_json: '{"result":"{}"}' },
      search_notebooks: {
        is_error: true,
        error_message: 'Unauthenticated (Bearer secret_token_xyz12345)',
      },
      get_notebook_info: {
        is_error: true,
        error_message: "Permission 'kernels.get' was denied",
      },
      save_notebook: () => {
        saveCalled = true;
        return { is_error: false };
      },
    });

    const result = await syncNotebookWithPreflight(client, VALID_NOTEBOOK);

    assert.equal(result.status, 'blocked');
    assert.equal(result.reason, 'preflight_failed');
    assert.equal(saveCalled, false);
    assert.equal(result.saveResult, null);
    assert.equal(result.preflight.status, 'failed');
    assert.ok(result.remediation.length > 0);
    assert.doesNotMatch(JSON.stringify(result), /secret_token_xyz12345/);
  });

  it('executes save_notebook only after pre-flight passes and definition is valid', async () => {
    const client = createMockMcpClient({
      get_user_profile: { is_error: false, content_json: '{"result":"{}"}' },
      search_notebooks: { is_error: false, content_json: '{"result":"[]"}' },
      get_notebook_info: { is_error: false, content_json: '{"result":"{}"}' },
      save_notebook: (args) => {
        assert.equal(args.request.slug, VALID_NOTEBOOK.slug);
        assert.deepEqual(args.request.datasetDataSources, VALID_NOTEBOOK.datasetDataSources);
        return { is_error: false, content_json: '{"result":"{\\"versionNumber\\":1}"}' };
      },
    });

    const result = await syncNotebookWithPreflight(client, VALID_NOTEBOOK);

    assert.equal(result.status, 'succeeded');
    assert.equal(result.preflight.status, 'passed');
    assert.equal(result.saveResult.status, 'passed');
    assert.deepEqual(
      client.calls.map((c) => c.name),
      ['get_user_profile', 'search_notebooks', 'get_notebook_info', 'save_notebook'],
    );
  });
});

describe('CLI integration', () => {
  it('exits 1 and writes redacted report for unauthenticated replay fixture', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kaggle-mcp-cli-'));
    try {
      const replayPath = join(workDir, 'unauth-replay.json');
      const outputPath = join(workDir, 'report.json');
      await writeFile(
        replayPath,
        JSON.stringify({
          get_user_profile: { is_error: false, content_json: '{"result":"{\\"user_id\\":26248032}"}' },
          search_notebooks: { is_error: true, error_message: 'Unauthenticated' },
          get_notebook_info: { is_error: true, error_message: "Permission 'kernels.get' was denied" },
        }),
      );

      const exitCode = await runCli([
        '--mode',
        'preflight',
        '--user',
        'kishoreafk',
        '--replay',
        replayPath,
        '--output',
        outputPath,
        '--json',
      ]);

      assert.equal(exitCode, 1);
      const saved = JSON.parse(await readFile(outputPath, 'utf8'));
      assert.equal(saved.status, 'failed');
      assert.equal(saved.providerId, KAGGLE_MCP_PROVIDER_ID);
      assert.equal(saved.summary.failed, 2);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
