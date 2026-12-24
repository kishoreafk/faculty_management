#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { KAGGLE_MCP_PROVIDER_ID } from './constants.mjs';
import { formatPreflightReport, runPreflightCheck } from './preflight.mjs';
import { redactSecrets } from './redact.mjs';
import { syncNotebookWithPreflight } from './runner.mjs';

function parseArgs(argv) {
  const args = {
    mode: 'preflight',
    providerId: KAGGLE_MCP_PROVIDER_ID,
    userName: 'kishoreafk',
    kernelSlug: null,
    replay: null,
    notebook: null,
    output: null,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--mode' && argv[i + 1]) {
      args.mode = argv[++i];
    } else if (token === '--provider-id' && argv[i + 1]) {
      args.providerId = argv[++i];
    } else if (token === '--user' && argv[i + 1]) {
      args.userName = argv[++i];
    } else if (token === '--kernel-slug' && argv[i + 1]) {
      args.kernelSlug = argv[++i];
    } else if (token === '--replay' && argv[i + 1]) {
      args.replay = argv[++i];
    } else if (token === '--notebook' && argv[i + 1]) {
      args.notebook = argv[++i];
    } else if (token === '--output' && argv[i + 1]) {
      args.output = argv[++i];
    } else if (token === '--json') {
      args.json = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    }
  }
  return args;
}

function createReplayClient(replayMap) {
  return {
    async callTool(_providerId, functionCall) {
      const entry = replayMap[functionCall.name];
      if (!entry) {
        return {
          is_error: true,
          error_message: `No replay fixture entry configured for tool "${functionCall.name}".`,
        };
      }
      if (entry.throwError) {
        const err = new Error(entry.throwError.message || String(entry.throwError));
        if (entry.throwError.code) {
          err.code = entry.throwError.code;
        }
        throw err;
      }
      return entry;
    },
  };
}

function printHelp() {
  console.log(`Usage: node automation/kaggle-mcp/cli.mjs [options]

Options:
  --mode <preflight|sync>   Execution mode (default: preflight)
  --provider-id <id>        Kaggle MCP provider ID (default: ${KAGGLE_MCP_PROVIDER_ID})
  --user <username>         Kaggle username to probe (default: kishoreafk)
  --kernel-slug <slug>      Optional kernel slug for get_notebook_info probe
  --replay <path>           JSON file mapping MCP tool names to recorded responses
  --notebook <path>         JSON file containing a validated notebook definition (required for --mode sync)
  --output <path>           Optional path to write redacted JSON run output
  --json                    Print redacted JSON output instead of human-readable text
  -h, --help                Show this help message
`);
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }

  if (!args.replay) {
    console.error(
      'Error: --replay <path> is required when running the standalone CLI outside an active MCP runtime.',
    );
    return 2;
  }

  const replayRaw = await readFile(resolve(args.replay), 'utf8');
  const replayData = JSON.parse(replayRaw);
  const client = createReplayClient(replayData);

  if (args.mode === 'sync') {
    if (!args.notebook) {
      console.error('Error: --notebook <path> is required for --mode sync.');
      return 2;
    }
    const notebookRaw = await readFile(resolve(args.notebook), 'utf8');
    const notebookDefinition = JSON.parse(notebookRaw);
    const result = await syncNotebookWithPreflight(client, notebookDefinition, {
      providerId: args.providerId,
      userName: args.userName,
      kernelSlug: args.kernelSlug,
    });
    const safeResult = redactSecrets(result);

    if (args.output) {
      await writeFile(resolve(args.output), `${JSON.stringify(safeResult, null, 2)}\n`, 'utf8');
    }

    if (args.json) {
      console.log(JSON.stringify(safeResult, null, 2));
    } else if (safeResult.formattedReport) {
      console.log(safeResult.formattedReport);
      console.log(`\nSync Result: ${safeResult.status.toUpperCase()}`);
    } else {
      console.log(JSON.stringify(safeResult, null, 2));
    }

    return safeResult.status === 'succeeded' ? 0 : 1;
  }

  const report = await runPreflightCheck(client, {
    providerId: args.providerId,
    userName: args.userName,
    kernelSlug: args.kernelSlug,
  });
  const safeReport = redactSecrets(report);

  if (args.output) {
    await writeFile(resolve(args.output), `${JSON.stringify(safeReport, null, 2)}\n`, 'utf8');
  }

  if (args.json) {
    console.log(JSON.stringify(safeReport, null, 2));
  } else {
    console.log(formatPreflightReport(safeReport));
  }

  return safeReport.status === 'passed' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error) => {
      console.error(redactSecrets(error));
      process.exitCode = 1;
    });
}
