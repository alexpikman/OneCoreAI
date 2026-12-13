import {
  normalizeAgentToolPolicy,
  POLICY_TIERS,
  TOOL_ACCESS_DECISION_LABELS,
} from '../../../shared/contracts/agentToolPolicy';
import {
  readAgentToolPolicy,
  resetAgentToolPolicy,
  resolveAgentToolPolicyPath,
  writeAgentToolPolicy,
} from '../../../server/agentToolPolicyManager';
import type { ServerModuleRouteContext } from '../../../server/module-system/moduleRouteAdapter';
import { buildAgentToolsRegistry } from '../../../server/orchestration/toolsRegistry';

export function registerToolAccessRoutes(ctx: ServerModuleRouteContext): void {
  const { app, rootDir } = ctx;

  ctx.registerApprovalPreview((req) => {
    if (req.path === '/api/modules/tool-access/policy' && req.method === 'PUT') {
      const normalized = normalizeAgentToolPolicy(req.body);
      const toolOverrideCount = Object.keys(normalized.toolOverrides).length;
      const roleOverrideCount = Object.keys(normalized.roleOverrides).length;
      return {
        title: 'Запись 3-режимной политики доступа агента в ядро проекта',
        details: [
          'Файл ядра: config/agent-tool-policy.json',
          `Переопределений инструментов (LITE/STANDARD/PROFI): ${toolOverrideCount}`,
          `Переопределений ролей и (SYS)-доступа: ${roleOverrideCount}`,
          'Правила продолжат действовать в runtime даже после отключения или удаления редактора.',
        ],
      };
    }
    if (req.path === '/api/modules/tool-access/reset' && req.method === 'POST') {
      return {
        title: 'Сброс политики инструментов ядра по умолчанию',
        details: [
          'Файл ядра: config/agent-tool-policy.json',
          'Все пользовательские переопределения режимов LITE/STANDARD/PROFI и ролей будут сброшены к базовым контрактам.',
        ],
      };
    }
    return undefined;
  });

  app.get('/api/modules/tool-access/policy', (_req, res) => {
    try {
      const policy = readAgentToolPolicy(rootDir);
      const registry = buildAgentToolsRegistry(rootDir);
      res.json({
        ok: true,
        coreFilePath: 'config/agent-tool-policy.json',
        resolvedCorePath: resolveAgentToolPolicyPath(rootDir),
        tiers: POLICY_TIERS,
        decisionLabels: TOOL_ACCESS_DECISION_LABELS,
        policy,
        registry,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось прочитать политику инструментов ядра.',
      });
    }
  });

  app.put('/api/modules/tool-access/policy', (req, res) => {
    if (!ctx.requireSideEffectApproval(req, res, 'agent.tool-policy.write', 'config/agent-tool-policy.json')) {
      return;
    }
    try {
      const saved = writeAgentToolPolicy(req.body, {
        rootDir,
        updatedBy: 'tool-access-module',
      });
      const registry = buildAgentToolsRegistry(rootDir);

      try {
        ctx.recordAgentEvent({
          category: 'system',
          level: 'info',
          status: 'completed',
          title: 'Обновлена 3-режимная политика инструментов ядра',
          summary: `Записано в config/agent-tool-policy.json: ${Object.keys(saved.toolOverrides).length} переопр. инструментов, ${Object.keys(saved.roleOverrides).length} переопр. ролей.`,
          source: 'module:tool-access',
          details: {
            coreFilePath: 'config/agent-tool-policy.json',
            toolOverrideCount: Object.keys(saved.toolOverrides).length,
            roleOverrideCount: Object.keys(saved.roleOverrides).length,
            updatedAt: saved.updatedAt,
          },
        });
      } catch {
        // Non-fatal
      }

      res.json({
        ok: true,
        coreFilePath: 'config/agent-tool-policy.json',
        policy: saved,
        registry,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось записать политику инструментов ядра.',
      });
    }
  });

  app.post('/api/modules/tool-access/reset', (req, res) => {
    if (!ctx.requireSideEffectApproval(req, res, 'agent.tool-policy.write', 'config/agent-tool-policy.json')) {
      return;
    }
    try {
      const policy = resetAgentToolPolicy({
        rootDir,
        updatedBy: 'tool-access-reset',
      });
      const registry = buildAgentToolsRegistry(rootDir);

      try {
        ctx.recordAgentEvent({
          category: 'system',
          level: 'warning',
          status: 'completed',
          title: 'Сброшена 3-режимная политика инструментов ядра',
          summary: 'config/agent-tool-policy.json возвращён к базовым контрактам системы.',
          source: 'module:tool-access',
          details: {
            coreFilePath: 'config/agent-tool-policy.json',
            updatedAt: policy.updatedAt,
          },
        });
      } catch {
        // Non-fatal
      }

      res.json({
        ok: true,
        coreFilePath: 'config/agent-tool-policy.json',
        policy,
        registry,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось сбросить политику инструментов ядра.',
      });
    }
  });
}
