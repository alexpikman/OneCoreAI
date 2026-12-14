import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  ClipboardCheck,
  ClipboardList,
  ExternalLink,
  FileCode2,
  FileText,
  FolderGit2,
  GitBranch,
  Hash,
  Layers3,
  Loader2,
  Network,
  RefreshCw,
  Save,
  ShieldCheck,
  Table2,
  Workflow,
} from 'lucide-react';
import {
  IntelligenceDocumentViewerModal,
  type IntelligenceDocStatus,
  type IntelligenceViewerCatalogItem,
} from '../../components/ai-resources/IntelligenceDocumentViewerModal';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import { OccImportanceModal } from '../../features/occ/OccImportanceModal';
import {
  DIRECTORY_TERMS,
  EMPTY_DRAFT,
  PROJECT_CONSTANTS,
  REFERENCE_TABLES,
  SOURCE_LABELS,
  STATUS_LABELS,
  type ConstantEntry,
  type ExternalReference,
  type ReferenceDraft,
  type ReferenceSourceType,
  type ReferenceStatus,
  type ReferenceTableItem,
  type TermEntry,
} from './DirectoriesPage';
import type { OccFileImpactAnalysis, OccWorkspaceFileEntry, OccWorkspaceState } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { requestDeleteWarning } from '../../utils/deleteWarning';
import { grantScopedSideEffectClickApproval } from '../../utils/sideEffectApproval';

const GITHUB_DOC_BASE_URL =
  'https://github.com/alexpikman/OneCoreAI/blob/main/docs/intelligence-architecture/';

type DocGroupId = 'local' | 'runtime' | 'regulations' | 'references' | 'files';

interface KnowledgeDocumentSummary {
  id: string;
  version: string;
  status: 'draft' | 'review' | 'approved' | 'deprecated';
  ownerRole: string;
  triggers: string[];
  category: string;
  relativePath: string;
  title: string;
}

interface KnowledgeDocumentDetail extends KnowledgeDocumentSummary {
  content: string;
}

interface LocalDocSpec {
  id: string;
  group: 'local' | 'runtime';
  subCategory: string;
  title: string;
  description: string;
  localPath: string;
  githubUrl?: string;
  extraLocalFiles?: Array<{ label: string; path: string }>;
  status: IntelligenceDocStatus;
  icon: React.ComponentType<{ className?: string }>;
}

