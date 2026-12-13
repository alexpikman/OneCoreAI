import type {
  AgentToolContributionSpec,
  BuiltinCoreServices,
  BuiltinModuleToolDefinition,
  ModulePermission,
} from '../../modules/sdk';
import type {
  CriticalActionConfirmationRequest,
  GeneralAgentAuthorityMode,
} from '../../src/types/onecore';
import { recordAgentEvent } from '../agentJournal';
import {
  computeCanonicalHash,
  recordDecisionTraceEvent,
  scrubTraceString,
} from '../orchestration/decisionTrace';
import { createPendingCriticalConfirmation } from '../orchestration/godModeGuard';
import { resolveToolAccessInMode } from '../agentToolPolicyManager';
import type { BuiltinServerModule } from './moduleRouteAdapter';
import type { ModuleRegistry } from './moduleRegistry';

export interface ActiveBuiltinToolDescriptor {
  moduleId: string;
  spec: AgentToolContributionSpec;
  definition: BuiltinModuleToolDefinition;
  grantedPermissions: ModulePermission[];
}

export interface OpenAiFunctionTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: boolean;
    };
  };
}

function validateToolArguments(
  spec: AgentToolContributionSpec,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    throw new Error(`Инструмент "${spec.name}" ожидает JSON-объект аргументов.`);
  }
  const schema = spec.inputSchema as {
    type?: unknown;
    properties?: Record<string, { type?: string; maxLength?: number }>;
    required?: string[];
    additionalProperties?: boolean;
  };
  const properties = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const required = Array.isArray(schema?.required) ? schema.required : [];

  for (const reqKey of required) {
    if (!(reqKey in rawArgs) || rawArgs[reqKey] === undefined || rawArgs[reqKey] === null) {
      throw new Error(`Отсутствует обязательный параметр "${reqKey}" для инструмента "${spec.name}".`);
    }
    if (properties[reqKey]?.type === 'string' && typeof rawArgs[reqKey] === 'string' && !rawArgs[reqKey].trim()) {
      throw new Error(`Параметр "${reqKey}" для инструмента "${spec.name}" не должен быть пустым.`);
    }
  }

  if (schema?.additionalProperties === false) {
    for (const key of Object.keys(rawArgs)) {
      if (!(key in properties)) {
        throw new Error(`Неподдерживаемый параметр "${key}" для инструмента "${spec.name}".`);
      }
    }
  }

  const normalized: Record<string, unknown> = {};
  for (const [key, propSchema] of Object.entries(properties)) {
    if (!(key in rawArgs) || rawArgs[key] === undefined) continue;
    const val = rawArgs[key];
    const expectedType = propSchema?.type;
    if (expectedType === 'string') {
      if (typeof val !== 'string') {
        throw new Error(`Параметр "${key}" инструмента "${spec.name}" должен быть строкой.`);
      }
      if (typeof propSchema.maxLength === 'number' && val.length > propSchema.maxLength) {
        throw new Error(
          `Параметр "${key}" инструмента "${spec.name}" превышает допустимую длину: максимум ${propSchema.maxLength} символов, получено ${val.length}. Сократите значение до ${propSchema.maxLength} символов и повторите вызов.`,
        );
      }
    } else if (expectedType === 'integer') {
      if (typeof val !== 'number' || !Number.isInteger(val)) {
        throw new Error(`Параметр "${key}" инструмента "${spec.name}" должен быть целым числом.`);
      }
    } else if (expectedType === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new Error(`Параметр "${key}" инструмента "${spec.name}" должен быть числом.`);
      }
    } else if (expectedType === 'boolean') {
      if (typeof val !== 'boolean') {
        throw new Error(`Параметр "${key}" инструмента "${spec.name}" должен быть логическим значением.`);
      }
    } else if (expectedType === 'array') {
      if (!Array.isArray(val)) {
        throw new Error(`Параметр "${key}" инструмента "${spec.name}" должен быть массивом.`);
      }
    }
    normalized[key] = val;
  }
  return normalized;
}

export class BuiltinModuleToolAdapter {
  private readonly handlersByName = new Map<
    string,
    { moduleId: string; definition: BuiltinModuleToolDefinition }
  >();

