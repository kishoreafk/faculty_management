# Kaggle MCP Authentication & Pre-flight Health Check Runbook

This runbook covers out-of-band credential provisioning/rotation and pre-flight health checks for the workspace Kaggle MCP integration.

- **MCP Provider ID:** `52bedbf9-9459-42be-a81f-2f4a8bbb4f45`
- **Target Kaggle Account:** `kishoreafk` (`user_id: 26248032`)
- **Automation Package:** `automation/kaggle-mcp/`

---

## 1. Out-of-Band Credential Rotation (Replacing `authorize`)

The Kaggle MCP `authorize` tool is **disabled in automation** due to a server/client contract mismatch where the MCP server returns a JSON string instead of `ArrayList<McpSchema$Content>` on `CallToolResult["content"]` (causing a Jackson `JsonToken.VALUE_STRING` deserialization failure).

All credential provisioning and rotation for provider `52bedbf9-9459-42be-a81f-2f4a8bbb4f45` MUST be performed **out-of-band** in workspace MCP integration settings:

1. In Kaggle (**Account -> Settings -> API**), generate or locate a valid user API token for `kishoreafk` with **kernel read, write, and execution scopes** (`kernels.get`, `kernels.list`, `kernels.push`).
2. Open the workspace **Integrations / MCP Provider Settings** for provider `52bedbf9-9459-42be-a81f-2f4a8bbb4f45`.
3. Update the stored Kaggle credentials out-of-band and save the provider configuration.
4. Do **not** invoke the `authorize` MCP tool.
5. Do **not** commit Kaggle credentials, API tokens, `kaggle.json`, or `.env` files into the `faculty_management` repository.

---

## 2. Pre-flight Health Check

Every automated notebook sync (`save_notebook`) MUST run the read-only pre-flight health check first (`automation/kaggle-mcp/preflight.mjs` / `syncNotebookWithPreflight`).

### Read-Only Probes Executed
1. `get_user_profile` (`userName: "kishoreafk"`) — verifies network reachability and Kaggle API identity.
2. `search_notebooks` (`mine: true`) — verifies an active, authenticated user session.
3. `get_notebook_info` (`userName`, `kernelSlug`) — verifies `kernels.get` metadata read permission.

Pre-flight verification enforces a strict **read-only client guard** that blocks `save_notebook`, `authorize`, and any non-read-only tool.

### Error Classification & Remediation

| Category | Typical Symptoms | Operator Action |
|---|---|---|
| `network_reachability` | `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`, `fetch failed`, HTTP 502/503/504 | Check outbound network/DNS reachability and MCP server availability for provider `52bedbf9-9459-42be-a81f-2f4a8bbb4f45`. |
| `missing_authentication` | `Unauthenticated`, HTTP `401`, expired/invalid token | Rotate Kaggle user credentials out-of-band in workspace MCP integration settings for provider `52bedbf9-9459-42be-a81f-2f4a8bbb4f45`. |
| `missing_kernel_permissions` | `Permission 'kernels.get' was denied`, HTTP `403`, missing scope | Re-issue a Kaggle credential with kernel read, write, and execution scopes and update provider `52bedbf9-9459-42be-a81f-2f4a8bbb4f45` out-of-band. |
| `mcp_contract_mismatch` | `CallToolResult["content"]` / `McpSchema$Content` deserialization error | Do not call `authorize`; rotate credentials out-of-band in workspace settings. |

---

## 3. Running Locally & Verifying

### Run the automated test suite
```bash
npm run test:kaggle-mcp
```

### Run the pre-flight CLI against a recorded MCP probe fixture
```bash
node automation/kaggle-mcp/cli.mjs \
  --mode preflight \
  --user kishoreafk \
  --replay /path/to/probe-responses.json \
  --output /tmp/kaggle-preflight-report.json
```

### Guarded Notebook Sync (`syncNotebookWithPreflight`)
In code, call `syncNotebookWithPreflight(mcpClient, notebookDefinition, options)` from `automation/kaggle-mcp/index.mjs`:
- Validates the notebook definition (valid `owner/slug`, allowed `language`/`kernelType`/`kernelExecutionType`, non-empty explicit `datasetDataSources` in `owner/dataset` format, and no embedded credentials).
- Executes read-only pre-flight probes and records redacted status in the run output.
- Halts before `save_notebook` whenever validation or pre-flight fails.

---

## 4. Guardrails

- Production application directories (`backend/`, `frontend/`, `database/`) are strictly out of scope for Kaggle notebook automation.
- All pre-flight reports and error logs are scrubbed via `redactSecrets` so API tokens, `Bearer` headers, `KGAT_*` tokens, and `KAGGLE_KEY` values are never printed.
- Automated notebook execution is restricted to validated notebook definitions with explicit Kaggle dataset bindings.