const LOCAL_AND_RUNTIME_DOCS: LocalDocSpec[] = [
  {
    id: 'local-readme',
    group: 'local',
    subCategory: 'Каталог',
    title: 'Индекс Intelligence Architecture (README)',
    description: 'Канонический индекс архитектурных спецификаций General Agent, Playbook, Execution, Delegation и Skill Registry.',
    localPath: 'docs/intelligence-architecture/README.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}README.md`,
    status: 'Canonical',
    icon: FolderGit2,
  },
  {
    id: 'local-ontology',
    group: 'local',
    subCategory: 'Фундамент',
    title: 'Ontology — онтология General Agent',
    description: 'Терминологическая база General Agent: Identity, Playbook, Role, Specialization, Competency, Capability, Tool, Approval Ticket и инварианты.',
    localPath: 'docs/intelligence-architecture/ontology.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}ontology.md`,
    status: 'Approved',
    icon: GitBranch,
  },
  {
    id: 'local-playbook-schema',
    group: 'local',
    subCategory: 'Фундамент',
    title: 'Playbook Schema',
    description: 'Спецификация Playbook v1: Ajv-валидатор, transitions, bounded fan_out, DecisionPoint/WaitPolicy pause/resume, schema_ref и Runtime Resolver.',
    localPath: 'docs/intelligence-architecture/playbook-schema.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}playbook-schema.md`,
    extraLocalFiles: [
      { label: 'playbook.v1.schema.json', path: 'docs/intelligence-architecture/schemas/playbook.v1.schema.json' },
    ],
    status: 'Approved',
    icon: FileCode2,
  },
  {
    id: 'local-execution-model',
    group: 'local',
    subCategory: 'Исполнение',
    title: 'Execution Model',
    description: 'Модель исполнения: Intent Resolution, Preflight, immutable Execution Snapshot, Runtime Resolver, Playbook Engine и Control Layer.',
    localPath: 'docs/intelligence-architecture/execution-model.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}execution-model.md`,
    status: 'Approved',
    icon: Workflow,
  },
  {
    id: 'local-capability-contract',
    group: 'local',
    subCategory: 'Исполнение',
    title: 'Capability Contract',
    description: 'Контракты Tool: input/output schema, объявленные и наблюдаемые эффекты, Guardrails, Confirmation Ticket и компенсация undo.',
    localPath: 'docs/intelligence-architecture/capability-contract.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}capability-contract.md`,
    extraLocalFiles: [
      { label: 'capability-contract.v1.schema.json', path: 'docs/intelligence-architecture/schemas/capability-contract.v1.schema.json' },
    ],
    status: 'Approved',
    icon: ShieldCheck,
  },
  {
    id: 'local-decision-trace',
    group: 'local',
    subCategory: 'Исполнение',
    title: 'Decision Trace',
    description: 'Аудит решений: append-only журнал с монотонным seq, редакцией секретов и preflight_refusal (snapshot_id: null).',
    localPath: 'docs/intelligence-architecture/decision-trace.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}decision-trace.md`,
    extraLocalFiles: [
      { label: 'decision-trace.v1.schema.json', path: 'docs/intelligence-architecture/schemas/decision-trace.v1.schema.json' },
    ],
    status: 'Approved',
    icon: ClipboardCheck,
  },
  {
    id: 'local-delegation-model',
    group: 'local',
    subCategory: 'Делегирование',
    title: 'Delegation Model',
    description: 'Модель делегирования v2: ациклический DAG-граф, сужение полномочий через пересечение, изоляция контекста и приёмка Manager.',
    localPath: 'docs/intelligence-architecture/delegation-model.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}delegation-model.md`,
    extraLocalFiles: [
      { label: 'delegation-handoff.v2.schema.json', path: 'docs/intelligence-architecture/schemas/delegation-handoff.v2.schema.json' },
      { label: 'delegation-result.v2.schema.json', path: 'docs/intelligence-architecture/schemas/delegation-result.v2.schema.json' },
    ],
    status: 'Approved',
    icon: Network,
  },
  {
    id: 'local-skill-registry',
    group: 'local',
    subCategory: 'Контекст и навыки',
    title: 'Skill Registry',
    description: 'Реестр навыков: provenance, статический security-аудит SKILL.md, обязательный карантин импорта и отзыв без поломки Snapshot.',
    localPath: 'docs/intelligence-architecture/skill-registry.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}skill-registry.md`,
    extraLocalFiles: [
      { label: 'skill-registry.v1.schema.json', path: 'docs/intelligence-architecture/schemas/skill-registry.v1.schema.json' },
    ],
    status: 'Approved',
    icon: BookOpen,
  },
  {
    id: 'local-task-context-package',
    group: 'local',
    subCategory: 'Контекст и навыки',
    title: 'Task Context Package',
    description: 'Сборка контекста: 9-слойный пакет с учётом токенов, разрешением конфликтов по 8 приоритетам и изоляцией для worker.',
    localPath: 'docs/intelligence-architecture/task-context-package.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}task-context-package.md`,
    extraLocalFiles: [
      { label: 'task-context-package.v1.schema.json', path: 'docs/intelligence-architecture/schemas/task-context-package.v1.schema.json' },
    ],
    status: 'Approved',
    icon: Layers3,
  },
  {
    id: 'local-code-audit',
    group: 'local',
    subCategory: 'Сценарии и реализация',
    title: 'Code Audit',
    description: 'Вертикальный сценарий playbook.code_audit: статический анализ, read-only тестирование и независимое ревью через Control Layer.',
    localPath: 'docs/intelligence-architecture/code-audit.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}code-audit.md`,
    status: 'Approved',
    icon: BookOpen,
  },
  {
    id: 'local-roadmap',
    group: 'local',
    subCategory: 'Сценарии и реализация',
    title: 'Implementation Roadmap',
    description: 'Аудит этапов 0–7: контракты, Code Audit v1, Model Router, OpenAI-шлюз, изоляция песочницы ОС и релизные проверки.',
    localPath: 'docs/intelligence-architecture/implementation-roadmap.md',
    githubUrl: `${GITHUB_DOC_BASE_URL}implementation-roadmap.md`,
    status: 'Draft',
    icon: Workflow,
  },
  {
    id: 'local-knowledge-readme',
    group: 'local',
    subCategory: 'Каталоги (локально)',
    title: 'docs/knowledge/ — каталог регламентов',
    description: 'Регламенты ролей, процедуры и исполняемые документы Knowledge Catalog.',
    localPath: 'docs/knowledge/README.md',
    githubUrl: 'https://github.com/alexpikman/OneCoreAI/tree/main/docs/knowledge',
    status: 'Canonical',
    icon: FolderGit2,
  },
  {
    id: 'local-project-readme',
    group: 'local',
    subCategory: 'Каталоги (локально)',
    title: 'docs/project/ — проектные спецификации',
    description: 'Проектные спецификации, карты интеграций и статусы реализации репозитория.',
    localPath: 'docs/project/README.md',
    githubUrl: 'https://github.com/alexpikman/OneCoreAI/tree/main/docs/project',
    extraLocalFiles: [
      { label: 'CURRENT_WORK.md', path: 'docs/project/CURRENT_WORK.md' },
      { label: 'IMPLEMENTATION_STATUS.md', path: 'docs/architecture/IMPLEMENTATION_STATUS.md' },
    ],
    status: 'Canonical',
    icon: FolderGit2,
  },
  // Runtime-контракты
  {
    id: 'runtime-multi-agent',
    group: 'runtime',
    subCategory: 'Runtime-контракт',
    title: 'Multi-agent Runtime',
    description: 'Утверждённая архитектура текущего оркестратора, Manager/Dispatcher и workers.',
    localPath: 'docs/knowledge/architecture/multi-agent-runtime.md',
    githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/architecture/multi-agent-runtime.md',
    status: 'Approved',
    icon: Network,
  },
  {
    id: 'runtime-handoff-md',
    group: 'runtime',
    subCategory: 'Runtime-контракт',
    title: 'Agent Handoff v1',
    description: 'Действующий контракт передачи поручения субагенту.',
    localPath: 'docs/knowledge/protocols/task-handoff.md',
    githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/protocols/task-handoff.md',
    status: 'Approved',
    icon: FileCode2,
  },
  {
    id: 'runtime-worker-result-md',
    group: 'runtime',
    subCategory: 'Runtime-контракт',
    title: 'Worker Result v1',
    description: 'Действующий протокол возврата результата и evidence от worker.',
    localPath: 'docs/knowledge/protocols/worker-result.md',
    githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/protocols/worker-result.md',
    status: 'Approved',
    icon: ClipboardCheck,
  },
  {
    id: 'runtime-handoff-schema',
    group: 'runtime',
    subCategory: 'JSON Schema v1',
    title: 'agent-handoff.v1.schema.json',
    description: 'Рабочая JSON Schema входящего handoff (v1).',
    localPath: 'docs/knowledge/schemas/agent-handoff.v1.schema.json',
    githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/schemas/agent-handoff.v1.schema.json',
    status: 'Canonical',
    icon: ShieldCheck,
  },
  {
    id: 'runtime-worker-result-schema',
    group: 'runtime',
    subCategory: 'JSON Schema v1',
    title: 'worker-result.v1.schema.json',
    description: 'Рабочая JSON Schema результата worker (v1).',
    localPath: 'docs/knowledge/schemas/worker-result.v1.schema.json',
    githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/schemas/worker-result.v1.schema.json',
    status: 'Canonical',
    icon: ShieldCheck,
  },
  {
    id: 'runtime-playbook-schema',
    group: 'runtime',
    subCategory: 'JSON Schema v1',
    title: 'playbook.v1.schema.json',
    description: 'Каноническая JSON Schema для сценариев Playbook Engine (v1).',
    localPath: 'docs/intelligence-architecture/schemas/playbook.v1.schema.json',
    githubUrl: `${GITHUB_DOC_BASE_URL}schemas/playbook.v1.schema.json`,
    status: 'Canonical',
    icon: FileCode2,
  },
];

