import fs from 'node:fs';
import path from 'node:path';
import type {
  OccChangeHistoryEntry,
  OccRecommendation,
  OccRuntimeConfig,
  OccWorkspaceFileEntry,
} from '../../src/types/onecore';
import {
  appendOccHistory,
  readOccConfig,
  saveOccConfig,
} from './occManager';
import { writeOccWorkspaceFile } from './occScanner';
import { ROLE_CONTRACTS, getEffectiveRoleContracts } from '../orchestration/roleContracts';
import { diagnoseAgentDocumentation } from '../agentDocumentationDiagnostics';

const FIXABLE_DOC_ISSUE_CODES = new Set(['utf8-bom', 'line-endings', 'missing-final-newline']);

export interface OccDiagnosticsContext {
  rootDir: string;
  files: OccWorkspaceFileEntry[];
  config: OccRuntimeConfig;
  fsWriteDeniedInGlobalPermissions?: boolean;
  authorityMode?: string;
}

function buildOrphanDocsAppendPatch(rootDir: string, orphanPaths: string[]): {
  targetPath: string;
  currentContent: string;
  nextContent: string;
  preview: string;
} | null {
  const targetPath = 'docs/README.md';
  const absPath = path.join(rootDir, targetPath);
  if (!fs.existsSync(absPath)) return null;
  const currentContent = fs.readFileSync(absPath, 'utf-8');
  const existingLines = new Set(currentContent.split(/\r?\n/).map((line) => line.trim()));

  const missingToLink = orphanPaths.filter((relPath) => !currentContent.includes(relPath));
  if (missingToLink.length === 0) return null;

  const newLinks = missingToLink
    .slice(0, 20)
    .map((relPath) => {
      const relativeToDocs = relPath.startsWith('docs/') ? `./${relPath.slice('docs/'.length)}` : `../${relPath}`;
      return `- [\`${relPath}\`](${relativeToDocs})`;
    })
    .filter((line) => !existingLines.has(line));

  if (newLinks.length === 0) return null;

  const sectionHeader = '## Индексированные документы (OCC)';
  const trimmed = currentContent.replace(/\s+$/, '');
  const nextContent = currentContent.includes(sectionHeader)
    ? `${trimmed}\n${newLinks.join('\n')}\n`
    : `${trimmed}\n\n${sectionHeader}\n\nАвтоматически связанные документы репозитория:\n\n${newLinks.join('\n')}\n`;

  const preview = [
    `--- ${targetPath}`,
    `+++ ${targetPath}`,
    ...newLinks.map((line) => `+ ${line}`),
  ].join('\n');

  return { targetPath, currentContent, nextContent, preview };
}

