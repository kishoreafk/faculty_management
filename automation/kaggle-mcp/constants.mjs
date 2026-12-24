export const KAGGLE_MCP_PROVIDER_ID = '52bedbf9-9459-42be-a81f-2f4a8bbb4f45';

export const PREFLIGHT_READ_ONLY_TOOLS = Object.freeze([
  'get_user_profile',
  'search_notebooks',
  'get_notebook_info',
]);

export const DISABLED_TOOLS = Object.freeze([
  'authorize',
]);

export const WRITE_TOOLS = Object.freeze([
  'save_notebook',
]);

export const ERROR_CATEGORIES = Object.freeze({
  NETWORK_REACHABILITY: 'network_reachability',
  MISSING_AUTHENTICATION: 'missing_authentication',
  MISSING_KERNEL_PERMISSIONS: 'missing_kernel_permissions',
  MCP_CONTRACT_MISMATCH: 'mcp_contract_mismatch',
  UNKNOWN_ERROR: 'unknown_error',
});

export const DEFAULT_SYNTHETIC_KERNEL_SLUG = 'preflight-health-probe';