type UnifiedDocEntry =
  | { kind: 'doc'; id: string; group: 'local' | 'runtime'; doc: LocalDocSpec }
  | { kind: 'regulation'; id: string; group: 'regulations'; doc: KnowledgeDocumentSummary }
  | { kind: 'ref-table'; id: string; group: 'references'; table: ReferenceTableItem }
  | { kind: 'ref-term'; id: string; group: 'references'; term: TermEntry }
  | { kind: 'ref-constant'; id: string; group: 'references'; constant: ConstantEntry }
  | { kind: 'ref-external'; id: string; group: 'references'; reference: ExternalReference }
  | { kind: 'file'; id: string; group: 'files'; file: OccWorkspaceFileEntry };

const GROUP_LABELS: Record<DocGroupId, string> = {
  local: 'Локальная (оффлайн)',
  runtime: 'Runtime-контракт',
  regulations: 'Regulations',
  references: 'References',
  files: 'Документы и Код',
};

const GROUP_BADGE_CLASS: Record<DocGroupId, string> = {
  local: 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300',
  runtime: 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-900/50 dark:bg-indigo-950/40 dark:text-indigo-300',
  regulations: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300',
  references: 'border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/50 dark:bg-violet-950/40 dark:text-violet-300',
  files: 'border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
};

const REG_STATUS_BADGE: Record<KnowledgeDocumentSummary['status'], string> = {
  approved: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300',
  review: 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300',
  draft: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300',
  deprecated: 'border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
};

