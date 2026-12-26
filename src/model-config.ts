import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { modelEnvironmentKeys, type Provider } from './types.js';
import { cliBinary } from './settings.js';
import { CliEfforts, effortPattern, type ReadHelp } from './effort.js';
import { extractEffortSuffix, indexAgyModels, listAgyModels, type AgyModelListEntry } from './providers/antigravity.js';

const formats = {
  dsh: { fields: { model: 'pinned headless profile' } },
  codex: {
    fields: { model: '--model <ID>', effort: '-c model_reasoning_effort=<level>', verbosity: '-c model_verbosity=<level>', reasoning_summary: '-c model_reasoning_summary=<mode>', auto_compact_tokens: '-c model_auto_compact_token_limit=<tokens>' },
  },
  claude: {
    fields: { model: '--model <ID>', effort: '--effort <level>', auto_compact_tokens: '--autocompact <tokens>' },
  },
  antigravity: {
    fields: { model: '--model <ID>', effort: '--effort <level>' },
  },
} satisfies Record<Provider, { fields: Record<string, string> }>;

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
  antigravitySavedLabel?: string;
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
type AgyModelDiscovery = () => Promise<AgyModelListEntry[]>;

export function modelParameterDescription(provider: Provider) {
  return {
    ...formats[provider],
    model_support: 'Use topic=efforts with recipient and model. CLI options do not establish model or account support.',
    defaults: 'New tasks need the model selected by the user in this chat. Only other parameters inherit defaults. Continuation reuses its snapshot.',
    inherit_model_config: 'Only whitelisted model settings are read; permissions, hooks, endpoints and credentials are excluded.',
    unsupported_api_parameters: ['temperature', 'top_p', 'max_tokens'],
  };
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const positive = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const optionsHint = (levels: string[]) => levels.length ? ' Available: ' + levels.join(', ') + '.' : ' Omit effort.';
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
  private readonly cache = new Map<Provider | 'codexModels', { revision: string; value: Promise<SavedConfiguration> }>();
  private readonly cliEfforts: CliEfforts;
  private agyIndex?: ReturnType<typeof indexAgyModels>;
  private agyModelsCache?: { expiresAt: number; value: Promise<AgyModelListEntry[]> };
  constructor(
    private readonly read: Reader = readText,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly home = homedir(),
    private readonly discoverAgyModels?: AgyModelDiscovery,
    readHelp?: ReadHelp,
  ) {
    this.cliEfforts = new CliEfforts(env, readHelp ?? (read === readText ? undefined : async () => ''));
  }

  private async data(path: string, toml = false): Promise<Record<string, unknown>> {
    let input: string;
    try { input = await this.read(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw new Error(`Cannot read model configuration: ${path}`); }
    try { return record(toml ? parseToml(input) : JSON.parse(input)); }
    catch { throw new Error(`Cannot parse model configuration: ${path}`); }
  }

  private async load(provider: Provider | 'codexModels'): Promise<SavedConfiguration> {
    if (provider === 'dsh') return {
      defaults: {}, perModel: {}, aliases: {}, snapshot: {},
      models: [{ id: 'deepseek-official/deepseek-flash', source: 'DeepSeek-V4.1-Flash-1214 (official rolling alias)' }],
    };
    const source = this.sources[provider]();
    const revision = this.read === readText ? await fileRevision(source.path) : 'injected';
    const cached = this.cache.get(provider);
    if (cached?.revision === revision) return cached.value;
    const value = source.load(source.path);
    this.cache.set(provider, { revision, value });
    void value.catch(() => {
      if (this.cache.get(provider)?.value === value) this.cache.delete(provider);
    });
    return value;
  }

  private readonly sources = {
    codex: () => ({ path: join(this.env.CODEX_HOME ?? join(this.home, '.codex'), 'config.toml'), load: (path: string) => this.loadCodex(path) }),
    codexModels: () => ({ path: join(this.env.CODEX_HOME ?? join(this.home, '.codex'), 'models_cache.json'), load: (path: string) => this.loadCodexModels(path) }),
    claude: () => ({ path: join(this.env.CLAUDE_CONFIG_DIR ?? join(this.home, '.claude'), 'settings.json'), load: (path: string) => this.loadClaude(path) }),
    antigravity: () => ({ path: join(this.env.AGY_CONFIG_DIR ?? join(this.home, '.gemini', 'antigravity-cli'), 'settings.json'), load: (path: string) => this.loadAntigravity(path) }),
  };

  private async loadCodex(path: string): Promise<SavedConfiguration> {
    const config = await this.data(path, true);
    const defaults: SavedParameters = {};
    const names = { model: 'model', effort: 'model_reasoning_effort', verbosity: 'model_verbosity', reasoningSummary: 'model_reasoning_summary', autoCompactTokens: 'model_auto_compact_token_limit' } as const;
    for (const [key, source] of Object.entries(names)) if (config[source] !== undefined) {
      (defaults as Record<string, unknown>)[key] = config[source];
    }
    return { defaults, perModel: {}, aliases: {}, models: [], snapshot: {} };
  }

  private async loadCodexModels(path: string): Promise<SavedConfiguration> {
    const cache = await this.data(path);
    const models = Array.isArray(cache.models) ? cache.models.flatMap(value => {
      const row = record(value);
      const id = text(row.slug) ?? text(row.id);
      if (!id) return [];
      const levels = row.supported_reasoning_levels ?? row.supportedReasoningEfforts;
      const choices = Array.isArray(levels) ? [...new Set(levels.flatMap(value => {
        const level = text(value) ?? text(record(value).effort) ?? text(record(value).reasoningEffort);
        return level && effortPattern.test(level) ? [level] : [];
      }))] : undefined;
      // A changed, unrecognized schema is unknown. Only an explicit [] advertises no levels.
      const efforts = choices?.length === 0 && Array.isArray(levels) && levels.length ? undefined : choices;
      return [{ id, source: 'local_cli_model_cache', efforts, supports_verbosity: typeof row.support_verbosity === 'boolean' ? row.support_verbosity : undefined }];
    }) : [];
    return { defaults: {}, perModel: {}, aliases: {}, models, snapshot: {} };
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

  private async loadAntigravity(path: string): Promise<SavedConfiguration> {
    const config = await this.data(path);
    const savedModel = text(config.model);
    const models: ModelEntry[] = [];
    const customConfig = record(config.customModelsConfig);
    if (Array.isArray(customConfig.customModels)) {
      for (const value of customConfig.customModels) {
        const row = record(value);
        const name = text(row.modelName);
        if (name && !/\s/.test(name)) models.push({ id: name, source: 'local_custom_model_settings' });
      }
    }
    // settings.json stores a human-readable label (e.g. "Gemini Neon (High)") rather than a CLI slug;
    // keep slug values directly and preserve labels in snapshot for describe() to map via `agy models`.
    const isSlug = savedModel !== undefined && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(savedModel);
    return {
      defaults: { ...(isSlug ? { model: savedModel } : {}) },
      perModel: {},
      aliases: {},
      models,
      snapshot: savedModel && !isSlug ? { antigravitySavedLabel: savedModel } : {},
    };
  }

  private listAntigravityModels(): Promise<AgyModelListEntry[]> {
    const now = performance.now();
    if (this.agyModelsCache && this.agyModelsCache.expiresAt > now) return this.agyModelsCache.value;
    const loader = this.discoverAgyModels
      ?? (this.read === readText ? () => listAgyModels(cliBinary('antigravity', this.env), this.env) : async () => []);
    const value = loader();
    this.agyModelsCache = { expiresAt: now + 60_000, value };
    void value.catch(() => {
      if (this.agyModelsCache?.value === value) this.agyModelsCache = undefined;
    });
    return value;
  }

  private async antigravityCatalog() {
    const [entries, levels] = await Promise.all([this.listAntigravityModels(), this.cliEfforts.get('antigravity')]);
    if (this.agyIndex?.entries === entries && this.agyIndex.levels === levels) return this.agyIndex;
    this.agyIndex = indexAgyModels(entries, levels);
    return this.agyIndex;
  }

  // Discovery is independent of saved defaults and never changes the authorization policy.
  async efforts(provider: Provider, model: string) {
    const result = (levels: string[] | undefined, scope: string, source: string) => ({
      provider, model, effort_levels: levels ?? null, scope: levels ? scope : 'unknown', source,
    });
    if (provider === 'codex') {
      const entry = (await this.load('codexModels')).models.find(entry => entry.id === model);
      return result(entry?.efforts, 'model', 'models_cache.json');
    }
    if (provider === 'dsh') return result([], 'unsupported', 'headless');
    if (provider === 'claude') return result(await this.cliEfforts.get(provider), 'cli', 'claude --help');
    if (provider !== 'antigravity') {
      const unsupported: never = provider;
      throw new Error('Effort discovery is not integrated for ' + unsupported);
    }
    const { fixed, variants, levels } = await this.antigravityCatalog();
    const suffix = fixed.get(model);
    if (suffix) return result([suffix], 'model_id', 'agy models');
    if (variants.has(model)) return result(variants.get(model), 'listed_variants', 'agy models');
    return result(levels, 'cli', 'agy --help');
  }

  async describe(provider: Provider) {
    const [config, catalog] = await Promise.all([this.load(provider), provider === 'codex' ? this.load('codexModels') : undefined]);
    if (provider === 'antigravity') {
      const { entries, variants, fixed } = await this.antigravityCatalog();
      const seen = new Set(config.models.map(item => item.id));
      const known = [...config.models];
      const aliases = { ...config.aliases };
      for (const entry of entries) {
        if (!seen.has(entry.id)) {
          seen.add(entry.id);
          const suffix = fixed.get(entry.id);
          known.push({ id: entry.id, source: 'cli_models_list', efforts: suffix ? [suffix] : variants.get(entry.id) });
        }
        aliases[entry.label] = entry.id;
      }
      for (const [base, levels] of variants) {
        if (!seen.has(base)) {
          seen.add(base);
          known.push({ id: base, source: 'cli_models_list_base', efforts: levels });
        }
      }
      const savedLabel = config.snapshot.antigravitySavedLabel;
      const resolvedDefault = config.defaults.model ?? (savedLabel ? aliases[savedLabel] : undefined);
      return {
        scope: 'user_model_fields_only', availability: 'not_an_account_availability_probe',
        defaults: { ...config.defaults, ...(resolvedDefault ? { model: resolvedDefault } : {}) },
        per_model: config.perModel, aliases, known_models: known,
        claude_legacy_effort: undefined,
      };
    }
    return {
      scope: 'user_model_fields_only', availability: 'not_an_account_availability_probe',
      defaults: config.defaults, per_model: config.perModel, aliases: config.aliases, known_models: catalog?.models ?? config.models,
      claude_legacy_effort: config.snapshot.claudeSettings?.effortLevel,
    };
  }

  async resolve(provider: Provider, request: ModelRequest, authorize?: (model?: string) => Promise<unknown>) {
    if (provider === 'dsh' && (request.effort || request.model !== 'deepseek-official/deepseek-flash')) throw new Error('DSH requires the pinned model and no effort override');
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
    if (values.effort !== undefined && (typeof values.effort !== 'string' || !effortPattern.test(values.effort))) throw new Error(`Unsupported ${provider} effort: ${values.effort}`);
    if (values.verbosity !== undefined && !['low', 'medium', 'high'].includes(values.verbosity)) throw new Error('Invalid verbosity.');
    if (values.reasoningSummary !== undefined && !['auto', 'concise', 'detailed', 'none'].includes(values.reasoningSummary)) throw new Error('Invalid reasoning_summary.');
    if ((values.verbosity && !Object.hasOwn(formats[provider].fields, 'verbosity'))
      || (values.reasoningSummary && !Object.hasOwn(formats[provider].fields, 'reasoning_summary'))) {
      throw new Error(`${provider} CLI does not expose verbosity or reasoning_summary as these model parameters.`);
    }
    if (values.autoCompactTokens !== undefined) {
      if (!Object.hasOwn(formats[provider].fields, 'auto_compact_tokens')) throw new Error(`${provider} CLI does not expose auto_compact_tokens.`);
      if (!positive(values.autoCompactTokens) || (provider === 'claude' && (values.autoCompactTokens < 100000 || values.autoCompactTokens > 1000000))) throw new Error('Invalid auto_compact_tokens for this platform.');
    }
    // Resolve aliases before policy checks. Denied launches must not start a helper CLI.
    if (authorize) await authorize(model);
    if (provider === 'codex' && (values.effort || (inherited && values.verbosity))) {
      const cached = (await this.load('codexModels')).models.find(entry => entry.id === model);
      if (values.effort && cached?.efforts && !cached.efforts.includes(values.effort)) {
        throw new Error(`Model ${model} does not advertise effort ${values.effort} in the local CLI cache.${optionsHint(cached.efforts)}`);
      }
      if (values.verbosity && cached?.supports_verbosity === false) throw new Error(`Model ${model} does not advertise verbosity support.`);
    } else if (provider !== 'codex' && provider !== 'dsh' && values.effort) {
      const levels = await this.cliEfforts.get(provider);
      if (levels && !levels.includes(values.effort)) throw new Error(`Unsupported ${provider} effort: ${values.effort}.${optionsHint(levels)}`);
      if (provider === 'antigravity' && model && levels) {
        const suffix = extractEffortSuffix(model, levels);
        if (suffix && suffix !== values.effort) throw new Error(`antigravity model ${model} conflicts with effort=${values.effort}.`);
      }
    }
    return { ...values, requestedModel: request.model, modelConfigSources: sources, modelSnapshot: config.snapshot, modelConfigResolved: true };
  }
}
