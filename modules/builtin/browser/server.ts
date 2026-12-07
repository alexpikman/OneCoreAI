import type { BuiltinModuleToolDefinition } from '../../sdk';
import { readPublicWebPage, searchPublicWeb } from '../../../server/browserTools';
import type { ServerModuleRouteContext } from '../../../server/module-system/moduleRouteAdapter';

export function registerBrowserRoutes(ctx: ServerModuleRouteContext): void {
  const {
    app,
    rootDir,
    requireSideEffectApproval,
    registerApprovalPreview,
    normalizeApprovalResource,
    recordDecisionTraceEvent,
    computeCanonicalHash,
    scrubTraceString,
  } = ctx;

  registerApprovalPreview((req) => {
    if (req.path === '/api/browser/search') {
      const query = typeof req.query.q === 'string'
        ? normalizeApprovalResource(req.query.q).slice(0, 180)
        : 'не указан';
      return {
        title: 'Выполнить публичный веб-поиск',
        details: [`Поисковый запрос (будет проверен сервером): ${query}`],
      };
    }
    if (req.path === '/api/browser/read') {
      const url = typeof req.query.url === 'string'
        ? normalizeApprovalResource(req.query.url).slice(0, 240)
        : 'не указан';
      return {
        title: 'Прочитать публичную веб-страницу',
        details: [`URL из запроса (будет проверен сервером): ${url}`],
      };
    }
    return undefined;
  });

  app.get('/api/browser/search', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'browser.network', String(req.query.q || 'web-search'))) return;
    const startedMs = Date.now();
    const attemptId = String(res.locals.operationId || `browser-search-${startedMs}`);
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const argsHash = computeCanonicalHash({ action: 'browser.search', query: scrubTraceString(query) });
    try {
      const results = await searchPublicWeb(query);
      try {
        recordDecisionTraceEvent({
          execution_attempt_id: attemptId,
          snapshot_id: null,
          event_type: 'tool_operation',
          actor: { type: 'tool', id: 'tool.browser.search' },
          phase_id: null,
          decision: `Public web search completed (results=${Array.isArray(results) ? results.length : 0})`,
          policy_checks: [{ gate: 'confirmation', outcome: 'approved', rule_id: 'browser.network', reason: 'Approval verified for browser.network' }],
          input_refs: [`args_hash:${argsHash}`],
          output_refs: [`results:${Array.isArray(results) ? results.length : 0}`],
          status: 'ok',
          contract_versions: { decision_trace: '1.0.0' },
          tool_operation: {
            tool_id: 'tool.browser.search',
            operation_id: 'net.browser.search',
            version: '1.0.0',
            args_hash: argsHash,
            declared_effects: ['external.network:public_web'],
            observed_effects: ['external.network:public_web'],
            duration_ms: Math.max(0, Date.now() - startedMs),
            exit_status: 0,
          },
        }, { rootDir });
      } catch {
        // Non-fatal trace recording fallback
      }
      res.json({ ok: true, results });
    } catch (err) {
      const errMsg = scrubTraceString(err instanceof Error ? err.message : 'Ошибка поиска в интернете');
      try {
        recordDecisionTraceEvent({
          execution_attempt_id: attemptId,
          snapshot_id: null,
          event_type: 'tool_operation',
          actor: { type: 'tool', id: 'tool.browser.search' },
          phase_id: null,
          decision: `Public web search failed: ${errMsg}`,
          policy_checks: [{ gate: 'confirmation', outcome: 'approved', rule_id: 'browser.network', reason: 'Approval verified for browser.network' }],
          input_refs: [`args_hash:${argsHash}`],
          status: 'failed',
          failure_code: 'tool_failure',
          contract_versions: { decision_trace: '1.0.0' },
          tool_operation: {
            tool_id: 'tool.browser.search',
            operation_id: 'net.browser.search',
            version: '1.0.0',
            args_hash: argsHash,
            declared_effects: ['external.network:public_web'],
            observed_effects: ['external.network:public_web'],
            duration_ms: Math.max(0, Date.now() - startedMs),
            exit_status: 'error',
          },
        }, { rootDir });
      } catch {
        // Non-fatal trace recording fallback
      }
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка поиска в интернете',
      });
    }
  });

  app.get('/api/browser/read', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'browser.network', String(req.query.url || 'web-read'))) return;
    const startedMs = Date.now();
    const attemptId = String(res.locals.operationId || `browser-read-${startedMs}`);
    const url = typeof req.query.url === 'string' ? req.query.url : '';
    const argsHash = computeCanonicalHash({ action: 'browser.read', url: scrubTraceString(url) });
    try {
      const page = await readPublicWebPage(url);
      try {
        recordDecisionTraceEvent({
          execution_attempt_id: attemptId,
          snapshot_id: null,
          event_type: 'tool_operation',
          actor: { type: 'tool', id: 'tool.browser.read' },
          phase_id: null,
          decision: `Public web page read completed (${scrubTraceString(url).slice(0, 120)})`,
          policy_checks: [{ gate: 'confirmation', outcome: 'approved', rule_id: 'browser.network', reason: 'Approval verified for browser.network' }],
          input_refs: [`args_hash:${argsHash}`],
          status: 'ok',
          contract_versions: { decision_trace: '1.0.0' },
          tool_operation: {
            tool_id: 'tool.browser.read',
            operation_id: 'net.browser.read',
            version: '1.0.0',
            args_hash: argsHash,
            declared_effects: ['external.network:public_web'],
            observed_effects: ['external.network:public_web'],
            duration_ms: Math.max(0, Date.now() - startedMs),
            exit_status: 0,
          },
        }, { rootDir });
      } catch {
        // Non-fatal trace recording fallback
      }
      res.json({ ok: true, page });
    } catch (err) {
      const errMsg = scrubTraceString(err instanceof Error ? err.message : 'Ошибка чтения веб-страницы');
      try {
        recordDecisionTraceEvent({
          execution_attempt_id: attemptId,
          snapshot_id: null,
          event_type: 'tool_operation',
          actor: { type: 'tool', id: 'tool.browser.read' },
          phase_id: null,
          decision: `Public web page read failed: ${errMsg}`,
          policy_checks: [{ gate: 'confirmation', outcome: 'approved', rule_id: 'browser.network', reason: 'Approval verified for browser.network' }],
          input_refs: [`args_hash:${argsHash}`],
          status: 'failed',
          failure_code: 'tool_failure',
          contract_versions: { decision_trace: '1.0.0' },
          tool_operation: {
            tool_id: 'tool.browser.read',
            operation_id: 'net.browser.read',
            version: '1.0.0',
            args_hash: argsHash,
            declared_effects: ['external.network:public_web'],
            observed_effects: ['external.network:public_web'],
            duration_ms: Math.max(0, Date.now() - startedMs),
            exit_status: 'error',
          },
        }, { rootDir });
      } catch {
        // Non-fatal trace recording fallback
      }
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка чтения веб-страницы',
      });
    }
  });
}

