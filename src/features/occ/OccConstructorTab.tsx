import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Lock,
  Palette,
  RotateCcw,
  Save,
  Shield,
  ShieldAlert,
  Sliders,
  Terminal,
} from 'lucide-react';
import { ModelMascot } from '../../components/agent/ModelMascot';
import { TerminalBlock } from '../../components/agent/TerminalBlock';
import {
  UniversalListStateView,
  UniversalListToolbar,
} from '../../components/shared/UniversalList';
import { DEFAULT_OCC_CONFIG } from '../../data/occDefaults';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type {
  AgentActivity,
  CommandProposal,
  GeneralAgentAuthorityMode,
  OccModelTier,
  OccRoleOverride,
  OccRuntimeConfig,
  OccWorkspaceState,
  RolePersonaKind,
  ServerStatus,
} from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { grantScopedSideEffectClickApproval } from '../../utils/sideEffectApproval';
import { OccImportanceModal } from './OccImportanceModal';

interface OccConstructorTabProps {
  occState: OccWorkspaceState;
  onStateUpdated: (nextState: OccWorkspaceState) => void;
}

const ALL_CAPABILITIES = [
  'read_file',
  'search_code',
  'list_files',
  'read_knowledge',
  'write_file_proposal',
  'run_command_proposal',
  'approve_graph',
  'decompose_tasks',
] as const;

const MODEL_TIERS: Array<{ value: OccModelTier; label: string }> = [
  { value: 'lightweight', label: 'lightweight (быстрая)' },
  { value: 'standard', label: 'standard (баланс)' },
  { value: 'strong', label: 'strong (сложные задачи)' },
];

const AUTHORITY_MODES: Array<{
  id: GeneralAgentAuthorityMode;
  label: string;
  desc: string;
}> = [
  { id: 'standard', label: 'LITE (Безопасный)', desc: 'Базовые ограничения и подтверждения' },
  { id: 'god', label: 'EXPERT (Опасный с подтверждением)', desc: 'Расширенные права внутри проектов и команд со стоп-контролем' },
  { id: 'profi', label: 'PROFI (Максимум без ограничений)', desc: 'Максимум без ограничений и без проекта (требует 3-этапную верификацию)' },
];

const AUTHORITIES_SHORT: Record<GeneralAgentAuthorityMode, string> = {
  standard: 'LITE',
  god: 'EXPERT',
  profi: 'PROFI',
};

const ORCHESTRATION_LIMIT_FIELDS = [
  { key: 'teamMaxCycles' as const, label: 'Макс. циклов команды', min: 1, max: 20 },
  { key: 'teamMaxTasksPerCycle' as const, label: 'Макс. задач на цикл', min: 1, max: 50 },
  { key: 'teamMaxContextRetries' as const, label: 'Повторов needs_more_context', min: 0, max: 10 },
  { key: 'playbookDefaultMaxPhases' as const, label: 'Playbook: макс. фаз', min: 1, max: 100 },
  { key: 'playbookDefaultMaxToolCalls' as const, label: 'Playbook: макс. tool calls', min: 1, max: 200 },
  { key: 'playbookDefaultMaxDurationMs' as const, label: 'Playbook: тайм-аут (мс)', min: 5000, max: 600000 },
  { key: 'godModeConfirmTtlMs' as const, label: 'Тайм-аут подтверждения EXPERT (мс)', min: 5000, max: 3600000 },
];