  registerBuiltinModules(modules: readonly BuiltinServerModule[]): void {
    this.handlersByName.clear();
    for (const mod of modules) {
      if (mod.manifest.kind !== 'builtin') continue;
      const declaredNames = new Set((mod.manifest.contributions.tools ?? []).map((t) => t.name));
      for (const toolDef of mod.tools ?? []) {
        if (!declaredNames.has(toolDef.name)) continue;
        this.handlersByName.set(toolDef.name, {
          moduleId: mod.manifest.id,
          definition: toolDef,
        });
      }
    }
  }

  listConnectedToolNames(registry: ModuleRegistry): string[] {
    const connected: string[] = [];
    for (const record of registry.listModules()) {
      if (record.manifest.kind !== 'builtin') continue;
      if (record.status !== 'active' && record.status !== 'registered') continue;
      const grants = new Set<ModulePermission>(record.grantedPermissions ?? []);
      if (!grants.has('agent.tools')) continue;
      for (const spec of record.manifest.contributions.tools ?? []) {
        if (spec.permissionKey && !grants.has(spec.permissionKey)) continue;
        const registered = this.handlersByName.get(spec.name);
        if (registered && registered.moduleId === record.manifest.id) {
          connected.push(spec.name);
        }
      }
    }
    return connected;
  }

  getActiveTools(
    registry: ModuleRegistry,
    options: { mode: 'plan' | 'act'; authorityMode: GeneralAgentAuthorityMode },
  ): ActiveBuiltinToolDescriptor[] {
    const result: ActiveBuiltinToolDescriptor[] = [];
    for (const record of registry.listModules()) {
      if (record.manifest.kind !== 'builtin') continue;
      if (record.status !== 'active' && record.status !== 'registered') continue;
      const grants = new Set<ModulePermission>(record.grantedPermissions ?? []);
      if (!grants.has('agent.tools')) continue;

      for (const spec of record.manifest.contributions.tools ?? []) {
        if (spec.permissionKey && !grants.has(spec.permissionKey)) continue;
        const registered = this.handlersByName.get(spec.name);
        if (!registered || registered.moduleId !== record.manifest.id) continue;
        const isReadOnly = registered.definition.readOnly === true;
        const policyResolution = resolveToolAccessInMode(spec.name, options.authorityMode, {
          moduleToolReadOnly: isReadOnly,
          moduleToolRequiresConfirmation: registered.definition.requiresConfirmation,
        });
        if (policyResolution.decision === 'deny') continue;
        const allowInPlan = policyResolution.allowInPlanOverridden
          ? Boolean(policyResolution.allowInPlan)
          : isReadOnly;
        if (options.mode !== 'act' && !allowInPlan) continue;
        result.push({
          moduleId: record.manifest.id,
          spec,
          definition: registered.definition,
          grantedPermissions: record.grantedPermissions ?? [],
        });
      }
    }
    return result;
  }

  toOpenAiFunctionTools(
    registry: ModuleRegistry,
    options: { mode: 'plan' | 'act'; authorityMode: GeneralAgentAuthorityMode },
  ): OpenAiFunctionTool[] {
    return this.getActiveTools(registry, options).map(({ spec }) => {
      const schema = spec.inputSchema as {
        properties?: Record<string, unknown>;
        required?: string[];
        additionalProperties?: boolean;
      };
      return {
        type: 'function',
        function: {
          name: spec.name,
          description: spec.description,
          parameters: {
            type: 'object',
            properties: schema?.properties ?? {},
            required: Array.isArray(schema?.required) ? schema.required : [],
            additionalProperties:
              typeof schema?.additionalProperties === 'boolean' ? schema.additionalProperties : false,
          },
        },
      };
    });
  }

  hasTool(name: string): boolean {
    return this.handlersByName.has(name);
  }

  isReadOnlyTool(name: string): boolean {
    return this.handlersByName.get(name)?.definition.readOnly === true;
  }

