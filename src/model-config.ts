import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { modelEnvironmentKeys, type Provider } from './types.js';

const formats = {
  codex: {
    fields: { model: '--model <ID>', effort: '-c model_reasoning_effort=<level>', verbosity: '-c model_verbosity=<level>', reasoning_summary: '-c model_reasoning_summary=<mode>', auto_compact_tokens: '-c model_auto_compact_token_limit=<tokens>' },
    effort_levels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  claude: {
    fields: { model: '--model <ID>', effort: '--effort <level>', auto_compact_tokens: '--autocompact <tokens>' },
    effort_levels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
} satisfies Record<Provider, { fields: Record<string, string>; effort_levels: string[] }>;

export interface SavedParameters {
  model?: string;
  effort?: string;
  verbosity?: 'low' | 'medium' | 'high';
  reasoningSummary?: 'auto' | 'concise' | 'detailed' | 'none';
  autoCompactTokens?: number;
}
export interface ModelRequest extends SavedParameters { inheritModelConfig?: boolean }
export interface ModelSnapshot {
  claudeSettings?: Record<string, unknown>;
  environment?: Record<string, string>;
}
export interface ModelEntry { id: string; source: string; efforts?: string[]; supports_verbosity?: boolean }
interface SavedConfiguration {
  defaults: SavedParameters;
  perModel: Record<string, SavedParameters>;
  aliases: Record<string, string>;
  models: ModelEntry[];
  snapshot: ModelSnapshot;
}
type Reader = (path: string) => Promise<string>;

export function modelParameterDescription(provider: Provider) {
  return {
    ...formats[provider],
    model_support: 'Effort support is model-dependent; cached model metadata is checked when available. Account availability is not inferred.',
    defaults: 'New tasks need the model selected by the user in this chat. Only other parameters inherit defaults. Continuation reuses its snapshot.',
    inherit_model_config: 'Only whitelisted model settings are read; permissions, hooks, endpoints and credentials are excluded.',
    unsupported_api_parameters: ['temperature', 'top_p', 'max_tokens'],
  };
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const positive = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const readText: Reader = path => readFile(path, 'utf8');
async function fileRevision(path: string) {
  try {
    const info = await stat(path, { bigint: true });
    return [info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw new Error('Cannot inspect model configuration: ' + path);
  }
}

// Recheck file metadata only on discovery and new tasks. Resumes and workers use the snapshot.
export class ModelConfiguration {
  private readonly cache = new Map<Provider, { revision: string; value: Promise<SavedConfiguration> }>();
  constructor(
    private readonly read: Reader = readText,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly home = homedir(),
  ) {}

  private async data(path: string, toml = false): Promise<Record<string, unknown>> {
    let input: string;
    try { input = await this.read(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw new Error(`Cannot read model configuration: ${path}`); }
    try { return record(toml ? parseToml(input) : JSON.parse(input)); }
    catch { throw new Error(`Cannot parse model configuration: ${path}`); }
  }

  private async load(provider: Provider): Promise<SavedConfiguration> {
    const source = this.sources[provider]();
    const revision = this.read === readText ? (await Promise.all(source.paths.map(fileRevision))).join('|') : 'injected';
    const cached = this.cache.get(provider);
    if (cached?.revision === revision) return cached.value;
    const value = source.load();
    this.cache.set(provider, { revision, value });
    void value.catch(() => {
      if (this.cache.get(provider)?.value === value) this.cache.delete(provider);
    });
    return value;
  }

  private readonly sources = {
    codex: () => {
      const root = this.env.CODEX_HOME ?? join(this.home, '.codex');
      const config = join(root, 'config.toml'), cache = join(root, 'models_cache.json');
      return { paths: [config, cache], load: () => this.loadCodex(config, cache) };
    },
    claude: () => {
      const config = join(this.env.CLAUDE_CONFIG_DIR ?? join(this.home, '.claude'), 'settings.json');
      return { paths: [config], load: () => this.loadClaude(config) };
    },
  } satisfies Record<Provider, () => { paths: string[]; load: () => Promise<SavedConfiguration> }>;

  private async loadCodex(path: string, cachePath: string): Promise<SavedConfiguration> {
    const [config, cache] = await Promise.all([this.data(path, true), this.data(cachePath)]);
    const defaults: SavedParameters = {};
    const names = { model: 'model', effort: 'model_reasoning_effort', verbosity: 'model_verbosity', reasoningSummary: 'model_reasoning_summary', autoCompactTokens: 'model_auto_compact_token_limit' } as const;
    for (const [key, source] of Object.entries(names)) if (config[source] !== undefined) {
      (defaults as Record<string, unknown>)[key] = config[source];
    }
    const models = Array.isArray(cache.models) ? cache.models.flatMap(value => {
      const row = record(value);
      const id = text(row.slug);
      if (!id) return [];
      const efforts = Array.isArray(row.supported_reasoning_levels) ? row.supported_reasoning_levels.flatMap(value => text(record(value).effort) ?? []) : undefined;
      return [{ id, source: 'local_cli_model_cache', efforts, supports_verbosity: typeof row.support_verbosity === 'boolean' ? row.support_verbosity : undefined }];
    }) : [];
    return { defaults, perModel: {}, aliases: {}, models, snapshot: {} };
  }

  private async loadClaude(path: string): Promise<SavedConfiguration> {
    const config = await this.data(path);
    const environment: Record<string, string> = {};
    const configuredEnv = record(config.env);
    for (const key of modelEnvironmentKeys) {
      const value = text(this.env[key]) ?? text(configuredEnv[key]);
      if (value) environment[key] = value;
    }
    const perModel: Record<string, SavedParameters> = {};
    const modelSettings: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(record(config.modelSettings))) {
      const row = record(value);
      const effort = text(row.effortLevel);
      const autoCompactTokens = positive(row.autoCompactWindow);
      perModel[id] = { ...(effort ? { effort } : {}), ...(autoCompactTokens ? { autoCompactTokens } : {}) };
      modelSettings[id] = { ...(effort ? { effortLevel: effort } : {}), ...(autoCompactTokens ? { autoCompactWindow: autoCompactTokens } : {}) };
    }
    const aliases: Record<string, string> = {};
    for (const name of ['opus', 'sonnet', 'haiku', 'fable']) {
      const value = environment[`ANTHROPIC_DEFAULT_${name.toUpperCase()}_MODEL`];
      const matches = Object.keys(perModel).filter(id => id.startsWith('claude-' + name + '-'));
      if (value) aliases[name] = value;
      else if (matches.length === 1) aliases[name] = matches[0]!;
    }
    const model = environment.ANTHROPIC_MODEL ?? text(config.model);
    const claudeSettings: Record<string, unknown> = { modelSettings };
    // Let Claude interpret legacy/default effort semantics instead of applying them to new models ourselves.
    if (text(config.effortLevel)) claudeSettings.effortLevel = config.effortLevel;
    const ids = [...new Set([...Object.keys(perModel), ...Object.values(aliases)])];
    return {
      defaults: { ...(model ? { model } : {}) }, perModel, aliases,
      models: ids.map(id => ({ id, source: Object.hasOwn(perModel, id) ? 'local_model_settings' : 'local_model_alias' })),
      snapshot: { claudeSettings, environment },
    };
  }

  async describe(provider: Provider) {
    const config = await this.load(provider);
    return {
      scope: 'user_model_fields_only', availability: 'not_an_account_availability_probe',
      defaults: config.defaults, per_model: config.perModel, aliases: config.aliases, known_models: config.models,
      claude_legacy_effort: config.snapshot.claudeSettings?.effortLevel,
    };
  }

  async resolve(provider: Provider, request: ModelRequest) {
    const inherited = request.inheritModelConfig !== false;
    const config = inherited ? await this.load(provider) : { defaults: {}, perModel: {}, aliases: {}, models: [], snapshot: {} } satisfies SavedConfiguration;
    const chosen = request.model ?? config.defaults.model;
    if (chosen !== undefined && (typeof chosen !== 'string' || !chosen.trim())) throw new Error('Invalid model ID in task or saved configuration.');
    const model = chosen && Object.hasOwn(config.aliases, chosen) ? config.aliases[chosen] : chosen;
    const selected = model && Object.hasOwn(config.perModel, model) ? config.perModel[model]! : {};
    const sources: Record<string, string> = {};
    const values: SavedParameters = {};
    for (const key of ['model', 'effort', 'verbosity', 'reasoningSummary', 'autoCompactTokens'] as const) {
      const environmentEffort = key === 'effort' && provider === 'claude' ? config.snapshot.environment?.CLAUDE_CODE_EFFORT_LEVEL : undefined;
      if (key === 'effort' && request.effort === undefined && ['auto', 'unset'].includes(environmentEffort ?? '')) {
        sources.effort = 'environment_snapshot_cli_default';
        continue;
      }
      const value = request[key] ?? environmentEffort ?? selected[key] ?? config.defaults[key];
      if (value !== undefined) {
        (values as Record<string, unknown>)[key] = key === 'model' ? model : value;
        sources[key] = request[key] !== undefined ? 'task' : environmentEffort !== undefined ? 'environment_snapshot' : selected[key] !== undefined ? 'saved_model_settings' : 'saved_model_defaults';
      }
    }
    if (values.model && (typeof values.model !== 'string' || values.model.length > 100 || !values.model.trim() || values.model.startsWith('-'))) throw new Error('Invalid model ID in task or saved configuration.');
    if (values.effort !== undefined && !formats[provider].effort_levels.includes(values.effort)) throw new Error(`Unsupported ${provider} effort: ${values.effort}`);
    if (values.verbosity !== undefined && !['low', 'medium', 'high'].includes(values.verbosity)) throw new Error('Invalid verbosity.');
    if (values.reasoningSummary !== undefined && !['auto', 'concise', 'detailed', 'none'].includes(values.reasoningSummary)) throw new Error('Invalid reasoning_summary.');
    if (provider === 'claude' && (values.verbosity || values.reasoningSummary)) throw new Error('Claude CLI does not expose verbosity or reasoning_summary as these model parameters.');
    if (values.autoCompactTokens !== undefined && (!positive(values.autoCompactTokens) || (provider === 'claude' && (values.autoCompactTokens < 100000 || values.autoCompactTokens > 1000000)))) throw new Error('Invalid auto_compact_tokens for this platform.');
    const cached = config.models.find(entry => entry.id === model);
    if (values.effort && cached?.efforts?.length && !cached.efforts.includes(values.effort)) throw new Error(`Model ${model} does not advertise effort ${values.effort} in the local CLI cache.`);
    if (values.verbosity && cached?.supports_verbosity === false) throw new Error(`Model ${model} does not advertise verbosity support.`);
    return { ...values, requestedModel: request.model, modelConfigSources: sources, modelSnapshot: config.snapshot, modelConfigResolved: true };
  }
}