export const OccConstructorTab: React.FC<OccConstructorTabProps> = ({
  occState,
  onStateUpdated,
}) => {
  const {
    generalAgentConfig,
    setGeneralAgentAuthorityMode,
    openProfiModal,
  } = useOneCoreStore();

  const [draft, setDraft] = useState<OccRuntimeConfig>(() => structuredClone(occState.config));
  const [previewPersona, setPreviewPersona] = useState<RolePersonaKind>('developer');
  const [previewStatus, setPreviewStatus] = useState<ServerStatus>('ready');
  const [previewActivity, setPreviewActivity] = useState<AgentActivity>('reading');
  const [previewTerminalStatus, setPreviewTerminalStatus] = useState<CommandProposal['status']>('running');
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [authorityBusy, setAuthorityBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [roleSearch, setRoleSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'overridden' | 'readonly' | 'writable'>('all');
  const [limitSearch, setLimitSearch] = useState('');
  const [presSearch, setPresSearch] = useState('');
  const [presGroup, setPresGroup] = useState<'all' | 'actionStatus' | 'chatInfo' | 'avatarColors' | 'templates'>('all');

  useEffect(() => {
    setDraft(structuredClone(occState.config));
  }, [occState.config]);

  const authorityMode = generalAgentConfig.authorityMode ?? occState.authorityMode ?? 'god';

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(occState.config),
    [draft, occState.config],
  );

  const touchesCriticalPolicy = useMemo(
    () =>
      JSON.stringify(draft.roleOverrides) !== JSON.stringify(occState.config.roleOverrides) ||
      JSON.stringify(draft.orchestrationLimits) !== JSON.stringify(occState.config.orchestrationLimits),
    [draft, occState.config],
  );

  const getDraftRole = (baseRole: OccWorkspaceState['effectiveRoles'][number]) => {
    const ov = draft.roleOverrides[baseRole.roleKey];
    return {
      roleKey: baseRole.roleKey,
      title: ov?.title ?? baseRole.title,
      readOnly: typeof ov?.readOnly === 'boolean' ? ov.readOnly : baseRole.readOnly,
      modelTier: ov?.modelTier ?? baseRole.modelTier,
      allowedCapabilities: ov?.allowedCapabilities ?? baseRole.allowedCapabilities,
      hasDraftOverride: Boolean(ov),
    };
  };

  const filteredRoles = useMemo(() => {
    const q = roleSearch.trim().toLowerCase();
    return occState.effectiveRoles.filter((baseRole) => {
      const ov = draft.roleOverrides[baseRole.roleKey];
      const readOnly = typeof ov?.readOnly === 'boolean' ? ov.readOnly : baseRole.readOnly;
      const title = ov?.title ?? baseRole.title;
      const caps = ov?.allowedCapabilities ?? baseRole.allowedCapabilities;
      if (roleFilter === 'overridden' && !ov) return false;
      if (roleFilter === 'readonly' && !readOnly) return false;
      if (roleFilter === 'writable' && readOnly) return false;
      if (!q) return true;
      return `${baseRole.roleKey} ${title} ${baseRole.knowledgeDocId} ${caps.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [occState.effectiveRoles, draft.roleOverrides, roleSearch, roleFilter]);

  const filteredLimitFields = useMemo(() => {
    const q = limitSearch.trim().toLowerCase();
    if (!q) return ORCHESTRATION_LIMIT_FIELDS;
    return ORCHESTRATION_LIMIT_FIELDS.filter(
      (f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q),
    );
  }, [limitSearch]);

  const updateRoleOverride = (
    baseRole: OccWorkspaceState['effectiveRoles'][number],
    patch: Partial<OccRoleOverride>,
  ) => {
    setDraft((prev) => {
      const currentOv = prev.roleOverrides[baseRole.roleKey];
      const merged: OccRoleOverride = {
        roleKey: baseRole.roleKey,
        title: patch.title ?? currentOv?.title ?? baseRole.title,
        readOnly:
          typeof patch.readOnly === 'boolean'
            ? patch.readOnly
            : typeof currentOv?.readOnly === 'boolean'
              ? currentOv.readOnly
              : baseRole.readOnly,
        modelTier: patch.modelTier ?? currentOv?.modelTier ?? baseRole.modelTier,
        allowedCapabilities:
          patch.allowedCapabilities ?? currentOv?.allowedCapabilities ?? [...baseRole.allowedCapabilities],
      };
      return {
        ...prev,
        roleOverrides: {
          ...prev.roleOverrides,
          [baseRole.roleKey]: merged,
        },
      };
    });
  };

  const resetRoleOverride = (roleKey: string) => {
    setDraft((prev) => {
      const next = { ...prev.roleOverrides };
      delete next[roleKey];
      return { ...prev, roleOverrides: next };
    });
  };

  const toggleCapability = (
    baseRole: OccWorkspaceState['effectiveRoles'][number],
    capability: string,
  ) => {
    const current = getDraftRole(baseRole).allowedCapabilities;
    const nextCaps = current.includes(capability)
      ? current.filter((item) => item !== capability)
      : [...current, capability];
    updateRoleOverride(baseRole, { allowedCapabilities: nextCaps });
  };

  const updateLimit = (key: keyof OccRuntimeConfig['orchestrationLimits'], value: number) => {
    if (!Number.isFinite(value)) return;
    setDraft((prev) => ({
      ...prev,
      orchestrationLimits: {
        ...prev.orchestrationLimits,
        [key]: Math.max(0, Math.round(value)),
      },
    }));
  };

  const handleAuthorityClick = async (nextMode: GeneralAgentAuthorityMode) => {
    setStatusMessage(null);
    if (nextMode === 'profi' && authorityMode !== 'profi') {
      openProfiModal();
      return;
    }
    setAuthorityBusy(true);
    try {
      const res = await setGeneralAgentAuthorityMode(nextMode);
      if (!res.ok) {
        setStatusMessage({ kind: 'err', text: res.error || 'Не удалось сменить режим полномочий' });
      } else {
        const modeLabel = AUTHORITIES_SHORT[nextMode];
        setStatusMessage({ kind: 'ok', text: `Режим полномочий переключён на ${modeLabel}` });
      }
    } finally {
      setAuthorityBusy(false);
    }
  };

  const handleConfirmSave = async () => {
    setSaveBusy(true);
    setStatusMessage(null);
    try {
      grantScopedSideEffectClickApproval('occ.config.write', 'occ-config');
      const res = await apiFetch('/api/occ/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          config: draft,
          summary: 'Обновление контрактов ролей, лимитов и оформления через OCC Конструктор',
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        state?: OccWorkspaceState;
      };
      if (!res.ok || !data.ok || !data.state) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      onStateUpdated(data.state);
      setSaveModalOpen(false);
      setStatusMessage({
        kind: 'ok',
        text: 'Конфигурация One Core Construct сохранена и применена ко всему интерфейсу и серверу.',
      });
    } catch (err) {
      setStatusMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Ошибка сохранения конфигурации OCC',
      });
    } finally {
      setSaveBusy(false);
    }
  };

  const previewCommand: CommandProposal = {
    id: 'occ-preview-cmd',
    command: 'npm test',
    cwd: occState.rootDir,
    shell: 'sh',
    description: 'Проверка сборки и контрактов ядра',
    status: previewTerminalStatus,
    exitCode: previewTerminalStatus === 'failed' ? 1 : 0,
    output: ['> onecore-ai test', '✓ roleContracts: effective roles verified', 'Exit code: 0'],
    canDiagnose: true,
  };

  const chatPreviewKey: keyof OccRuntimeConfig['presentation']['chatInfoMessages'] =
    previewActivity === 'reading'
      ? 'reading'
      : previewActivity === 'editing'
        ? 'editing'
        : previewActivity === 'writing'
          ? 'writing'
          : previewActivity === 'terminal'
            ? 'terminal'
            : previewActivity === 'thinking'
              ? 'thinking'
              : 'generating';

  const savePreviewJson = useMemo(
    () =>
      JSON.stringify(
        {
          roleOverrides: draft.roleOverrides,
          orchestrationLimits: draft.orchestrationLimits,
          presentation: draft.presentation,
        },
        null,
        2,
      ),
    [draft],
  );

  const presQ = presSearch.trim().toLowerCase();
  const actionStatusKeys = (
    Object.keys(draft.presentation.actionStatusTexts) as Array<
      keyof OccRuntimeConfig['presentation']['actionStatusTexts']
    >
  ).filter((k) => !presQ || k.toLowerCase().includes(presQ) || draft.presentation.actionStatusTexts[k].toLowerCase().includes(presQ));

  const chatInfoKeys = (
    Object.keys(draft.presentation.chatInfoMessages) as Array<
      keyof OccRuntimeConfig['presentation']['chatInfoMessages']
    >
  ).filter((k) => !presQ || k.toLowerCase().includes(presQ) || draft.presentation.chatInfoMessages[k].toLowerCase().includes(presQ));

  const avatarColorKeys = (
    Object.keys(draft.presentation.avatarColors) as Array<
      keyof OccRuntimeConfig['presentation']['avatarColors']
    >
  ).filter((k) => !presQ || k.toLowerCase().includes(presQ) || draft.presentation.avatarColors[k].toLowerCase().includes(presQ));

  return (
    <div className="space-y-5">
      {statusMessage && (
        <div
          className={cn(
            'rounded-xl border px-4 py-3 text-xs',
            statusMessage.kind === 'ok'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
              : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200',
          )}
        >
          {statusMessage.text}
        </div>
      )}

      {/* Authority Mode List */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-blue-500" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Режим полномочий основного агента
            </h2>
          </div>
          <span className="font-mono text-xs text-zinc-500">
            Серверный статус: <strong className="text-zinc-800 dark:text-zinc-200">{AUTHORITIES_SHORT[occState.authorityMode] ?? occState.authorityMode}</strong>
            {occState.profiVerified ? ' · PROFI подтверждён' : ''}
          </span>
        </div>

        <div className="mt-3 space-y-2">
          {AUTHORITY_MODES.map((mode) => {
            const active = authorityMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                disabled={authorityBusy}
                onClick={() => void handleAuthorityClick(mode.id)}
                className={cn(
                  'flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition',
                  active
                    ? mode.id === 'profi'
                      ? 'border-rose-500 bg-rose-50/70 dark:border-rose-500 dark:bg-rose-950/30'
                      : 'border-blue-500 bg-blue-50/70 dark:border-blue-500 dark:bg-blue-950/30'
                    : 'border-zinc-200 bg-zinc-50/50 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/40',
                )}
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-zinc-900 dark:text-zinc-100">{mode.label}</div>
                  <p className="mt-0.5 text-[11.5px] text-zinc-600 dark:text-zinc-400">{mode.desc}</p>
                </div>
                {active ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-blue-500" />
                ) : mode.id === 'profi' ? (
                  <Lock className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                ) : null}
              </button>
            );
          })}
        </div>
      </section>

      {/* Role Contracts List */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Конструктор контрактов ролей (Runtime Overrides)
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Переопределения применяются поверх базовых контрактов в <code>server/orchestration/roleContracts.ts</code> и <code>/api/agents/registry</code>.
            </p>
          </div>
          <span className="font-mono text-xs text-zinc-500">
            Активных ролей: {occState.effectiveRoles.length}
          </span>
        </div>

        <UniversalListToolbar
          searchValue={roleSearch}
          onSearchChange={setRoleSearch}
          searchPlaceholder="Поиск роли, документа или capability…"
          searchAriaLabel="Поиск контрактов ролей"
          filters={[
            {
              id: 'occ-role-filter',
              ariaLabel: 'Фильтр контрактов ролей',
              value: roleFilter,
              onChange: (val) => setRoleFilter(val as typeof roleFilter),
              options: [
                { value: 'all', label: 'Все роли' },
                { value: 'overridden', label: 'Переопределённые' },
                { value: 'readonly', label: 'Только readOnly' },
                { value: 'writable', label: 'С записью' },
              ],
            },
          ]}
        />

        <UniversalListStateView
          totalCount={occState.effectiveRoles.length}
          filteredCount={filteredRoles.length}
          hasSearch={Boolean(roleSearch.trim())}
          hasActiveFilters={roleFilter !== 'all'}
          emptyIcon={<Sliders className="h-7 w-7 text-zinc-400" />}
          emptyTitle="Контракты ролей не загружены"
          onResetSearch={() => setRoleSearch('')}
          onResetFilters={() => setRoleFilter('all')}
        >
          <div className="space-y-2.5">
            {filteredRoles.map((baseRole) => {
              const role = getDraftRole(baseRole);
              const contradictory =
                role.readOnly && role.allowedCapabilities.includes('write_file_proposal');
              return (
                <div
                  key={baseRole.roleKey}
                  className={cn(
                    'rounded-xl border p-3.5 space-y-3',
                    contradictory
                      ? 'border-rose-300 bg-rose-50/40 dark:border-rose-800 dark:bg-rose-950/20'
                      : role.hasDraftOverride
                        ? 'border-blue-300 bg-blue-50/30 dark:border-blue-800 dark:bg-blue-950/15'
                        : 'border-zinc-200 bg-zinc-50/50 dark:border-zinc-800 dark:bg-zinc-900/40',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="rounded bg-zinc-200/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                        {baseRole.roleKey}
                      </span>
                      <input
                        type="text"
                        value={role.title}
                        onChange={(e) => updateRoleOverride(baseRole, { title: e.target.value })}
                        aria-label={`Название роли ${baseRole.roleKey}`}
                        className="h-7 rounded border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={role.readOnly}
                          onChange={(e) => updateRoleOverride(baseRole, { readOnly: e.target.checked })}
                          className="h-3.5 w-3.5 accent-blue-600"
                        />
                        <span>readOnly</span>
                      </label>
                      {role.hasDraftOverride && (
                        <button
                          type="button"
                          onClick={() => resetRoleOverride(baseRole.roleKey)}
                          className="rounded border border-zinc-200 bg-white px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                        >
                          Сброс
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-[11px] text-zinc-500">Класс модели:</span>
                    <select
                      value={role.modelTier}
                      onChange={(e) =>
                        updateRoleOverride(baseRole, { modelTier: e.target.value as OccModelTier })
                      }
                      className="h-7 rounded border border-zinc-200 bg-white px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                    >
                      {MODEL_TIERS.map((tier) => (
                        <option key={tier.value} value={tier.value}>
                          {tier.label}
                        </option>
                      ))}
                    </select>
                    <span className="font-mono text-[10.5px] text-zinc-400">
                      doc: {baseRole.knowledgeDocId}
                    </span>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[10.5px] font-medium text-zinc-500">
                      Разрешённые возможности (capabilities):
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_CAPABILITIES.map((cap) => {
                        const active = role.allowedCapabilities.includes(cap);
                        return (
                          <button
                            key={cap}
                            type="button"
                            onClick={() => toggleCapability(baseRole, cap)}
                            className={cn(
                              'rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition',
                              active
                                ? 'border-blue-500 bg-blue-600 text-white'
                                : 'border-zinc-200 bg-white text-zinc-500 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400',
                            )}
                          >
                            {cap}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {contradictory && (
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      Конфликт: readOnly=true заблокирует write_file_proposal при выполнении.
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </UniversalListStateView>
      </section>

      {/* Orchestration & EXPERT TTL Limits List */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-3 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-violet-500" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Лимиты оркестрации (Team / Playbook / EXPERT TTL)
            </h2>
          </div>
          <span className="font-mono text-xs text-zinc-500">
            Активных подтверждений в очереди: {occState.pendingConfirmationsCount}
          </span>
        </div>

        <UniversalListToolbar
          searchValue={limitSearch}
          onSearchChange={setLimitSearch}
          searchPlaceholder="Поиск параметра лимитов оркестрации…"
          searchAriaLabel="Поиск по лимитам оркестрации"
        />

        <div className="space-y-2">
          {filteredLimitFields.map((field) => (
            <label
              key={field.key}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50/60 px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/40"
            >
              <div className="min-w-0">
                <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  {field.label}
                </span>
                <span className="font-mono text-[10px] text-zinc-400">
                  {field.key} · диапазон {field.min}–{field.max}
                </span>
              </div>
              <input
                type="number"
                min={field.min}
                max={field.max}
                value={draft.orchestrationLimits[field.key]}
                onChange={(e) => updateLimit(field.key, Number(e.target.value))}
                className="h-8 w-36 rounded-lg border border-zinc-200 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </label>
          ))}
        </div>
      </section>

      {/* Presentation Editor + Live Interactive Preview */}
      <div className="grid gap-5 xl:grid-cols-12">
        {/* Left: Filterable Controls List */}
        <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950 xl:col-span-7">
          <div className="flex items-center gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <Palette className="h-4 w-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Тексты статусов, цвета аватара, шаблоны терминала и журнала
            </h2>
          </div>

          <UniversalListToolbar
            searchValue={presSearch}
            onSearchChange={setPresSearch}
            searchPlaceholder="Поиск по ключам текстов, цветов и шаблонов…"
            searchAriaLabel="Поиск параметров отображения"
            filters={[
              {
                id: 'occ-pres-group-filter',
                ariaLabel: 'Группа параметров отображения',
                value: presGroup,
                onChange: (val) => setPresGroup(val as typeof presGroup),
                options: [
                  { value: 'all', label: 'Все группы' },
                  { value: 'actionStatus', label: 'Статусы маскота' },
                  { value: 'chatInfo', label: 'Инфо чата' },
                  { value: 'avatarColors', label: 'Цвета аватара' },
                  { value: 'templates', label: 'Терминал и журнал' },
                ],
              },
            ]}
          />

          {(presGroup === 'all' || presGroup === 'actionStatus') && actionStatusKeys.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Тексты состояний маскота и навигации
              </h3>
              <div className="space-y-2">
                {actionStatusKeys.map((key) => (
                  <label key={key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                    <span className="font-mono text-[10.5px] text-zinc-500">{key}</span>
                    <input
                      type="text"
                      value={draft.presentation.actionStatusTexts[key]}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          presentation: {
                            ...prev.presentation,
                            actionStatusTexts: {
                              ...prev.presentation.actionStatusTexts,
                              [key]: e.target.value,
                            },
                          },
                        }))
                      }
                      className="h-8 w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          {(presGroup === 'all' || presGroup === 'chatInfo') && chatInfoKeys.length > 0 && (
            <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Информационные статусы в карточках чата
              </h3>
              <div className="space-y-2">
                {chatInfoKeys.map((key) => (
                  <label key={key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                    <span className="font-mono text-[10.5px] text-zinc-500">chat.{key}</span>
                    <input
                      type="text"
                      value={draft.presentation.chatInfoMessages[key]}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          presentation: {
                            ...prev.presentation,
                            chatInfoMessages: {
                              ...prev.presentation.chatInfoMessages,
                              [key]: e.target.value,
                            },
                          },
                        }))
                      }
                      className="h-8 w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          {(presGroup === 'all' || presGroup === 'avatarColors') && avatarColorKeys.length > 0 && (
            <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Цвета аватара (ModelMascot) по ролям и состояниям
              </h3>
              <div className="space-y-2">
                {avatarColorKeys.map((key) => (
                  <label key={key} className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
                    <span className="font-mono text-[10.5px] text-zinc-500">{key}</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={draft.presentation.avatarColors[key]}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            presentation: {
                              ...prev.presentation,
                              avatarColors: {
                                ...prev.presentation.avatarColors,
                                [key]: e.target.value,
                              },
                            },
                          }))
                        }
                        className="w-24 rounded border border-zinc-200 bg-transparent px-2 py-1 font-mono text-xs text-zinc-900 outline-none dark:border-zinc-700 dark:text-zinc-100"
                      />
                      <input
                        type="color"
                        value={draft.presentation.avatarColors[key]}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            presentation: {
                              ...prev.presentation,
                              avatarColors: {
                                ...prev.presentation.avatarColors,
                                [key]: e.target.value,
                              },
                            },
                          }))
                        }
                        className="h-7 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                      />
                    </div>
                  </label>
                ))}
              </div>
            </div>
          )}

          {(presGroup === 'all' || presGroup === 'templates') && (
            <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                <Terminal className="h-3.5 w-3.5 text-zinc-500" />
                Шаблоны TerminalBlock и Журнала операций
              </h3>
              <div className="space-y-2">
                <label className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                  <span className="text-[11px] text-zinc-500">Префикс шапки терминала</span>
                  <input
                    type="text"
                    placeholder="Напр.: [OCC-SHELL]"
                    value={draft.presentation.terminalTemplate.prefix}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        presentation: {
                          ...prev.presentation,
                          terminalTemplate: {
                            ...prev.presentation.terminalTemplate,
                            prefix: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-8 w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </label>
                <label className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                  <span className="text-[11px] text-zinc-500">Префикс строк вывода</span>
                  <input
                    type="text"
                    placeholder="Напр.: ›"
                    value={draft.presentation.terminalTemplate.logLinePrefix}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        presentation: {
                          ...prev.presentation,
                          terminalTemplate: {
                            ...prev.presentation.terminalTemplate,
                            logLinePrefix: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-8 w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </label>
                <label className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                  <span className="text-[11px] text-zinc-500">Метка статуса: выполнение</span>
                  <input
                    type="text"
                    value={draft.presentation.terminalTemplate.statusRunningLabel}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        presentation: {
                          ...prev.presentation,
                          terminalTemplate: {
                            ...prev.presentation.terminalTemplate,
                            statusRunningLabel: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-8 w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </label>
                <label className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                  <span className="text-[11px] text-zinc-500">Метка статуса: успех</span>
                  <input
                    type="text"
                    value={draft.presentation.terminalTemplate.statusSuccessLabel}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        presentation: {
                          ...prev.presentation,
                          terminalTemplate: {
                            ...prev.presentation.terminalTemplate,
                            statusSuccessLabel: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-8 w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </label>
                <label className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                  <span className="text-[11px] text-zinc-500">Префикс записей журнала</span>
                  <input
                    type="text"
                    placeholder="Напр.: [CORE]"
                    value={draft.presentation.journalTemplate.defaultPrefix}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        presentation: {
                          ...prev.presentation,
                          journalTemplate: {
                            ...prev.presentation.journalTemplate,
                            defaultPrefix: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-8 w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                  <span>Показывать время в TerminalBlock</span>
                  <input
                    type="checkbox"
                    checked={draft.presentation.terminalTemplate.showTimestamp}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        presentation: {
                          ...prev.presentation,
                          terminalTemplate: {
                            ...prev.presentation.terminalTemplate,
                            showTimestamp: e.target.checked,
                          },
                        },
                      }))
                    }
                    className="h-3.5 w-3.5 accent-blue-600"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
                  <span>Показывать бейдж роли / категории в журнале</span>
                  <input
                    type="checkbox"
                    checked={draft.presentation.journalTemplate.showRoleBadge}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        presentation: {
                          ...prev.presentation,
                          journalTemplate: {
                            ...prev.presentation.journalTemplate,
                            showRoleBadge: e.target.checked,
                          },
                        },
                      }))
                    }
                    className="h-3.5 w-3.5 accent-blue-600"
                  />
                </label>
              </div>
            </div>
          )}
        </section>

        {/* Right: Live Interactive Preview */}
        <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950 xl:col-span-5">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-blue-500" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Живой предпросмотр интерфейса
              </h2>
            </div>
            <span className="font-mono text-[10.5px] text-zinc-400">Обновляется мгновенно</span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <select
              value={previewPersona}
              onChange={(e) => setPreviewPersona(e.target.value as RolePersonaKind)}
              aria-label="Персона превью"
              className="h-8 rounded-lg border border-zinc-200 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="developer">developer</option>
              <option value="architect">architect</option>
              <option value="reviewer">reviewer</option>
              <option value="qa">qa</option>
              <option value="custom">custom</option>
            </select>
            <select
              value={previewStatus}
              onChange={(e) => setPreviewStatus(e.target.value as ServerStatus)}
              aria-label="Статус сервера превью"
              className="h-8 rounded-lg border border-zinc-200 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="ready">ready</option>
              <option value="generating">generating</option>
              <option value="loading">loading</option>
              <option value="stopped">stopped</option>
              <option value="error">error</option>
            </select>
            <select
              value={previewActivity}
              onChange={(e) => setPreviewActivity(e.target.value as AgentActivity)}
              aria-label="Активность агента превью"
              className="h-8 rounded-lg border border-zinc-200 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="idle">idle</option>
              <option value="thinking">thinking</option>
              <option value="reading">reading</option>
              <option value="editing">editing</option>
              <option value="writing">writing</option>
              <option value="terminal">terminal</option>
            </select>
            <select
              value={previewTerminalStatus}
              onChange={(e) => setPreviewTerminalStatus(e.target.value as CommandProposal['status'])}
              aria-label="Статус терминала превью"
              className="h-8 rounded-lg border border-zinc-200 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="pending">terminal: pending</option>
              <option value="running">terminal: running</option>
              <option value="success">terminal: success</option>
              <option value="failed">terminal: failed</option>
            </select>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <ModelMascot
              status={previewStatus}
              activity={previewActivity}
              persona={previewPersona}
              roleName="Разработчик"
              modelName="qwen2.5-coder"
              tokensPerSec={42}
              presentationOverride={draft.presentation}
            />
          </div>

          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="text-[10.5px] font-semibold uppercase text-zinc-500">
              Инфо-строка в сообщении чата
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
              <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                ONE CORE AI · Ассистент
              </span>
              <span className="text-blue-600 dark:text-blue-400">
                {draft.presentation.chatInfoMessages[chatPreviewKey]}
              </span>
            </div>
          </div>

          <TerminalBlock
            command={previewCommand}
            onRun={() => setPreviewTerminalStatus('success')}
            onSkip={() => setPreviewTerminalStatus('skipped')}
            onDiagnose={() => setPreviewTerminalStatus('failed')}
            presentationOverride={draft.presentation}
          />

          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="text-[10.5px] font-semibold uppercase text-zinc-500">
              Превью строки журнала
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                {draft.presentation.journalTemplate.defaultPrefix
                  ? `${draft.presentation.journalTemplate.defaultPrefix} OCC · Проверка записи файла`
                  : 'OCC · Проверка записи файла'}
              </span>
              {draft.presentation.journalTemplate.showRoleBadge && (
                <span className="text-[10px] text-zinc-400">Система</span>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Action Footer */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
          {touchesCriticalPolicy && (
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-500" />
          )}
          <span>
            {isDirty
              ? 'Есть несохранённые изменения конструктора OCC.'
              : 'Черновик синхронизирован с сервером (occ-config.json).'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setDraft(structuredClone(DEFAULT_OCC_CONFIG))}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Сбросить по умолчанию
          </button>
          <button
            type="button"
            disabled={!isDirty}
            onClick={() => setDraft(structuredClone(occState.config))}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          >
            Отменить правки
          </button>
          <button
            type="button"
            onClick={() => setSaveModalOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white transition hover:bg-blue-500"
          >
            <Save className="h-3.5 w-3.5" />
            Сохранить конфигурацию ядра
          </button>
        </div>
      </section>

      <OccImportanceModal
        open={saveModalOpen}
        title="Сохранить конфигурацию One Core Construct"
        description={
          touchesCriticalPolicy
            ? 'Изменяются контракты ролей и/или лимиты оркестрации (включая TTL режима EXPERT). Новые правила вступят в силу немедленно.'
            : 'Будут обновлены настройки отображения текстов, цветов аватара и шаблонов терминала/журнала.'
        }
        riskLevel={touchesCriticalPolicy ? 'critical' : 'medium'}
        previewDiff={savePreviewJson}
        confirmLabel="Сохранить occ-config.json"
        busy={saveBusy}
        onConfirm={handleConfirmSave}
        onCancel={() => !saveBusy && setSaveModalOpen(false)}
      />
    </div>
  );
};