export const browserModuleTools: BuiltinModuleToolDefinition[] = [
  {
    name: 'browser_search',
    readOnly: true,
    requiresConfirmation: true,
    approvalRuleId: 'browser.network',
    approvalRuleTitleRu: 'Браузер: публичный веб-поиск',
    approvalRuleTitleEn: 'Browser: public web search',
    approvalDescriptionRu: 'Выполнение публичного поискового запроса в интернете требует подтверждения.',
    approvalDescriptionEn: 'Public web search requires explicit user confirmation.',
    execute: async (args) => {
      const query = typeof args.query === 'string' ? args.query : '';
      const results = await searchPublicWeb(query);
      return { ok: true, count: results.length, results };
    },
  },
  {
    name: 'browser_read',
    readOnly: true,
    requiresConfirmation: true,
    approvalRuleId: 'browser.network',
    approvalRuleTitleRu: 'Браузер: чтение публичной страницы',
    approvalRuleTitleEn: 'Browser: read public webpage',
    approvalDescriptionRu: 'Загрузка содержимого публичной HTTPS-страницы требует подтверждения.',
    approvalDescriptionEn: 'Reading a public HTTPS webpage requires explicit user confirmation.',
    execute: async (args, context) => {
      const url = typeof args.url === 'string' ? args.url : '';
      await context.services.network.validateUrl(url);
      const page = await readPublicWebPage(url);
      return { ok: true, page };
    },
  },
];
