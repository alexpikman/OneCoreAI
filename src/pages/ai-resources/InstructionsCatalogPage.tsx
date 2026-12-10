import { useCallback, useEffect, useMemo, useState, type FC } from 'react';
import { BookOpen, FileCode2, FileText, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { InstructionsSectionId } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';

type CatalogTab = 'knowledge' | 'schemas' | 'references';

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

const STATUS_BADGE: Record<KnowledgeDocumentSummary['status'], string> = {
  approved: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300',
  review: 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300',
  draft: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300',
  deprecated: 'border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
};

export const InstructionsCatalogPage: FC<{ defaultTab?: CatalogTab }> = ({ defaultTab = 'knowledge' }) => {
  const {
    instructionsSection,
    setInstructionsSection,
    setActiveTab,
    setSettingsSection,
    setIntelligenceSection,
    setActiveNavSubItemId,
  } = useOneCoreStore();

  const [knowledgeDocuments, setKnowledgeDocuments] = useState<KnowledgeDocumentSummary[]>([]);
  const [selectedDoc, setSelectedDoc] = useState<KnowledgeDocumentDetail | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [docFilterStatus, setDocFilterStatus] = useState<'all' | 'approved' | 'draft'>('all');
  const [docCategoryFilter, setDocCategoryFilter] = useState<string>('all');
  const [docQuery, setDocQuery] = useState('');

  const [schemas, setSchemas] = useState<{
    agentHandoff: Record<string, unknown> | null;
    workerResult: Record<string, unknown> | null;
  }>({ agentHandoff: null, workerResult: null });
  const [enforcement, setEnforcement] = useState<{
    handoffSchemaLoaded: boolean;
    workerResultSchemaLoaded: boolean;
    approvedDocumentsCount: number;
    totalDocumentsCount: number;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (defaultTab === 'schemas') {
      setInstructionsSection('schemas');
    }
  }, [defaultTab, setInstructionsSection]);

  const activeTab: InstructionsSectionId =
    instructionsSection === 'schemas' ? 'schemas' : 'catalog';

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [knowledgeRes, schemasRes] = await Promise.all([
        apiFetch('/api/knowledge'),
        apiFetch('/api/knowledge/schemas'),
      ]);

      const knowledgeData = (await knowledgeRes.json()) as {
        ok?: boolean;
        documents?: KnowledgeDocumentSummary[];
        error?: string;
      };
      if (!knowledgeRes.ok || !knowledgeData.ok || !Array.isArray(knowledgeData.documents)) {
        throw new Error(knowledgeData.error || `HTTP ${knowledgeRes.status}`);
      }
      setKnowledgeDocuments(knowledgeData.documents);

      const schemaData = (await schemasRes.json()) as {
        ok?: boolean;
        schemas?: {
          agentHandoff: Record<string, unknown> | null;
          workerResult: Record<string, unknown> | null;
        };
        enforcement?: {
          handoffSchemaLoaded: boolean;
          workerResultSchemaLoaded: boolean;
          approvedDocumentsCount: number;
          totalDocumentsCount: number;
        };
      };
      if (schemasRes.ok && schemaData.ok && schemaData.schemas) {
        setSchemas(schemaData.schemas);
        if (schemaData.enforcement) setEnforcement(schemaData.enforcement);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить регламенты и схемы.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const openKnowledgeDocument = async (id: string) => {
    setModalOpen(true);
    setDocLoading(true);
    setDocError(null);
    setSelectedDoc(null);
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
      setSelectedDoc(data.document);
    } catch (cause) {
      setSelectedDoc(null);
      setDocError(cause instanceof Error ? cause.message : 'Не удалось открыть документ.');
    } finally {
      setDocLoading(false);
    }
  };

  const categoryOptions = useMemo(() => {
    const categories = Array.from(new Set(knowledgeDocuments.map((d) => d.category).filter(Boolean)));
    return [
      { value: 'all', label: 'Все категории' },
      ...categories.map((cat) => ({ value: cat, label: cat })),
    ];
  }, [knowledgeDocuments]);

  const visibleDocuments = useMemo(() => {
    const q = docQuery.trim().toLocaleLowerCase('ru-RU');
    return knowledgeDocuments.filter((doc) => {
      if (docFilterStatus === 'approved' && doc.status !== 'approved') return false;
      if (docFilterStatus === 'draft' && doc.status === 'approved') return false;
      if (docCategoryFilter !== 'all' && doc.category !== docCategoryFilter) return false;
      if (!q) return true;
      return [doc.title, doc.id, doc.category, doc.ownerRole, doc.relativePath]
        .join(' ')
        .toLocaleLowerCase('ru-RU')
        .includes(q);
    });
  }, [docCategoryFilter, docFilterStatus, docQuery, knowledgeDocuments]);

  return (
    <AIResourcePageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'refresh-instructions-catalog',
            label: 'Обновить',
            icon: <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />,
            onClick: () => void refresh(),
            disabled: loading,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <BookOpen className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Regulations</h1>
        </div>
      </PageHeader>
      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <SecondaryTabBar
            ariaLabel="Разделы Regulations"
            items={[
              { id: 'catalog', label: 'Каталог', icon: <FileText className="h-3.5 w-3.5" /> },
              { id: 'schemas', label: 'JSON-схемы', icon: <FileCode2 className="h-3.5 w-3.5" /> },
            ]}
            selectedId={activeTab}
            onSelect={(id) => setInstructionsSection(id as InstructionsSectionId)}
            footer={
              <div className="mt-2 pb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                <span>
                  Всего регламентов:{' '}
                  <strong className="font-medium text-zinc-700 dark:text-zinc-200">{knowledgeDocuments.length}</strong>
                </span>
                <span>
                  Показано:{' '}
                  <strong className="font-medium text-zinc-700 dark:text-zinc-200">{visibleDocuments.length}</strong>
                </span>
              </div>
            }
          />

          <div className="min-h-0 flex-1 overflow-y-auto py-5 space-y-4">
            {enforcement && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-emerald-800 dark:text-emerald-200">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  Утверждено и исполняется оркестратором: {enforcement.approvedDocumentsCount} из{' '}
                  {enforcement.totalDocumentsCount} документов
                </span>
                <span className="font-mono text-[11px] text-zinc-500">
                  agent-handoff.v1: {enforcement.handoffSchemaLoaded ? 'OK' : 'MISSING'} · worker-result.v1:{' '}
                  {enforcement.workerResultSchemaLoaded ? 'OK' : 'MISSING'}
                </span>
              </div>
            )}

            {activeTab === 'catalog' && (
              <div>
                <UniversalListToolbar
                  searchValue={docQuery}
                  onSearchChange={setDocQuery}
                  searchPlaceholder="Поиск по названию, роли, категории или пути…"
                  searchAriaLabel="Поиск регламентов"
                  filters={[
                    {
                      id: 'regulations-status',
                      ariaLabel: 'Фильтр по статусу регламента',
                      value: docFilterStatus,
                      onChange: (val) => setDocFilterStatus(val as typeof docFilterStatus),
                      options: [
                        { value: 'all', label: 'Все статусы' },
                        { value: 'approved', label: 'Approved' },
                        { value: 'draft', label: 'Draft / Review' },
                      ],
                    },
                    {
                      id: 'regulations-category',
                      ariaLabel: 'Фильтр по категории регламента',
                      value: docCategoryFilter,
                      onChange: setDocCategoryFilter,
                      options: categoryOptions,
                    },
                  ]}
                />

                <UniversalListStateView
                  loading={loading}
                  loadingText="Загрузка каталога регламентов…"
                  error={error}
                  onRetry={() => void refresh()}
                  totalCount={knowledgeDocuments.length}
                  filteredCount={visibleDocuments.length}
                  hasSearch={Boolean(docQuery.trim())}
                  hasActiveFilters={docFilterStatus !== 'all' || docCategoryFilter !== 'all'}
                  onResetSearch={() => setDocQuery('')}
                  onResetFilters={() => {
                    setDocFilterStatus('all');
                    setDocCategoryFilter('all');
                  }}
                  emptyIcon={<FileText className="h-8 w-8 text-zinc-400" />}
                  emptyTitle="Регламентов пока нет"
                  emptyDescription="Версионируемые документы регламентов отсутствуют в каталоге знаний."
                >
                  {visibleDocuments.map((doc) => (
                    <UniversalListCard
                      key={doc.id}
                      icon={<FileText className="h-4 w-4" aria-hidden="true" />}
                      title={doc.title}
                      badges={
                        <>
                          <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${STATUS_BADGE[doc.status]}`}>
                            {doc.status}
                          </span>
                          <span className="font-mono text-[10px] text-zinc-400">v{doc.version}</span>
                          <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                            {doc.category}
                          </span>
                        </>
                      }
                      subtitle={`Роль: ${doc.ownerRole} · ${doc.id}`}
                      meta={
                        <>
                          <span className="font-mono truncate">{doc.relativePath}</span>
                          {doc.triggers.length > 0 && (
                            <span className="font-mono">Триггеров: {doc.triggers.length}</span>
                          )}
                        </>
                      }
                      onOpen={() => void openKnowledgeDocument(doc.id)}
                      openAriaLabel={`Открыть регламент ${doc.title}`}
                      actions={
                        <button
                          type="button"
                          onClick={() => void openKnowledgeDocument(doc.id)}
                          className="inline-flex h-7 items-center rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-blue-950/40 dark:hover:text-blue-300 whitespace-nowrap"
                        >
                          Просмотр
                        </button>
                      }
                    />
                  ))}
                </UniversalListStateView>
              </div>
            )}

            {activeTab === 'schemas' && (
              <div className="space-y-4">
                <section className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-4 dark:border-emerald-800/70 dark:bg-emerald-950/25">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                        Approved: Runtime Schemas v1 & Playbook Engine
                      </div>
                      <p className="text-[11px] text-emerald-800/90 dark:text-emerald-200/80">
                        <code className="font-mono">loadKnowledgeSchemas()</code> загружает утверждённые v1-схемы из{' '}
                        <code className="font-mono">docs/knowledge/schemas/</code>. Каноническая схема{' '}
                        <code className="font-mono">docs/intelligence-architecture/schemas/playbook.v1.schema.json</code>{' '}
                        и исполняемый Playbook Engine (включая <code className="font-mono">playbook.code_audit</code>) доступны в Intelligence Library.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('instructions');
                        setSettingsSection('intelligence-library');
                        setIntelligenceSection('playbook');
                        setActiveNavSubItemId('sub-intel-playbook');
                      }}
                      className="inline-flex h-8 shrink-0 items-center rounded-lg border border-amber-400 bg-white/90 px-3 text-xs font-semibold text-amber-900 hover:bg-white dark:border-amber-700 dark:bg-zinc-900 dark:text-amber-200 whitespace-nowrap"
                    >
                      Открыть Playbook Engine
                    </button>
                  </div>
                </section>

                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                  <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        agent-handoff.v1.schema.json
                      </h2>
                      <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        {schemas.agentHandoff ? 'Загружена' : 'Отсутствует'}
                      </span>
                    </div>
                    <pre className="max-h-[540px] overflow-auto rounded-lg bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200">
                      {schemas.agentHandoff ? JSON.stringify(schemas.agentHandoff, null, 2) : 'Схема не найдена'}
                    </pre>
                  </section>
                  <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        worker-result.v1.schema.json
                      </h2>
                      <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        {schemas.workerResult ? 'Загружена' : 'Отсутствует'}
                      </span>
                    </div>
                    <pre className="max-h-[540px] overflow-auto rounded-lg bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200">
                      {schemas.workerResult ? JSON.stringify(schemas.workerResult, null, 2) : 'Схема не найдена'}
                    </pre>
                  </section>
                </div>
              </div>
            )}
          </div>
        </div>
      </PageContent>

      <UniversalModal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setSelectedDoc(null);
          setDocError(null);
        }}
        title={selectedDoc ? selectedDoc.title : 'Просмотр регламента'}
        subtitle={
          selectedDoc
            ? `${selectedDoc.id} (v${selectedDoc.version}) · ${selectedDoc.status} · ${selectedDoc.relativePath}`
            : undefined
        }
        maxWidthClass="max-w-3xl"
      >
        {docLoading ? (
          <div className="flex flex-col items-center justify-center py-12 text-xs text-zinc-500">
            <Loader2 className="h-5 w-5 animate-spin text-blue-500" aria-hidden="true" />
            <span className="mt-2">Загрузка документа…</span>
          </div>
        ) : docError ? (
          <div
            role="alert"
            className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
          >
            {docError}
          </div>
        ) : selectedDoc ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
              <span>Категория: <strong className="text-zinc-800 dark:text-zinc-200">{selectedDoc.category}</strong></span>
              <span>·</span>
              <span>Роль: <strong className="text-zinc-800 dark:text-zinc-200">{selectedDoc.ownerRole}</strong></span>
            </div>
            <pre className="max-h-[58vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-zinc-200 bg-zinc-50 p-4 font-mono text-[11px] leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
              {selectedDoc.content}
            </pre>
          </div>
        ) : null}
      </UniversalModal>
    </AIResourcePageLayout>
  );
};
