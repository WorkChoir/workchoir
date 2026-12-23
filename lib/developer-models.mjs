import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from './store.mjs';

const modelId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(value);
const levels = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const invalid = () => new AppError(400, 'invalid_developer_model', 'Choose an available Codex model and a supported reasoning level.');

// Only project the visible IDs and bounded reasoning choices. The raw catalog
// can include account information and model instructions.
export async function developerModels(catalog) {
  if (catalog === undefined) {
    try {
      const file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'models_cache.json');
      const info = await lstat(file);
      if (!info.isFile() || info.size > 16_000_000) return [];
      catalog = JSON.parse(await readFile(file, 'utf8')).models;
    } catch { return []; }
  }
  if (!Array.isArray(catalog)) return [];
  const visible = new Map();
  for (const model of catalog) {
    if (model?.visibility !== 'list' || !modelId(model.slug) || visible.has(model.slug)) continue;
    const values = Array.isArray(model.supported_reasoning_levels) ? model.supported_reasoning_levels : [];
    const efforts = [...new Set(values.map(value => value?.effort).filter(effort => levels.has(effort)))];
    visible.set(model.slug, { model: model.slug, efforts });
    if (visible.size === 64) break;
  }
  return [...visible.values()];
}

export function developerSelection(input, models, prior) {
  if (input.developerModel === undefined) return prior ? { developerModel: prior } : {};
  if (input.developerModel === null) return {};
  const { model, reasoningEffort } = input.developerModel;
  const entry = models?.find(item => item.model === model);
  if (!entry || !modelId(model) || (reasoningEffort !== undefined && !entry.efforts.includes(reasoningEffort))) throw invalid();
  return { developerModel: { model, ...(reasoningEffort && { reasoningEffort }) } };
}

export function modelArguments(selection) {
  if (!selection) return [];
  const { model, reasoningEffort } = selection;
  if (!modelId(model) || (reasoningEffort !== undefined && !levels.has(reasoningEffort))) throw invalid();
  return ['--model', model, ...(reasoningEffort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(reasoningEffort)] : [])];
}