export function runOccDiagnostics(ctx: OccDiagnosticsContext): OccRecommendation[] {
  const recommendations: OccRecommendation[] = [];
  const effectiveRoles = getEffectiveRoleContracts();
  const orphanDocs = ctx.files.filter((file) => file.isOrphan);
  const brokenLinkDocs = ctx.files.filter((file) => file.brokenRefs.length > 0);
  const draftDocs = ctx.files.filter(
    (file) => file.category === 'doc' && file.frontmatter?.status?.toLowerCase() === 'draft',
  );

  // 1. Check whether occ-config.json is persisted yet
  if (ctx.config.updatedAt === new Date(0).toISOString()) {
    recommendations.push({
      id: 'occ-init-runtime-config',
      severity: 'info',
      category: 'ui-runtime',
      title: 'Профиль occ-config.json ещё не сохранён в хранилище ядра',
      whatsWrong: 'Сейчас используются встроенные значения по умолчанию, файл ~/.onecoreai/occ-config.json ещё не создан.',
      whyItMatters: 'Явная фиксация occ-config.json создаёт первую точку отсчёта в истории изменений OCC и закрепляет лимиты оркестрации и оформление.',
      howToFix: 'Нажмите «Применить» для сохранения базового снимка occ-config.json с возможностью отката.',
      affectedFiles: ['server/occ/occManager.ts'],
      canAutoFix: true,
      autoFixKind: 'config',
      autoFixLabel: 'Сохранить базовый occ-config.json',
      autoFixPreview: JSON.stringify(
        {
          orchestrationLimits: ctx.config.orchestrationLimits,
          roleOverridesCount: Object.keys(ctx.config.roleOverrides).length,
        },
        null,
        2,
      ),
    });
  }

  // 2. Check contradictory role contracts (readOnly=true with write_file_proposal)
  const contradictoryRoles = Object.values(effectiveRoles).filter(
    (role) => role.readOnly && role.allowedCapabilities.includes('write_file_proposal'),
  );
  if (contradictoryRoles.length > 0) {
    recommendations.push({
      id: 'occ-contradictory-readonly-write',
      severity: 'critical',
      category: 'contracts',
      title: 'Противоречие контракта ролей: readOnly=true при наличии write_file_proposal',
      whatsWrong: `У ролей [${contradictoryRoles.map((r) => r.roleKey).join(', ')}] установлен флаг readOnly=true, но в списке возможностей присутствует write_file_proposal.`,
      whyItMatters: 'intersectCapabilities() заблокирует write_file_proposal из-за readOnly=true, из-за чего агент и оркестратор будут ожидать право записи, которого фактически нет.',
      howToFix: 'Удалить write_file_proposal из readOnly-ролей в переопределениях OCC (или снять readOnly для пишущих ролей).',
      affectedFiles: ['server/orchestration/roleContracts.ts'],
      canAutoFix: true,
      autoFixKind: 'config',
      autoFixLabel: 'Очистить write_file_proposal у readOnly-ролей',
      autoFixPreview: contradictoryRoles
        .map((r) => `role.${r.roleKey}: - write_file_proposal (readOnly=true)`)
        .join('\n'),
    });
  }

  // 3. Global permission vs write role warning
  if (ctx.fsWriteDeniedInGlobalPermissions) {
    const writers = Object.values(effectiveRoles).filter(
      (role) => !role.readOnly && role.allowedCapabilities.includes('write_file_proposal'),
    );
    if (writers.length > 0) {
      recommendations.push({
        id: 'occ-perm-write-mismatch',
        severity: 'high',
        category: 'security',
        title: 'Глобальная политика запрещает запись файлов при активных пишущих ролях',
        whatsWrong: `В настройках разрешений (perm-fs-write) стоит запрет записи, но роли [${writers.map((r) => r.roleKey).join(', ')}] настроены на изменение файлов.`,
        whyItMatters: 'Делегация задач разработчика/кодера упрётся в блокировку прав на этапе записи, хотя роль допущена в плане.',
        howToFix: 'Либо включите разрешение записи в библиотеке разрешений General Agent, либо переведите роли developer/coder в readOnly через конструктор OCC.',
        affectedFiles: ['server/orchestration/roleContracts.ts', 'server/permissionManager.ts'],
        canAutoFix: true,
        autoFixKind: 'config',
        autoFixLabel: 'Перевести developer/coder в readOnly-аудит (OCC)',
        autoFixPreview: writers.map((r) => `role.${r.roleKey}: readOnly = true`).join('\n'),
      });
    }
  }

  // 4. GodModeGuard pendingConfirmations TTL verification
  const guardPath = path.join(ctx.rootDir, 'server', 'orchestration', 'godModeGuard.ts');
  let guardHasTtlPrune = false;
  try {
    const guardSource = fs.readFileSync(guardPath, 'utf-8');
    guardHasTtlPrune = guardSource.includes('pruneExpiredPendingConfirmations');
  } catch {
    guardHasTtlPrune = false;
  }

  if (!guardHasTtlPrune) {
    recommendations.push({
      id: 'occ-god-ttl-missing',
      severity: 'critical',
      category: 'security',
      title: 'В godModeGuard.ts отсутствует очистка просроченных подтверждений по TTL',
      whatsWrong: 'Поле createdAtMs сохраняется в pendingConfirmations, но просроченные запросы не отфильтровываются при чтении и подтверждении.',
      whyItMatters: 'Старый запрос GOD-режима может оставаться активным до переполнения буфера 256 записей.',
      howToFix: 'Добавить pruneExpiredPendingConfirmations() с чтением godModeConfirmTtlMs из OCC.',
      affectedFiles: ['server/orchestration/godModeGuard.ts'],
      canAutoFix: false,
    });
  } else if (
    ctx.config.orchestrationLimits.godModeConfirmTtlMs < 30_000 ||
    ctx.config.orchestrationLimits.godModeConfirmTtlMs > 900_000
  ) {
    recommendations.push({
      id: 'occ-god-ttl-bounds',
      severity: 'medium',
      category: 'security',
      title: 'Нестандартный TTL подтверждений GOD-режима',
      whatsWrong: `Текущий TTL подтверждений в OCC составляет ${Math.round(ctx.config.orchestrationLimits.godModeConfirmTtlMs / 1000)} сек. (рекомендуется 30–900 сек.).`,
      whyItMatters: 'Слишком короткий TTL мешает пользователю подтвердить действие, а слишком длинный держит критический токен в памяти.',
      howToFix: 'Вернуть рекомендуемый TTL 300 000 мс (5 минут).',
      affectedFiles: ['server/orchestration/godModeGuard.ts'],
      canAutoFix: true,
      autoFixKind: 'config',
      autoFixLabel: 'Установить TTL GOD = 300 000 мс',
      autoFixPreview: `godModeConfirmTtlMs: ${ctx.config.orchestrationLimits.godModeConfirmTtlMs} -> 300000`,
    });
  }

  // 5. Standalone Playbook execution executor boundary (honest real limitation)
  const pbPath = path.join(ctx.rootDir, 'server', 'orchestration', 'playbookEngine.ts');
  try {
    const pbSrc = fs.readFileSync(pbPath, 'utf-8');
    if (pbSrc.includes("status: 'blocked'") && pbSrc.includes('не передан безопасный исполнитель шага')) {
      recommendations.push({
        id: 'occ-playbook-execution-boundary',
        severity: 'info',
        category: 'orchestration',
        title: 'Встроенный исполнитель execution в Playbook Engine по умолчанию блокируется',
        whatsWrong: 'defaultExecutors.execution в server/orchestration/playbookEngine.ts возвращает status="blocked", если вызывающий код не передал собственный phaseExecutors.execution.',
        whyItMatters: 'Бюджеты (max_phases, max_duration_ms, retry_limit, fan_out) уже проверяются в runtime, однако фазы с побочными эффектами требуют явного подключения исполнителя.',
        howToFix: 'Передавайте проверенный phaseExecutors.execution через API/General Agent или используйте Playbook для анализа и верификации.',
        affectedFiles: ['server/orchestration/playbookEngine.ts', 'server/orchestration/playbookValidator.ts'],
        canAutoFix: false,
      });
    }
  } catch {
    // skip if unreadable
  }

  // 6. Broken cross-links inside documentation
  if (brokenLinkDocs.length > 0) {
    const sampleBroken = brokenLinkDocs
      .slice(0, 6)
      .map((doc) => `${doc.path}: [${doc.brokenRefs.slice(0, 3).join(', ')}]`)
      .join('; ');
    recommendations.push({
      id: 'occ-broken-doc-links',
      severity: 'high',
      category: 'documentation',
      title: `Обнаружены битые перекрёстные ссылки в документации (${brokenLinkDocs.length} файл.)`,
      whatsWrong: `Ссылки указывают на отсутствующие пути репозитория: ${sampleBroken}`,
      whyItMatters: 'Агенты и разработчики получают неверные ссылки при навигации по архитектуре и регламентам.',
      howToFix: 'Откройте отмеченные документы во вкладке «Документы и код» и обновите пути на актуальные.',
      affectedFiles: brokenLinkDocs.map((d) => d.path),
      canAutoFix: false,
    });
  }

  // 7. Orphaned documents without incoming references
  if (orphanDocs.length > 0) {
    const patch = buildOrphanDocsAppendPatch(
      ctx.rootDir,
      orphanDocs.map((doc) => doc.path),
    );
    recommendations.push({
      id: 'occ-orphan-docs-index',
      severity: 'medium',
      category: 'documentation',
      title: `Найдены несвязанные документы-сироты (${orphanDocs.length})`,
      whatsWrong: `На следующие документы нет ни одной входящей ссылки из README/индексов или кода: ${orphanDocs.slice(0, 5).map((d) => d.path).join(', ')}${orphanDocs.length > 5 ? '…' : ''}.`,
      whyItMatters: 'Такие документы выпадают из контекста обзора системы и не попадают в дерево зависимостей.',
      howToFix: 'Добавить ссылки на обнаруженные документы в индекс docs/README.md (с предварительным просмотром diff и откатом).',
      affectedFiles: ['docs/README.md', ...orphanDocs.slice(0, 10).map((d) => d.path)],
      canAutoFix: Boolean(patch),
      ...(patch
        ? {
            autoFixKind: 'file' as const,
            autoFixLabel: 'Добавить ссылки в docs/README.md',
            autoFixPreview: patch.preview,
          }
        : {}),
    });
  }

  // 8. Draft governance / architecture docs
  if (draftDocs.length > 0) {
    recommendations.push({
      id: 'occ-draft-docs-present',
      severity: 'info',
      category: 'documentation',
      title: `В репозитории присутствуют черновые регламенты status=draft (${draftDocs.length})`,
      whatsWrong: `Документы со статусом draft (${draftDocs.map((d) => d.path).join(', ')}) не проходят строгий допуск readApprovedKnowledgeDocument().`,
      whyItMatters: 'Оркестратор Team Execution привязывает к контрактам только документы со статусом approved.',
      howToFix: 'Проверьте содержание черновиков во вкладке редактора OCC и переведите готовые спецификации в approved после ревью.',
      affectedFiles: draftDocs.map((d) => d.path),
      canAutoFix: false,
    });
  }

  // 9. Role contract mapping notice (reviewer -> analyst alias)
  if (!Object.prototype.hasOwnProperty.call(ROLE_CONTRACTS, 'reviewer')) {
    recommendations.push({
      id: 'occ-reviewer-alias-note',
      severity: 'info',
      category: 'contracts',
      title: 'Роль "reviewer" на уровне backend отображается на контракт "analyst"',
      whatsWrong: 'В UI присутствует персона/роль reviewer, тогда как resolveRoleContract("reviewer") делегирует к ROLE_CONTRACTS.analyst (docs/knowledge/roles/analyst.md).',
      whyItMatters: 'При редактировании прав и лимитов в OCC для UI-ревьюера нужно учитывать контракт analyst.',
      howToFix: 'Настраивайте возможности и уровень модели для роли analyst или создайте явный профиль роли.',
      affectedFiles: ['server/orchestration/roleContracts.ts'],
      canAutoFix: false,
    });
  }

  // 10. Knowledge library diagnostics (formatting auto-repair + structural issues)
  const knowledgeDir = path.join(ctx.rootDir, 'docs', 'knowledge');
  if (fs.existsSync(knowledgeDir)) {
    try {
      const docReport = diagnoseAgentDocumentation(ctx.rootDir);
      const fixableIssues = docReport.issues.filter((issue) => FIXABLE_DOC_ISSUE_CODES.has(issue.code));
      const structuralIssues = docReport.issues.filter((issue) => !FIXABLE_DOC_ISSUE_CODES.has(issue.code));

      if (fixableIssues.length > 0) {
        const affectedPaths = Array.from(new Set(fixableIssues.map((issue) => issue.path)));
        const previewLines = fixableIssues
          .slice(0, 20)
          .map((issue) => `~ ${issue.path} [${issue.code}]: ${issue.detail}`);
        recommendations.push({
          id: 'occ-knowledge-docs-formatting',
          severity: 'medium',
          category: 'documentation',
          title: `Нарушения форматирования в базе знаний (${fixableIssues.length})`,
          whatsWrong: `В файлах docs/knowledge обнаружены безопасные для автоисправления проблемы (UTF-8 BOM, CRLF или отсутствие завершающего перевода строки): ${affectedPaths.slice(0, 5).join(', ')}${affectedPaths.length > 5 ? '…' : ''}.`,
          whyItMatters: 'Единый формат UTF-8/LF снижает риск сбоев парсера frontmatter и лишних diff при обновлении регламентов агентов.',
          howToFix: 'Выполнить безопасную нормализацию форматирования через встроенный модуль diagnoseAgentDocumentation (метаданные, frontmatter и повреждённые файлы не изменяются).',
          affectedFiles: affectedPaths.slice(0, 15),
          canAutoFix: true,
          autoFixKind: 'file',
          autoFixLabel: 'Исправить форматирование (BOM/LF/EOF)',
          autoFixPreview: previewLines.join('\n'),
        });
      }

      if (structuralIssues.length > 0) {
        const affectedPaths = Array.from(new Set(structuralIssues.map((issue) => issue.path)));
        recommendations.push({
          id: 'occ-knowledge-docs-structural',
          severity: 'high',
          category: 'documentation',
          title: `Структурные ошибки в документах базы знаний (${structuralIssues.length})`,
          whatsWrong: structuralIssues
            .slice(0, 5)
            .map((issue) => `${issue.path} [${issue.code}]: ${issue.detail}`)
            .join('; '),
          whyItMatters: 'Некорректный UTF-8, дублирующиеся ID, невалидный frontmatter или превышение лимита 64 КБ мешают надёжной загрузке знаний в оркестратор.',
          howToFix: 'Исправьте указанные документы вручную во вкладке редактора OCC — автоматическая перезапись для этих типов проблем отключена.',
          affectedFiles: affectedPaths.slice(0, 15),
          canAutoFix: false,
        });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      recommendations.push({
        id: 'occ-knowledge-docs-scan-failed',
        severity: 'high',
        category: 'documentation',
        title: 'Проверка базы знаний OCC не выполнена',
        whatsWrong: 'Сканер docs/knowledge завершился ошибкой: ' + detail,
        whyItMatters: 'Отсутствие findings не означает отсутствие проблем, если проверка не завершилась. Результаты документационной диагностики в этом запуске неполные.',
        howToFix: 'Проверьте доступность docs/knowledge и права чтения файлов, устраните причину ошибки и повторите диагностику OCC.',
        affectedFiles: ['docs/knowledge'],
        canAutoFix: false,
      });
    }
  } else {
    recommendations.push({
      id: 'occ-knowledge-docs-scan-failed',
      severity: 'high',
      category: 'documentation',
      title: 'Проверка базы знаний OCC пропущена',
      whatsWrong: 'Каталог docs/knowledge не найден, поэтому runtime-документы не были проверены.',
      whyItMatters: 'Нельзя считать документационную диагностику успешной, если обязательный каталог знаний отсутствует.',
      howToFix: 'Восстановите docs/knowledge из структуры проекта и повторите диагностику OCC.',
      affectedFiles: ['docs/knowledge'],
      canAutoFix: false,
    });
  }

  return recommendations;
}

export function applyOccRecommendation(
  recommendationId: string,
  ctx: OccDiagnosticsContext,
): {
  ok: true;
  recommendationId: string;
  historyEntry: OccChangeHistoryEntry;
  config?: OccRuntimeConfig;
} {
  const currentConfig = readOccConfig();

  if (recommendationId === 'occ-init-runtime-config') {
    const saved = saveOccConfig(currentConfig, {
      kind: 'recommendation',
      title: 'Инициализация базового профиля occ-config.json',
      summary: 'Сохранён исходный профиль конфигурации OCC с текущими лимитами и оформлением',
    });
    return { ok: true, recommendationId, historyEntry: saved.historyEntry, config: saved.config };
  }

  if (recommendationId === 'occ-contradictory-readonly-write') {
    const nextConfig = structuredClone(currentConfig);
    const effectiveRoles = getEffectiveRoleContracts();
    for (const role of Object.values(effectiveRoles)) {
      if (role.readOnly && role.allowedCapabilities.includes('write_file_proposal')) {
        const cleanedCaps = role.allowedCapabilities.filter((cap) => cap !== 'write_file_proposal');
        nextConfig.roleOverrides[role.roleKey] = {
          ...(nextConfig.roleOverrides[role.roleKey] ?? { roleKey: role.roleKey }),
          roleKey: role.roleKey,
          readOnly: true,
          allowedCapabilities: cleanedCaps,
        };
      }
    }
    const saved = saveOccConfig(nextConfig, {
      kind: 'recommendation',
      title: 'Исправление противоречий readOnly и write_file_proposal',
      summary: 'Удалена возможность write_file_proposal у ролей с флагом readOnly=true',
    });
    return { ok: true, recommendationId, historyEntry: saved.historyEntry, config: saved.config };
  }

  if (recommendationId === 'occ-perm-write-mismatch') {
    const nextConfig = structuredClone(currentConfig);
    const effectiveRoles = getEffectiveRoleContracts();
    for (const role of Object.values(effectiveRoles)) {
      if (!role.readOnly && role.allowedCapabilities.includes('write_file_proposal')) {
        nextConfig.roleOverrides[role.roleKey] = {
          ...(nextConfig.roleOverrides[role.roleKey] ?? { roleKey: role.roleKey }),
          roleKey: role.roleKey,
          readOnly: true,
          allowedCapabilities: role.allowedCapabilities.filter((cap) => cap !== 'write_file_proposal'),
        };
      }
    }
    const saved = saveOccConfig(nextConfig, {
      kind: 'recommendation',
      title: 'Синхронизация пишущих ролей с запретом записи файлов',
      summary: 'Роли с записью переведены в режим readOnly через OCC для соответствия perm-fs-write=deny',
    });
    return { ok: true, recommendationId, historyEntry: saved.historyEntry, config: saved.config };
  }

  if (recommendationId === 'occ-god-ttl-bounds') {
    const nextConfig = structuredClone(currentConfig);
    nextConfig.orchestrationLimits.godModeConfirmTtlMs = 300_000;
    const saved = saveOccConfig(nextConfig, {
      kind: 'recommendation',
      title: 'Нормализация TTL подтверждений GOD-режима',
      summary: 'godModeConfirmTtlMs установлен на 300 000 мс (5 минут)',
    });
    return { ok: true, recommendationId, historyEntry: saved.historyEntry, config: saved.config };
  }

  if (recommendationId === 'occ-orphan-docs-index') {
    const orphanPaths = ctx.files.filter((file) => file.isOrphan).map((file) => file.path);
    const patch = buildOrphanDocsAppendPatch(ctx.rootDir, orphanPaths);
    if (!patch) {
      throw new Error('Все документы уже проиндексированы в docs/README.md.');
    }
    const writeRes = writeOccWorkspaceFile(ctx.rootDir, patch.targetPath, patch.nextContent);
    const historyEntry = appendOccHistory({
      kind: 'file',
      title: 'Индексация документов-сирот в docs/README.md',
      target: writeRes.path,
      summary: `Добавлены ссылки на несвязанные документы в ${writeRes.path}`,
      fileBackup: {
        path: writeRes.path,
        existedBefore: writeRes.existedBefore,
        previousContent: writeRes.previousContent,
        afterContent: patch.nextContent,
      },
    });
    return { ok: true, recommendationId, historyEntry };
  }

  if (recommendationId === 'occ-knowledge-docs-formatting') {
    const knowledgeDir = path.join(ctx.rootDir, 'docs', 'knowledge');
    if (!fs.existsSync(knowledgeDir)) {
      throw new Error('Каталог docs/knowledge не найден.');
    }
    const beforeReport = diagnoseAgentDocumentation(ctx.rootDir);
    const fixablePaths = Array.from(
      new Set(
        beforeReport.issues
          .filter((issue) => FIXABLE_DOC_ISSUE_CODES.has(issue.code))
          .map((issue) => issue.path),
      ),
    );
    if (fixablePaths.length === 0) {
      throw new Error('Нарушений форматирования для автоисправления в docs/knowledge не обнаружено.');
    }
    const beforeContents = new Map(
      fixablePaths
        .filter((relPath) => fs.existsSync(path.join(ctx.rootDir, relPath)))
        .map((relPath) => [relPath, fs.readFileSync(path.join(ctx.rootDir, relPath), 'utf-8')]),
    );
    const repaired = diagnoseAgentDocumentation(ctx.rootDir, { fixMinorFormatting: true });
    if (repaired.fixedFiles.length === 0) {
      throw new Error('Не удалось выполнить безопасное исправление форматирования.');
    }
    const fileBackups = repaired.fixedFiles.map((relPath) => {
      const previousContent = beforeContents.get(relPath);
      if (previousContent === undefined) {
        throw new Error('Не удалось сохранить исходное содержимое ' + relPath + '; пакетная операция не может быть записана в историю.');
      }
      return {
        path: relPath,
        existedBefore: true,
        previousContent,
        afterContent: fs.readFileSync(path.join(ctx.rootDir, relPath), 'utf-8'),
      };
    });
    const historyEntry = appendOccHistory({
      kind: 'file',
      title: 'Нормализация форматирования docs/knowledge (' + repaired.fixedFiles.length + ')',
      target: repaired.fixedFiles.length === 1 ? repaired.fixedFiles[0] : 'docs/knowledge',
      summary: 'Исправлено форматирование (BOM/LF/EOF) в файлах: ' + repaired.fixedFiles.join(', '),
      ...(fileBackups.length === 1 ? { fileBackup: fileBackups[0] } : { fileBackups }),
    });
    return { ok: true, recommendationId, historyEntry };
  }

  throw new Error(`Полуавтоматическое исправление "${recommendationId}" недоступно или уже применено.`);
}
