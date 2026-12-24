const SLUG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]*\/[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const ALLOWED_LANGUAGES = new Set(['python', 'r', 'rmarkdown']);
const ALLOWED_KERNEL_TYPES = new Set(['notebook', 'script']);
const ALLOWED_EXECUTION_TYPES = new Set(['SaveAndRunAll', 'SaveVersion']);

const EMBEDDED_SECRET_PATTERNS = [
  /\bKGAT_[A-Za-z0-9_-]{8,}\b/,
  /\bKAGGLE_KEY\s*=\s*["'][^"']+["']/,
  /\bKAGGLE_API_TOKEN\s*=\s*["'][^"']+["']/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
];

/**
 * Validates a notebook definition before allowing any Kaggle MCP write/execution call.
 * Enforces explicit dataset bindings and rejects embedded credentials.
 *
 * @param {object} definition
 * @returns {{ valid: boolean, errors: string[], normalized?: object }}
 */
export function validateNotebookDefinition(definition) {
  const errors = [];

  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    return {
      valid: false,
      errors: ['Notebook definition must be a non-null object.'],
    };
  }

  if (typeof definition.slug !== 'string' || !SLUG_PATTERN.test(definition.slug.trim())) {
    errors.push(
      'Notebook `slug` must be a valid Kaggle reference in `owner/kernel-slug` format.',
    );
  }

  if (typeof definition.text !== 'string' || definition.text.trim().length === 0) {
    errors.push('Notebook `text` must be a non-empty string containing notebook code or JSON.');
  } else if (EMBEDDED_SECRET_PATTERNS.some((pattern) => pattern.test(definition.text))) {
    errors.push(
      'Notebook `text` appears to contain embedded credentials or API tokens. Remove secrets before syncing.',
    );
  }

  const language = typeof definition.language === 'string' ? definition.language.trim().toLowerCase() : '';
  if (!ALLOWED_LANGUAGES.has(language)) {
    errors.push(
      `Notebook \`language\` must be one of: ${Array.from(ALLOWED_LANGUAGES).join(', ')}.`,
    );
  }

  const kernelType =
    typeof definition.kernelType === 'string' ? definition.kernelType.trim().toLowerCase() : '';
  if (!ALLOWED_KERNEL_TYPES.has(kernelType)) {
    errors.push(
      `Notebook \`kernelType\` must be one of: ${Array.from(ALLOWED_KERNEL_TYPES).join(', ')}.`,
    );
  }

  const kernelExecutionType =
    definition.kernelExecutionType === undefined
      ? 'SaveAndRunAll'
      : String(definition.kernelExecutionType).trim();
  if (!ALLOWED_EXECUTION_TYPES.has(kernelExecutionType)) {
    errors.push(
      `Notebook \`kernelExecutionType\` must be one of: ${Array.from(ALLOWED_EXECUTION_TYPES).join(', ')}.`,
    );
  }

  if (!Array.isArray(definition.datasetDataSources) || definition.datasetDataSources.length === 0) {
    errors.push(
      'Notebook `datasetDataSources` must be a non-empty array of explicit Kaggle dataset bindings (`owner/dataset-slug`).',
    );
  } else {
    const invalidDatasets = definition.datasetDataSources.filter(
      (ds) => typeof ds !== 'string' || !SLUG_PATTERN.test(ds.trim()),
    );
    if (invalidDatasets.length > 0) {
      errors.push(
        'Every entry in `datasetDataSources` must be a valid Kaggle dataset reference in `owner/dataset-slug` format.',
      );
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      slug: definition.slug.trim(),
      hasSlug: true,
      text: definition.text,
      hasText: true,
      language,
      hasLanguage: true,
      kernelType,
      hasKernelType: true,
      kernelExecutionType,
      hasKernelExecutionType: true,
      datasetDataSources: definition.datasetDataSources.map((ds) => ds.trim()),
    },
  };
}