  async executeTool(options: {
    registry: ModuleRegistry;
    getServices: (moduleId: string) => BuiltinCoreServices | undefined;
    toolName: string;
    rawArgs: Record<string, unknown>;
    projectId: string;
    mode: 'plan' | 'act';
    authorityMode: GeneralAgentAuthorityMode;
    signal?: AbortSignal;
    timeoutMs: number;
    operationId?: string;
    rootDir: string;
    pendingConfirmations?: CriticalActionConfirmationRequest[];
    bypassConfirmation?: boolean;
  }): Promise<{ content: string; data: Record<string, unknown> | string; moduleId: string }> {
    const registered = this.handlersByName.get(options.toolName);
    if (!registered) {
      throw new Error(`Встроенный инструмент модуля "${options.toolName}" не зарегистрирован.`);
    }
    const { moduleId, definition } = registered;
    const record = options.registry.getModule(moduleId);
    if (!record || (record.status !== 'active' && record.status !== 'registered')) {
      throw new Error(`Модуль "${moduleId}" отключён или не активен — выполнение инструмента "${options.toolName}" запрещено.`);
    }
    const grants = new Set<ModulePermission>(record.grantedPermissions ?? []);
    if (!grants.has('agent.tools')) {
      throw new Error(`Модулю "${moduleId}" не выдано разрешение agent.tools.`);
    }
    const spec = record.manifest.contributions.tools?.find((t) => t.name === options.toolName);
    if (!spec) {
      throw new Error(`Инструмент "${options.toolName}" не объявлен в манифесте модуля "${moduleId}".`);
    }
    if (spec.permissionKey && !grants.has(spec.permissionKey)) {
      throw new Error(`Модулю "${moduleId}" не выдано разрешение ${spec.permissionKey}.`);
    }
    const policyResolution = resolveToolAccessInMode(options.toolName, options.authorityMode, {
      rootDir: options.rootDir,
      moduleToolReadOnly: definition.readOnly === true,
      moduleToolRequiresConfirmation: definition.requiresConfirmation,
    });
    if (policyResolution.decision === 'deny') {
      throw new Error(
        `Доступ к инструменту модуля «${options.toolName}» запрещён политикой ядра для режима ${policyResolution.tier.toUpperCase()}.`,
      );
    }
    const allowInPlan = policyResolution.allowInPlanOverridden
      ? Boolean(policyResolution.allowInPlan)
      : definition.readOnly === true;
    if (options.mode !== 'act' && !allowInPlan) {
      throw new Error(`Инструмент "${options.toolName}" доступен только в режиме ACT.`);
    }

    const validatedArgs = validateToolArguments(spec, options.rawArgs);
    if (options.signal?.aborted) {
      throw new Error('Выполнение инструмента модуля отменено.');
    }

    const mustConfirm = policyResolution.overridden
      ? policyResolution.decision === 'confirm'
      : Boolean(definition.requiresConfirmation && options.authorityMode !== 'profi');

    if (
      mustConfirm &&
      !options.bypassConfirmation &&
      options.pendingConfirmations
    ) {
      const targetSummary = scrubTraceString(
        String(
          validatedArgs.url ??
            validatedArgs.query ??
            validatedArgs.title ??
            JSON.stringify(validatedArgs),
        ),
      ).slice(0, 180);
      const confirmation = createPendingCriticalConfirmation({
        projectId: options.projectId || '__global__',
        toolName: options.toolName,
        toolArgs: validatedArgs,
        rule: {
          id: definition.approvalRuleId ?? `module-tool-${options.toolName}`,
          actionType: 'command',
          riskLevel: 'high',
          titleRu: definition.approvalRuleTitleRu ?? `Модуль ${record.manifest.name}: подтверждение действия`,
          titleEn: definition.approvalRuleTitleEn ?? `Module ${moduleId}: confirm tool action`,
          descriptionRu:
            definition.approvalDescriptionRu ??
            `Инструмент модуля "${options.toolName}" требует явного подтверждения пользователя.`,
          descriptionEn:
            definition.approvalDescriptionEn ??
            `Module tool "${options.toolName}" requires explicit user approval.`,
          examples: [targetSummary],
        },
        targetSummary,
        operationId: options.operationId,
      });
      options.pendingConfirmations.push(confirmation);
      return {
        moduleId,
        data: {
          ok: false,
          requiresConfirmation: true,
          confirmationId: confirmation.id,
          ruleId: confirmation.ruleId,
        },
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: confirmation.id,
          ruleId: confirmation.ruleId,
          message: `Инструмент модуля "${options.toolName}" ожидает подтверждения пользователя.`,
        }),
      };
    }

    const services = options.getServices(moduleId);
    if (!services) {
      throw new Error(`Сервисы ядра для модуля "${moduleId}" недоступны.`);
    }

    const timeoutController = new AbortController();
    const effectiveTimeoutMs = Math.max(500, Math.min(300000, options.timeoutMs));
    const timer = setTimeout(
      () => timeoutController.abort(new Error(`Тайм-аут инструмента модуля "${options.toolName}" (${effectiveTimeoutMs} мс).`)),
      effectiveTimeoutMs,
    );
    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, timeoutController.signal])
      : timeoutController.signal;

    const startedMs = Date.now();
    const argsHash = computeCanonicalHash({
      moduleId,
      toolName: options.toolName,
      args: validatedArgs,
    });

    try {
      const executionPromise = Promise.resolve(
        definition.execute(validatedArgs, {
          moduleId,
          projectId: options.projectId,
          mode: options.mode,
          authorityMode: options.authorityMode,
          signal: combinedSignal,
          timeoutMs: effectiveTimeoutMs,
          operationId: options.operationId,
          services,
        }),
      );

      const abortPromise = new Promise<never>((_, reject) => {
        if (combinedSignal.aborted) {
          reject(
            combinedSignal.reason instanceof Error
              ? combinedSignal.reason
              : new Error('Выполнение инструмента модуля отменено.'),
          );
          return;
        }
        combinedSignal.addEventListener(
          'abort',
          () => {
            reject(
              combinedSignal.reason instanceof Error
                ? combinedSignal.reason
                : new Error('Выполнение инструмента модуля отменено.'),
            );
          },
          { once: true },
        );
      });

      const result = await Promise.race([executionPromise, abortPromise]);
      const serialized = typeof result === 'string' ? result : JSON.stringify(result);
      try {
        recordAgentEvent({
          category: 'tool',
          level: 'info',
          status: 'completed',
          title: `Инструмент модуля ${moduleId}: ${options.toolName}`,
          summary: `${options.toolName} выполнен успешно`,
          source: `module:${moduleId}`,
          operationId: options.operationId,
          details: { moduleId, toolName: options.toolName, durationMs: Date.now() - startedMs },
        });
        recordDecisionTraceEvent(
          {
            execution_attempt_id: options.operationId ?? `module-tool-${startedMs}`,
            snapshot_id: null,
            event_type: 'tool_operation',
            actor: { type: 'tool', id: `module.${moduleId}.${options.toolName}` },
            phase_id: null,
            decision: `Module tool ${options.toolName} completed`,
            policy_checks: [
              {
                gate: 'authorization',
                outcome: 'approved',
                rule_id: spec.permissionKey ?? 'agent.tools',
                reason: `Module "${moduleId}" is active with required grants`,
              },
            ],
            input_refs: [`args_hash:${argsHash}`],
            status: 'ok',
            contract_versions: { decision_trace: '1.0.0' },
            tool_operation: {
              tool_id: `module.${moduleId}.${options.toolName}`,
              operation_id: `module.tool.${options.toolName}`,
              version: record.manifest.version,
              args_hash: argsHash,
              declared_effects: [spec.permissionKey ?? 'agent.tools'],
              observed_effects: [spec.permissionKey ?? 'agent.tools'],
              duration_ms: Math.max(0, Date.now() - startedMs),
              exit_status: 0,
            },
          },
          { rootDir: options.rootDir },
        );
      } catch {
        // Non-fatal logging fallback
      }
      return { moduleId, data: result, content: serialized };
    } catch (error) {
      const errMessage = scrubTraceString(
        error instanceof Error ? error.message : String(error),
      );
      try {
        recordAgentEvent({
          category: 'tool',
          level: 'error',
          status: combinedSignal.aborted ? 'cancelled' : 'failed',
          title: `Ошибка инструмента модуля ${moduleId}: ${options.toolName}`,
          summary: errMessage,
          source: `module:${moduleId}`,
          operationId: options.operationId,
          details: { moduleId, toolName: options.toolName },
        });
      } catch {
        // Non-fatal
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
