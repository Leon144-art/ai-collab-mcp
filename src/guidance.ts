import { ui } from './locale.js';
import { readFile } from 'node:fs/promises';
import type { Provider } from './types.js';
import { enforcementLegend, platformDescription, providerIds } from './platforms.js';
import { ModelConfiguration, modelParameterDescription } from './model-config.js';

type ReadText = (url: URL) => Promise<string>;

// Created in the MCP server only. Workers do not import or read planning observations.
export class PlanningGuidance {
  private readonly cache = new Map<Provider, Promise<string | undefined>>();

  constructor(private readonly readText: ReadText = url => readFile(url, 'utf8'), private readonly modelConfiguration = new ModelConfiguration()) {}

  private load(provider: Provider): Promise<string | undefined> {
    let pending = this.cache.get(provider);
    if (!pending) {
      pending = this.readText(new URL(`../guidance/${provider}.md`, import.meta.url)).then(text => text.trim() || undefined)
        .catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        });
      this.cache.set(provider, pending);
      void pending.then(value => { if (!value) this.cache.delete(provider); }, () => this.cache.delete(provider));
    }
    return pending;
  }

  async get(initiator?: Provider, recipient?: Provider, includeObservations?: boolean, includeModelConfig = false, topic?: 'observations' | 'models' | 'permissions') {
    if (process.env.AI_COLLAB_CHILD === '1') {
      throw new Error('Planning observations are for the initiating session, not a collaboration worker.');
    }
    const preparing = initiator !== undefined && recipient !== undefined;
    const withObservations = includeObservations ?? preparing;
    if (withObservations && !preparing) throw new Error('Provide initiator and recipient to request participant observations.');
    const providers = [...new Set([initiator, recipient].filter((provider): provider is Provider => provider !== undefined))];
    if (!providers.length) providers.push(...providerIds);
    if (topic) {
      if (topic === 'observations' && (!preparing || includeObservations === false)) throw new Error('Observations require both participants and cannot be disabled.');
      if (topic !== 'observations' && includeObservations === true) throw new Error('Request observations separately or omit topic.');
      if (topic !== 'models' && includeModelConfig) throw new Error('include_model_config requires the models topic or full guidance.');
      return { audience: 'initiator', topic, initiator, recipient, participants: await Promise.all(providers.map(async provider => ({
        provider,
        ...(topic === 'observations' ? { observations: await this.load(provider) } : {}),
        ...(topic === 'models' ? { model_parameters: modelParameterDescription(provider),
          ...(includeModelConfig ? { local_model_configuration: await this.modelConfiguration.describe(provider) } : {}) } : {}),
        ...(topic === 'permissions' ? { capabilities: platformDescription(provider) } : {}),
      }))), ...(topic === 'permissions' ? { enforcement_legend: enforcementLegend } : {}) };
    }
    const participants = await Promise.all(providers.map(async provider => ({
      provider,
      roles: [provider === initiator ? 'initiator' : null, provider === recipient ? 'recipient' : null].filter(role => role !== null),
      capabilities: platformDescription(provider),
      model_parameters: modelParameterDescription(provider),
      ...(includeModelConfig ? { local_model_configuration: await this.modelConfiguration.describe(provider) } : {}),
      ...(withObservations ? { observations: await this.load(provider) } : {}),
    })));
    return {
      audience: 'initiator', initiator, recipient,
      catalog_scope: 'registered_adapters_not_live_installation_or_login',
      current_os: process.platform,
      enforcement_legend: enforcementLegend,
      ...(preparing ? { planning: [
        ui('按当前目标确定合作目的、内容、责任、自主范围和结果用途，角色不固定绑定平台。',
          'Choose responsibilities, autonomy, scope and the use of results for this task. Roles are independent of platforms.'),
        ui('沿用用户在当前聊天中明确选定且仍适用的协作对象。缺少明确选择时先问，不从默认值、许可名单或其他聊天猜测。',
          'Reuse the user’s explicit recipient and model choice in this chat if still applicable. Ask when unclear. Do not infer the choice from defaults, an allowlist or another chat.'),
        ui('只参考双方与当前任务相关的观察，连同来源和确定性；当前证据和实际表现优先。',
          'Consult only relevant observations about the participants, their provenance and confidence. Prefer current evidence and performance.'),
        ui('可以调整表达、提醒重点或合作安排；新增工作须有本次任务的具体依据。',
          'Adapt wording, emphasis or collaboration arrangements. Only add work justified by this task.'),
        ui('接收方获得自洽的任务、必要材料、要求和具体安排；不默认转发观察、信度标签、选人理由或准备过程。',
          'Provide a self-contained task, necessary material, requirements and arrangements. Keep observations, confidence labels, selection reasons and preparations private by default.'),
        ui('独立第二意见先不提供第一方答案；审查论证提供被审论证；交接提供关键决定、理由和当前状态。阶段变化时重新判断披露。',
          'Withhold prior answers for independent opinions. Include the argument for a critique, or key decisions, reasons and status for a handoff. Reassess disclosure at each stage.'),
        ui('按具体缺口补充材料或反馈。明确输出格式优先，回传结果按用途核验。',
          'Give feedback and add materials for specific gaps. Follow requested output formats and verify results for their intended use.'),
        ui('材料较大时优先引用可读路径、符号和约束，续接只补增量。互告阅读范围仅作参考，双方可独立复核同一文件。',
          'For large inputs, prefer accessible paths, symbols and constraints. Send only changes in follow-ups. Both participants may independently inspect the same file.'),
        ui('同一工作且历史仍适合带入时续接；独立判断或无关任务新开。短回答直接读全文；长回答先看体积和结构索引，再自行决定读全文或部分；会话恢复不保证缓存命中。',
          'Resume related work when prior context remains suitable. Start fresh for independent or unrelated work. Read short answers in full. Use size and section indexes to choose how much of a long answer to read. Resuming does not guarantee cache hits.'),
        ui('先区分 instruction_only、原生约束及验证状态；必须强制禁读时不能用口头要求替代，未接入的路径白名单应明确视为不支持。',
          'Distinguish instructions, native enforcement and verification status. If reads must be blocked, an instruction cannot substitute for enforcement. Treat unimplemented path allowlists as unsupported.'),
      ] } : {}),
      participants,
    };
  }
}