export const IntelligenceLibraryPage = () => {
  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<'all' | DocGroupId>('all');
  const [subFilter, setSubFilter] = useState<string>('all');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [knowledgeDocuments, setKnowledgeDocuments] = useState<KnowledgeDocumentSummary[]>([]);
  const [references, setReferences] = useState<ExternalReference[]>([]);
  const [occState, setOccState] = useState<OccWorkspaceState | null>(null);

  // Local viewer modal
  const [viewerPath, setViewerPath] = useState<string | null>(null);

  // Regulation detail modal
  const [regModalOpen, setRegModalOpen] = useState(false);
  const [regLoading, setRegLoading] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);
  const [selectedRegDoc, setSelectedRegDoc] = useState<KnowledgeDocumentDetail | null>(null);

  // Reference (table/term/constant) modal
  const [refViewItem, setRefViewItem] = useState<
    | { kind: 'table'; item: ReferenceTableItem }
    | { kind: 'term'; item: TermEntry }
    | { kind: 'constant'; item: ConstantEntry }
    | null
  >(null);

  // External reference CRUD modal
  const [externalModalOpen, setExternalModalOpen] = useState(false);
  const [draft, setDraft] = useState<ReferenceDraft>(EMPTY_DRAFT);
  const [tagsText, setTagsText] = useState('');
  const [editingRefId, setEditingRefId] = useState<string | null>(null);
  const [savingExternal, setSavingExternal] = useState(false);

  // File editor modal (Документы и Код)
  const [fileModalPath, setFileModalPath] = useState<string | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [originalFileContent, setOriginalFileContent] = useState('');
  const [editorFileContent, setEditorFileContent] = useState('');
  const [fileImpact, setFileImpact] = useState<OccFileImpactAnalysis | null>(null);
  const [saveConfirmOpen, setSaveConfirmOpen] = useState(false);
  const [saveFileBusy, setSaveFileBusy] = useState(false);
  const [saveFileFeedback, setSaveFileFeedback] = useState<string | null>(null);

  const loadAllSources = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [knowledgeRes, refsRes, occRes] = await Promise.all([
        apiFetch('/api/knowledge'),
        apiFetch('/api/external-references'),
        apiFetch('/api/occ/state'),
      ]);

      if (knowledgeRes.ok) {
        const kData = (await knowledgeRes.json()) as {
          ok?: boolean;
          documents?: KnowledgeDocumentSummary[];
        };
        if (kData.ok && Array.isArray(kData.documents)) {
          setKnowledgeDocuments(kData.documents);
        }
      }

      if (refsRes.ok) {
        const rData = (await refsRes.json()) as {
          ok?: boolean;
          references?: ExternalReference[];
        };
        if (rData.ok && Array.isArray(rData.references)) {
          setReferences(rData.references);
        }
      }

      if (occRes.ok) {
        const oData = (await occRes.json()) as {
          ok?: boolean;
          state?: OccWorkspaceState;
        };
        if (oData.ok && oData.state) {
          setOccState(oData.state);
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить каталог документации.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllSources();
  }, [loadAllSources]);

  const openFileEditorModal = useCallback(async (targetPath: string) => {
    setFileModalPath(targetPath);
    setFileLoading(true);
    setFileError(null);
    setSaveFileFeedback(null);
    setFileImpact(null);
    try {
      const res = await apiFetch(`/api/occ/file?path=${encodeURIComponent(targetPath)}`);
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        file?: {
          path: string;
          content: string;
          impact: OccFileImpactAnalysis;
        };
      };
      if (!res.ok || !data.ok || !data.file) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setOriginalFileContent(data.file.content);
      setEditorFileContent(data.file.content);
      setFileImpact(data.file.impact);
    } catch (cause) {
      setFileError(cause instanceof Error ? cause.message : 'Не удалось прочитать файл с диска.');
    } finally {
      setFileLoading(false);
    }
  }, []);

  useEffect(() => {
    try {
      const pendingPath = window.sessionStorage.getItem('onecore:pending-doc-path');
      if (pendingPath) {
        window.sessionStorage.removeItem('onecore:pending-doc-path');
        setGroupFilter('files');
        void openFileEditorModal(pendingPath);
      }
    } catch {
      // ignore storage errors
    }
  }, [openFileEditorModal]);

  const openKnowledgeDocument = async (id: string) => {
    setRegModalOpen(true);
    setRegLoading(true);
    setRegError(null);
    setSelectedRegDoc(null);
    try {
      const response = await apiFetch(`/api/knowledge/documents/${encodeURIComponent(id)}`);
      const data = (await response.json()) as {
        ok?: boolean;
        document?: KnowledgeDocumentDetail;
        error?: string;
      };
      if (!response.ok || !data.ok || !data.document) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      setSelectedRegDoc(data.document);
    } catch (cause) {
      setRegError(cause instanceof Error ? cause.message : 'Не удалось открыть документ.');
    } finally {
      setRegLoading(false);
    }
  };

  const openCreateExternalModal = () => {
    setDraft(EMPTY_DRAFT);
    setTagsText('');
    setEditingRefId(null);
    setExternalModalOpen(true);
  };

  const openEditExternalModal = (reference: ExternalReference) => {
    const { id: _id, createdAt: _c, updatedAt: _u, ...values } = reference;
    setDraft(values);
    setTagsText(values.tags.join(', '));
    setEditingRefId(reference.id);
    setExternalModalOpen(true);
  };

  const submitExternalReference = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSavingExternal(true);
    setError(null);
    try {
      const payload = {
        ...draft,
        tags: tagsText
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
      };
      const response = await apiFetch(
        editingRefId ? `/api/external-references/${encodeURIComponent(editingRefId)}` : '/api/external-references',
        {
          method: editingRefId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        throw new Error(data.error || 'Не удалось сохранить справочник.');
      }
      setExternalModalOpen(false);
      setEditingRefId(null);
      await loadAllSources();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить справочник.');
    } finally {
      setSavingExternal(false);
    }
  };

  const removeExternalReference = async (id: string, title: string) => {
    const confirmed = await requestDeleteWarning({
      variant: 'simple',
      title: 'Удалить запись из справочника?',
      description: 'Внешний исследовательский материал будет удалён из локального каталога.',
      itemName: title,
    });
    if (!confirmed) return;
    try {
      const response = await apiFetch(`/api/external-references/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        throw new Error(data.error || 'Не удалось удалить материал.');
      }
      await loadAllSources();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось удалить материал.');
    }
  };

  const handleConfirmSaveFile = async () => {
    if (!fileModalPath) return;
    setSaveFileBusy(true);
    setFileError(null);
    try {
      grantScopedSideEffectClickApproval('occ.file.write', fileModalPath);
      const res = await apiFetch('/api/occ/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: fileModalPath,
          content: editorFileContent,
          summary: `Правка ${fileModalPath} через раздел Вся документация`,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        state?: OccWorkspaceState;
        impact?: OccFileImpactAnalysis;
      };
      if (!res.ok || !data.ok || !data.state) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setOriginalFileContent(editorFileContent);
      if (data.impact) setFileImpact(data.impact);
      setOccState(data.state);
      setSaveConfirmOpen(false);
      setSaveFileFeedback(`Файл "${fileModalPath}" сохранён на диск с резервной копией в истории OCC.`);
    } catch (cause) {
      setFileError(cause instanceof Error ? cause.message : 'Не удалось сохранить файл.');
    } finally {
      setSaveFileBusy(false);
    }
  };

  const viewerCatalog = useMemo<IntelligenceViewerCatalogItem[]>(() => {
    const seen = new Set<string>();
    const list: IntelligenceViewerCatalogItem[] = [];
    const pushItem = (item: IntelligenceViewerCatalogItem) => {
      if (seen.has(item.path)) return;
      seen.add(item.path);
      list.push(item);
    };
    for (const doc of LOCAL_AND_RUNTIME_DOCS) {
      pushItem({
        title: doc.title,
        group: doc.subCategory,
        path: doc.localPath,
        status: doc.status,
        githubUrl: doc.githubUrl,
      });
      if (doc.extraLocalFiles) {
        for (const extra of doc.extraLocalFiles) {
          pushItem({
            title: extra.label,
            group: doc.subCategory,
            path: extra.path,
            status: doc.status,
          });
        }
      }
    }
    return list;
  }, []);

  const allEntries = useMemo<UnifiedDocEntry[]>(() => {
    const docItems: UnifiedDocEntry[] = LOCAL_AND_RUNTIME_DOCS.map((doc) => ({
      kind: 'doc',
      id: doc.id,
      group: doc.group,
      doc,
    }));

    const regItems: UnifiedDocEntry[] = knowledgeDocuments.map((doc) => ({
      kind: 'regulation',
      id: `reg:${doc.id}`,
      group: 'regulations',
      doc,
    }));

    const tableItems: UnifiedDocEntry[] = REFERENCE_TABLES.map((table) => ({
      kind: 'ref-table',
      id: `ref-table:${table.id}`,
      group: 'references',
      table,
    }));
    const termItems: UnifiedDocEntry[] = DIRECTORY_TERMS.map((term) => ({
      kind: 'ref-term',
      id: `ref-term:${term.term}`,
      group: 'references',
      term,
    }));
    const constantItems: UnifiedDocEntry[] = PROJECT_CONSTANTS.map((constant) => ({
      kind: 'ref-constant',
      id: `ref-const:${constant.key}`,
      group: 'references',
      constant,
    }));
    const externalItems: UnifiedDocEntry[] = references.map((reference) => ({
      kind: 'ref-external',
      id: `ref-ext:${reference.id}`,
      group: 'references',
      reference,
    }));

    const fileItems: UnifiedDocEntry[] = (occState?.files ?? []).map((file) => ({
      kind: 'file',
      id: `file:${file.path}`,
      group: 'files',
      file,
    }));

    return [
      ...docItems,
      ...regItems,
      ...tableItems,
      ...termItems,
      ...constantItems,
      ...externalItems,
      ...fileItems,
    ];
  }, [knowledgeDocuments, references, occState?.files]);

  const counts = useMemo(() => {
    const res: Record<DocGroupId, number> = {
      local: 0,
      runtime: 0,
      regulations: 0,
      references: 0,
      files: 0,
    };
    for (const item of allEntries) {
      res[item.group] += 1;
    }
    return res;
  }, [allEntries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('ru-RU');
    return allEntries.filter((entry) => {
      if (groupFilter !== 'all' && entry.group !== groupFilter) return false;

      if (subFilter === 'approved') {
        if (entry.kind === 'doc' && entry.doc.status !== 'Approved') return false;
        if (entry.kind === 'regulation' && entry.doc.status !== 'approved') return false;
        if (entry.kind === 'file' && entry.file.frontmatter?.status !== 'approved') return false;
        if (entry.kind.startsWith('ref-')) return false;
      } else if (subFilter === 'canonical') {
        if (entry.kind === 'doc' && entry.doc.status !== 'Canonical') return false;
        if (entry.kind === 'file' && entry.file.category !== 'schema') return false;
        if (entry.kind === 'regulation') return false;
        if (entry.kind === 'ref-external') return false;
      } else if (subFilter === 'draft') {
        const isDraftDoc = entry.kind === 'doc' && entry.doc.status === 'Draft';
        const isDraftReg = entry.kind === 'regulation' && entry.doc.status !== 'approved';
        const isDraftFile = entry.kind === 'file' && entry.file.frontmatter?.status === 'draft';
        const isUnreviewedRef = entry.kind === 'ref-external' && entry.reference.status === 'unreviewed';
        if (!isDraftDoc && !isDraftReg && !isDraftFile && !isUnreviewedRef) return false;
      } else if (subFilter === 'files-docs') {
        if (entry.kind !== 'file' || (entry.file.category !== 'doc' && entry.file.category !== 'schema')) return false;
      } else if (subFilter === 'files-code') {
        if (entry.kind !== 'file' || entry.file.category === 'doc') return false;
      } else if (subFilter === 'files-anomalies') {
        if (entry.kind !== 'file' || (entry.file.brokenRefs.length === 0 && !entry.file.isOrphan)) return false;
      } else if (subFilter === 'ref-external') {
        if (entry.kind !== 'ref-external') return false;
      }

      if (!q) return true;

      if (entry.kind === 'doc') {
        return [entry.doc.title, entry.doc.description, entry.doc.localPath, entry.doc.subCategory, entry.doc.status]
          .join(' ')
          .toLocaleLowerCase('ru-RU')
          .includes(q);
      }
      if (entry.kind === 'regulation') {
        return [entry.doc.title, entry.doc.id, entry.doc.category, entry.doc.ownerRole, entry.doc.relativePath]
          .join(' ')
          .toLocaleLowerCase('ru-RU')
          .includes(q);
      }
      if (entry.kind === 'ref-table') {
        return [entry.table.title, entry.table.subtitle, ...entry.table.rows.map((r) => `${r.code} ${r.title} ${r.notes}`)]
          .join(' ')
          .toLocaleLowerCase('ru-RU')
          .includes(q);
      }
      if (entry.kind === 'ref-term') {
        return [entry.term.term, entry.term.category, entry.term.definition, entry.term.source]
          .join(' ')
          .toLocaleLowerCase('ru-RU')
          .includes(q);
      }
      if (entry.kind === 'ref-constant') {
        return [entry.constant.key, entry.constant.value, entry.constant.description]
          .join(' ')
          .toLocaleLowerCase('ru-RU')
          .includes(q);
      }
      if (entry.kind === 'ref-external') {
        return [entry.reference.title, entry.reference.sourceUrl, entry.reference.summary, entry.reference.tags.join(' ')]
          .join(' ')
          .toLocaleLowerCase('ru-RU')
          .includes(q);
      }
      return [
        entry.file.path,
        entry.file.name,
        entry.file.category,
        entry.file.frontmatter?.id || '',
        entry.file.frontmatter?.ownerRole || '',
      ]
        .join(' ')
        .toLocaleLowerCase('ru-RU')
        .includes(q);
    });
  }, [allEntries, groupFilter, searchQuery, subFilter]);

  const isFileDirty = Boolean(fileModalPath) && editorFileContent !== originalFileContent;

  return (
    <AIResourcePageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'refresh-all-docs',
            label: 'Обновить',
            icon: <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />,
            onClick: () => void loadAllSources(),
            disabled: loading,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <BookOpen className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Вся документация</h1>
        </div>
      </PageHeader>

      <PageContent scrollable contentClassName="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              Локальная (оффлайн): <strong className="font-medium text-zinc-700 dark:text-zinc-200">{counts.local}</strong>
            </span>
            <span>
              Runtime-контракты: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{counts.runtime}</strong>
            </span>
            <span>
              Regulations: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{counts.regulations}</strong>
            </span>
            <span>
              References: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{counts.references}</strong>
            </span>
            <span>
              Документы и Код: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{counts.files}</strong>
            </span>
          </div>
          <span>Показано: {filteredEntries.length}</span>
        </div>

        <UniversalListToolbar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Поиск по документации, контрактам, регламентам, справочникам и файлам…"
          searchAriaLabel="Поиск по всей документации"
          filters={[
            {
              id: 'all-docs-group',
              ariaLabel: 'Группировка документации по источнику',
              value: groupFilter,
              onChange: (value) => setGroupFilter(value as 'all' | DocGroupId),
              options: [
                { value: 'all', label: 'Все разделы' },
                { value: 'local', label: 'Локальная документация (оффлайн)' },
                { value: 'runtime', label: 'Runtime-контракты' },
                { value: 'regulations', label: 'Regulations' },
                { value: 'references', label: 'References' },
                { value: 'files', label: 'Документы и Код' },
              ],
            },
            {
              id: 'all-docs-subfilter',
              ariaLabel: 'Фильтр по статусу и подтипу',
              value: subFilter,
              onChange: setSubFilter,
              options: [
                { value: 'all', label: 'Все статусы/типы' },
                { value: 'approved', label: 'Утверждено (Approved)' },
                { value: 'canonical', label: 'Канонические и JSON-схемы' },
                { value: 'draft', label: 'Draft / Review / Не изучено' },
                { value: 'ref-external', label: 'References: Внешние источники' },
                { value: 'files-docs', label: 'Документы и Код: Документы и схемы' },
                { value: 'files-code', label: 'Документы и Код: Код и конфиги' },
                { value: 'files-anomalies', label: 'Документы и Код: Битые/без ссылок' },
              ],
            },
          ]}
          addAction={{
            label: 'ДОБАВИТЬ',
            onClick: openCreateExternalModal,
            ariaLabel: 'Добавить внешний справочный материал',
          }}
        />

        <UniversalListStateView
          loading={loading}
          loadingText="Загрузка единого реестра документации…"
          error={error}
          onRetry={() => void loadAllSources()}
          totalCount={allEntries.length}
          filteredCount={filteredEntries.length}
          hasSearch={Boolean(searchQuery.trim())}
          hasActiveFilters={groupFilter !== 'all' || subFilter !== 'all'}
          onResetSearch={() => setSearchQuery('')}
          onResetFilters={() => {
            setGroupFilter('all');
            setSubFilter('all');
          }}
          emptyIcon={<BookOpen className="h-8 w-8 text-zinc-400" />}
          emptyTitle="Документов не найдено"
          emptyDescription="Измените поисковый запрос или сбросьте фильтры в шапке списка."
        >
          {filteredEntries.map((entry) => {
            if (entry.kind === 'doc') {
              const Icon = entry.doc.icon;
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<Icon className="h-4 w-4" aria-hidden="true" />}
                  title={entry.doc.title}
                  badges={
                    <>
                      <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', GROUP_BADGE_CLASS[entry.group])}>
                        {GROUP_LABELS[entry.group]}
                      </span>
                      <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        {entry.doc.status}
                      </span>
                      <span className="text-[10px] text-zinc-400">{entry.doc.subCategory}</span>
                    </>
                  }
                  subtitle={entry.doc.description}
                  meta={
                    <>
                      <span className="font-mono">{entry.doc.localPath}</span>
                      {entry.doc.extraLocalFiles?.map((extra) => (
                        <button
                          key={extra.path}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setViewerPath(extra.path);
                          }}
                          className="font-mono text-blue-600 hover:underline dark:text-blue-400"
                        >
                          {extra.label}
                        </button>
                      ))}
                    </>
                  }
                  onOpen={() => setViewerPath(entry.doc.localPath)}
                  openAriaLabel={`Открыть документ ${entry.doc.title}`}
                  actions={
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setViewerPath(entry.doc.localPath)}
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                      >
                        <FileText className="h-3 w-3" />
                        Открыть
                      </button>
                      {entry.doc.githubUrl && (
                        <a
                          href={entry.doc.githubUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-zinc-500 hover:text-blue-600 whitespace-nowrap"
                        >
                          GitHub <ArrowUpRight className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  }
                />
              );
            }

            if (entry.kind === 'regulation') {
              const reg = entry.doc;
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<FileText className="h-4 w-4" aria-hidden="true" />}
                  title={reg.title}
                  badges={
                    <>
                      <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', GROUP_BADGE_CLASS.regulations)}>
                        {GROUP_LABELS.regulations}
                      </span>
                      <span className={cn('rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium', REG_STATUS_BADGE[reg.status])}>
                        {reg.status}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400">v{reg.version}</span>
                      <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        {reg.category}
                      </span>
                    </>
                  }
                  subtitle={`Роль: ${reg.ownerRole} · ${reg.id}`}
                  meta={
                    <>
                      <span className="font-mono truncate">{reg.relativePath}</span>
                      {reg.triggers.length > 0 && (
                        <span className="font-mono">Триггеров: {reg.triggers.length}</span>
                      )}
                    </>
                  }
                  onOpen={() => void openKnowledgeDocument(reg.id)}
                  openAriaLabel={`Открыть регламент ${reg.title}`}
                  actions={
                    <button
                      type="button"
                      onClick={() => void openKnowledgeDocument(reg.id)}
                      className="inline-flex h-7 items-center rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                    >
                      Просмотр
                    </button>
                  }
                />
              );
            }

            if (entry.kind === 'ref-table') {
              const t = entry.table;
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<Table2 className="h-4 w-4" aria-hidden="true" />}
                  title={t.title}
                  badges={
                    <>
                      <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', GROUP_BADGE_CLASS.references)}>
                        {GROUP_LABELS.references}
                      </span>
                      <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        Таблица · {t.rows.length} поз.
                      </span>
                    </>
                  }
                  subtitle={t.subtitle}
                  meta={<span className="font-mono">{t.columns.join(' · ')}</span>}
                  onOpen={() => setRefViewItem({ kind: 'table', item: t })}
                  openAriaLabel={`Открыть таблицу ${t.title}`}
                  actions={
                    <button
                      type="button"
                      onClick={() => setRefViewItem({ kind: 'table', item: t })}
                      className="h-7 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                    >
                      Таблица
                    </button>
                  }
                />
              );
            }

            if (entry.kind === 'ref-term') {
              const term = entry.term;
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<ClipboardList className="h-4 w-4" aria-hidden="true" />}
                  title={term.term}
                  badges={
                    <>
                      <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', GROUP_BADGE_CLASS.references)}>
                        {GROUP_LABELS.references}
                      </span>
                      <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        Термин · {term.category}
                      </span>
                    </>
                  }
                  subtitle={term.definition}
                  meta={<span className="font-mono">{term.source}</span>}
                  onOpen={() => setRefViewItem({ kind: 'term', item: term })}
                  openAriaLabel={`Открыть термин ${term.term}`}
                />
              );
            }

            if (entry.kind === 'ref-constant') {
              const c = entry.constant;
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<Hash className="h-4 w-4" aria-hidden="true" />}
                  title={c.key}
                  badges={
                    <>
                      <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', GROUP_BADGE_CLASS.references)}>
                        {GROUP_LABELS.references}
                      </span>
                      <span className="font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                        {c.value}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400">{c.unit}</span>
                    </>
                  }
                  subtitle={c.description}
                  onOpen={() => setRefViewItem({ kind: 'constant', item: c })}
                  openAriaLabel={`Открыть константу ${c.key}`}
                />
              );
            }

            if (entry.kind === 'ref-external') {
              const refItem = entry.reference;
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<ExternalLink className="h-4 w-4" aria-hidden="true" />}
                  title={refItem.title}
                  badges={
                    <>
                      <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', GROUP_BADGE_CLASS.references)}>
                        {GROUP_LABELS.references}
                      </span>
                      <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        {SOURCE_LABELS[refItem.sourceType]}
                      </span>
                      <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300">
                        {STATUS_LABELS[refItem.status]}
                      </span>
                    </>
                  }
                  subtitle={refItem.summary || refItem.sourceTitle || refItem.sourceUrl}
                  meta={
                    <>
                      <span className="tabular-nums">{refItem.collectedAt.slice(0, 10)}</span>
                      <span className="truncate font-mono">{refItem.sourceUrl}</span>
                    </>
                  }
                  onOpen={() => openEditExternalModal(refItem)}
                  openAriaLabel={`Редактировать источник ${refItem.title}`}
                  actions={
                    <div className="flex items-center gap-1.5">
                      <a
                        href={refItem.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 whitespace-nowrap"
                      >
                        Источник
                      </a>
                      <button
                        type="button"
                        onClick={() => openEditExternalModal(refItem)}
                        className="h-7 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                      >
                        Изменить
                      </button>
                    </div>
                  }
                  onDelete={() => void removeExternalReference(refItem.id, refItem.title)}
                  deleteAriaLabel={`Удалить материал ${refItem.title}`}
                  deleteTitle="Удалить материал"
                />
              );
            }

            const file = entry.file;
            return (
              <UniversalListCard
                key={entry.id}
                icon={<FileCode2 className="h-4 w-4" aria-hidden="true" />}
                title={file.path}
                badges={
                  <>
                    <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', GROUP_BADGE_CLASS.files)}>
                      {GROUP_LABELS.files}
                    </span>
                    <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                      {file.category}
                    </span>
                    {file.frontmatter?.status && (
                      <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
                        {file.frontmatter.status}
                      </span>
                    )}
                    {file.brokenRefs.length > 0 && (
                      <span className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                        битых ссылок: {file.brokenRefs.length}
                      </span>
                    )}
                    {file.isOrphan && (
                      <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
                        без связей
                      </span>
                    )}
                  </>
                }
                subtitle={file.name}
                meta={
                  <>
                    <span className="font-mono">{file.lineCount} строк</span>
                    <span className="font-mono">{(file.sizeBytes / 1024).toFixed(1)} КБ</span>
                    {file.frontmatter?.ownerRole && <span className="font-mono">owner: {file.frontmatter.ownerRole}</span>}
                  </>
                }
                onOpen={() => void openFileEditorModal(file.path)}
                openAriaLabel={`Открыть и редактировать файл ${file.path}`}
                actions={
                  <button
                    type="button"
                    onClick={() => void openFileEditorModal(file.path)}
                    className="h-7 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                  >
                    Открыть / Править
                  </button>
                }
              />
            );
          })}
        </UniversalListStateView>
      </PageContent>

      {/* Локальный просмотр документов (docs/*) */}
      <IntelligenceDocumentViewerModal
        open={viewerPath !== null}
        onClose={() => setViewerPath(null)}
        activePath={viewerPath}
        onSelectPath={setViewerPath}
        catalog={viewerCatalog}
      />

      {/* Просмотр регламента (Regulations) */}
      <UniversalModal
        open={regModalOpen}
        onClose={() => {
          setRegModalOpen(false);
          setSelectedRegDoc(null);
          setRegError(null);
        }}
        title={selectedRegDoc ? selectedRegDoc.title : 'Просмотр регламента'}
        subtitle={
          selectedRegDoc
            ? `${selectedRegDoc.id} (v${selectedRegDoc.version}) · ${selectedRegDoc.status} · ${selectedRegDoc.relativePath}`
            : undefined
        }
        maxWidthClass="max-w-3xl"
      >
        {regLoading ? (
          <div className="flex flex-col items-center justify-center py-12 text-xs text-zinc-500">
            <Loader2 className="h-5 w-5 animate-spin text-blue-500" aria-hidden="true" />
            <span className="mt-2">Загрузка документа…</span>
          </div>
        ) : regError ? (
          <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
            {regError}
          </div>
        ) : selectedRegDoc ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
              <span>Категория: <strong className="text-zinc-800 dark:text-zinc-200">{selectedRegDoc.category}</strong></span>
              <span>·</span>
              <span>Роль: <strong className="text-zinc-800 dark:text-zinc-200">{selectedRegDoc.ownerRole}</strong></span>
            </div>
            <pre className="max-h-[58vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-zinc-200 bg-zinc-50 p-4 font-mono text-[11px] leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
              {selectedRegDoc.content}
            </pre>
          </div>
        ) : null}
      </UniversalModal>

      {/* Просмотр справочных таблиц, терминов и констант */}
      <UniversalModal
        open={Boolean(refViewItem)}
        onClose={() => setRefViewItem(null)}
        title={
          refViewItem?.kind === 'table'
            ? refViewItem.item.title
            : refViewItem?.kind === 'term'
              ? refViewItem.item.term
              : refViewItem?.kind === 'constant'
                ? refViewItem.item.key
                : ''
        }
        subtitle={
          refViewItem?.kind === 'table'
            ? refViewItem.item.subtitle
            : refViewItem?.kind === 'term'
              ? `${refViewItem.item.category} · ${refViewItem.item.source}`
              : refViewItem?.kind === 'constant'
                ? `Единица измерения: ${refViewItem.item.unit}`
                : undefined
        }
        maxWidthClass={refViewItem?.kind === 'table' ? 'max-w-4xl' : 'max-w-lg'}
      >
        {refViewItem?.kind === 'table' && (
          <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
            <table className="w-full min-w-[600px] text-left text-xs">
              <thead className="bg-zinc-50 text-[11px] uppercase tracking-wide text-zinc-500 dark:bg-zinc-900/70 dark:text-zinc-400">
                <tr>
                  {refViewItem.item.columns.map((col) => (
                    <th key={col} className="px-3 py-2 font-semibold">{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                {refViewItem.item.rows.map((row) => (
                  <tr key={row.code}>
                    <td className="px-3 py-2.5 font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap">{row.code}</td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-blue-700 dark:text-blue-400 whitespace-nowrap tabular-nums">{row.title}</td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-600 dark:text-zinc-300 whitespace-nowrap">{row.scope}</td>
                    <td className="px-3 py-2.5 text-zinc-600 dark:text-zinc-400">{row.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {refViewItem?.kind === 'term' && (
          <p className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
            {refViewItem.item.definition}
          </p>
        )}
        {refViewItem?.kind === 'constant' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 font-mono text-sm font-semibold text-emerald-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-emerald-400">
              {refViewItem.item.value}
            </div>
            <p className="text-zinc-600 dark:text-zinc-300">{refViewItem.item.description}</p>
          </div>
        )}
      </UniversalModal>

      {/* Создание / редактирование внешнего справочника */}
      <UniversalModal
        open={externalModalOpen}
        onClose={() => {
          setExternalModalOpen(false);
          setEditingRefId(null);
        }}
        title={editingRefId ? 'Редактирование внешнего материала' : 'Добавить внешний материал'}
        subtitle="Исследовательские источники («References») сохраняются локально."
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={submitExternalReference} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Название проекта / системы *
              <input
                required
                maxLength={200}
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 outline-none focus:border-blue-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Ссылка на источник *
              <input
                required
                type="url"
                maxLength={2048}
                value={draft.sourceUrl}
                onChange={(event) => setDraft({ ...draft, sourceUrl: event.target.value })}
                placeholder="https://…"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 outline-none focus:border-blue-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Источник
              <input
                maxLength={200}
                value={draft.sourceTitle}
                onChange={(event) => setDraft({ ...draft, sourceTitle: event.target.value })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 outline-none focus:border-blue-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Тип источника
              <select
                value={draft.sourceType}
                onChange={(event) => setDraft({ ...draft, sourceType: event.target.value as ReferenceSourceType })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              >
                {Object.entries(SOURCE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Дата сбора
              <input
                type="date"
                value={draft.collectedAt.slice(0, 10)}
                onChange={(event) => setDraft({ ...draft, collectedAt: event.target.value })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Статус изучения
              <select
                value={draft.status}
                onChange={(event) => setDraft({ ...draft, status: event.target.value as ReferenceStatus })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              >
                {Object.entries(STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            Краткое описание
            <textarea
              rows={3}
              maxLength={20000}
              value={draft.summary}
              onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </label>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Теги через запятую
              <input
                value={tagsText}
                onChange={(event) => setTagsText(event.target.value)}
                placeholder="agents, workflow, tools"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Заметки
              <input
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setExternalModalOpen(false)}
              className="h-9 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={savingExternal}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              {savingExternal ? 'Сохранение…' : editingRefId ? 'Сохранить изменения' : 'Добавить в справочник'}
            </button>
          </div>
        </form>
      </UniversalModal>

      {/* Модальный редактор / просмотрщик файлов «Документы и Код» */}
      <UniversalModal
        open={Boolean(fileModalPath)}
        onClose={() => {
          setFileModalPath(null);
          setFileError(null);
          setSaveFileFeedback(null);
        }}
        title={fileModalPath || 'Файл репозитория'}
        subtitle={
          fileImpact
            ? `Критичность: ${fileImpact.riskLevel} · затронуто ссылок: ${fileImpact.incomingRefCount}`
            : 'Прямое чтение и редактирование с созданием точки отката в OCC'
        }
        maxWidthClass="max-w-5xl"
        footer={
          fileModalPath && !fileLoading ? (
            <>
              {isFileDirty && (
                <button
                  type="button"
                  onClick={() => setEditorFileContent(originalFileContent)}
                  className="h-8 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  Сбросить изменения
                </button>
              )}
              <button
                type="button"
                disabled={!isFileDirty || saveFileBusy}
                onClick={() => setSaveConfirmOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
              >
                <Save className="h-3.5 w-3.5" />
                Сохранить с проверкой последствий
              </button>
            </>
          ) : undefined
        }
      >
        {fileLoading ? (
          <div className="flex flex-col items-center justify-center py-12 text-xs text-zinc-500">
            <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
            <span className="mt-2">Чтение файла с диска…</span>
          </div>
        ) : (
          <div className="space-y-3">
            {fileError && (
              <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                {fileError}
              </div>
            )}
            {saveFileFeedback && (
              <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                {saveFileFeedback}
              </div>
            )}
            <textarea
              value={editorFileContent}
              onChange={(e) => setEditorFileContent(e.target.value)}
              spellCheck={false}
              rows={20}
              className="w-full rounded-xl border border-zinc-200 bg-zinc-950 p-3 font-mono text-[11.5px] leading-5 text-zinc-100 outline-none focus:border-blue-500 dark:border-zinc-800"
            />
          </div>
        )}
      </UniversalModal>

      <OccImportanceModal
        open={saveConfirmOpen}
        title={`Сохранить файл «${fileModalPath ?? ''}»?`}
        description="Перед записью на диск система создаст резервную копию в истории изменений OCC, чтобы при необходимости можно было выполнить откат."
        riskLevel={fileImpact?.riskLevel ?? 'medium'}
        impact={fileImpact}
        confirmLabel="Сохранить с бэкапом"
        busy={saveFileBusy}
        onConfirm={() => void handleConfirmSaveFile()}
        onCancel={() => !saveFileBusy && setSaveConfirmOpen(false)}
      />
    </AIResourcePageLayout>
  );
};
