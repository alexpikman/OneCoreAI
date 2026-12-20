export const SIDE_EFFECT_APPROVAL_EVENT = 'onecore:request-side-effect-approval';

export interface SideEffectApprovalChallenge {
  scope: string;
  resource: string;
  method?: string;
  path?: string;
  preview?: {
    title: string;
    details: string[];
  };
}

export interface SideEffectApprovalRequest extends SideEffectApprovalChallenge {
  resolve: (confirmed: boolean) => void;
}

const SCOPE_LABELS_RU: Record<string, string> = {
  'model.download': 'Загрузка или установка локальной модели',
  'model.manage': 'Управление локальной моделью или runtime (запуск, остановка, удаление, импорт)',
  'filesystem.create-directory': 'Создание папки в файловой системе',
  'project.delete': 'Удаление проекта из ONE CORE AI',
  'ssh.connect': 'Проверка или подключение по SSH',
  'browser.network': 'Сетевой запрос браузера или MCP-инспекция',
  'github.verify': 'Проверка доступа или синхронизации с GitHub',
  'gateway.verify': 'Проверка подключения шлюза мессенджера',
  'project.file.write': 'Запись или изменение файла в проекте',
  'project.terminal': 'Выполнение команды в терминале проекта',
  'project.git.mutate': 'Изменяющая операция Git в репозитории',
  'project.undo': 'Откат последнего изменения в проекте',
  'project.task.mutate': 'Сохранение предложенных агентом задач проекта',
  'agent.team-run': 'Запуск командной оркестрации агентов',
  'agent.playbook-run': 'Запуск или отмена Playbook Engine',
  'agent.god-confirm': 'Выполнение подтверждённой операции режима EXPERT',
  'agent.profi': 'Выполнение операции режима PROFI',
  'agent.skill-manage': 'Импорт, утверждение или отзыв навыка в Skill Registry',
  'agent.tool-policy.write': 'Запись 3-режимной политики инструментов и ролей агента в ядро проекта',
  'configuration.apply': 'Применение или восстановление конфигурации Designer',
  'configuration.pair': 'Выпуск одноразового кода сопряжения Designer',
  'voice.model-download': 'Загрузка голосовой модели STT/TTS',
  'voice.model-manage': 'Управление локальной голосовой моделью или ключом',
  'voice.server-manage': 'Установка, запуск или остановка локального голосового сервера',
  'voice.audio': 'Распознавание речи (STT) или синтез речи (TTS)',
  'occ.config.write': 'Изменение конфигурации ядра, лимитов, ролей или оформления в One Core Construct',
  'occ.file.write': 'Редактирование документа или исходного файла репозитория через One Core Construct',
  'occ.history.rollback': 'Откат конфигурации или файла к предыдущей точке истории One Core Construct',
  'storage.paths.write': 'Изменение путей хранения данных, журналов или моделей ONE CORE AI',
  'security.secret.write': 'Сохранение или удаление секрета/API-ключа в защищённом хранилище',
};

export function describeSideEffectScope(scope: string): string {
  return SCOPE_LABELS_RU[scope] || `Операция с побочным эффектом (${scope})`;
}

let activeHostCount = 0;

export function registerSideEffectApprovalHost(): () => void {
  activeHostCount += 1;
  return () => {
    activeHostCount = Math.max(0, activeHostCount - 1);
  };
}

export function requestSideEffectApproval(challenge: SideEffectApprovalChallenge): Promise<boolean> {
  if (typeof window === 'undefined' || activeHostCount <= 0) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    window.dispatchEvent(
      new CustomEvent<SideEffectApprovalRequest>(SIDE_EFFECT_APPROVAL_EVENT, {
        detail: { ...challenge, resolve },
      }),
    );
  });
}

interface ClickApprovalEntry {
  scope: string;
  resource: string;
  expiresAt: number;
}

const CLICK_APPROVAL_TTL_MS = 10_000;
const scopedClickGrants: ClickApprovalEntry[] = [];

function normalizeResourceKey(resource: string): string {
  return resource.trim().slice(0, 180);
}

/**
 * Registers a single-use UI click grant right after an explicit user click inside a dedicated
 * confirmation UI control (such as a destructive confirmation dialog or GOD confirmation card),
 * so apiFetch can mint the server-side one-time ticket without showing a duplicate modal.
 */
export function grantScopedSideEffectClickApproval(scope: string, resource: string): void {
  const normalizedResource = normalizeResourceKey(resource);
  if (!scope || !normalizedResource) return;
  const now = Date.now();
  for (let i = scopedClickGrants.length - 1; i >= 0; i -= 1) {
    if (scopedClickGrants[i].expiresAt <= now) {
      scopedClickGrants.splice(i, 1);
    }
  }
  scopedClickGrants.push({
    scope,
    resource: normalizedResource,
    expiresAt: now + CLICK_APPROVAL_TTL_MS,
  });
  if (scopedClickGrants.length > 32) {
    scopedClickGrants.splice(0, scopedClickGrants.length - 32);
  }
}

export function consumeScopedSideEffectClickApproval(scope: string, resource: string): boolean {
  const normalizedResource = normalizeResourceKey(resource);
  const now = Date.now();
  for (let i = scopedClickGrants.length - 1; i >= 0; i -= 1) {
    if (scopedClickGrants[i].expiresAt <= now) {
      scopedClickGrants.splice(i, 1);
      continue;
    }
    if (scopedClickGrants[i].scope === scope && scopedClickGrants[i].resource === normalizedResource) {
      scopedClickGrants.splice(i, 1);
      return true;
    }
  }
  return false;
}
