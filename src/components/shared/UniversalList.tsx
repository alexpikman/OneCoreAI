import React, { useEffect } from 'react';
import { AlertCircle, Inbox, Loader2, Plus, RotateCcw, Search, X } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

export interface UniversalFilterOption {
  value: string;
  label: string;
}

export interface UniversalListFilterConfig {
  id: string;
  ariaLabel: string;
  value: string;
  onChange: (value: string) => void;
  options: UniversalFilterOption[];
}

export interface UniversalListAddAction {
  label: string;
  onClick: () => void;
  icon?: React.ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
}

interface UniversalListToolbarProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  searchAriaLabel?: string;
  filters?: UniversalListFilterConfig[];
  addAction?: UniversalListAddAction;
  className?: string;
}

/**
 * Единая шапка списка OneCoreAI:
 * - поиск слева, далее 0..2 фильтра, опциональная кнопка добавления справа;
 * - суммарный бюджет межэлементных отступов 5% (50/15/15/15, 65/15/15, 80/15 или 95/5).
 */
export const UniversalListToolbar: React.FC<UniversalListToolbarProps> = ({
  searchValue,
  onSearchChange,
  searchPlaceholder,
  searchAriaLabel,
  filters = [],
  addAction,
  className,
}) => {
  const uiStyle = useOneCoreStore((state) => state.uiStyle);
  const tokens = getPageUiTokens(uiStyle);
  const visibleFilters = filters.slice(0, 2);
  const trailingCount = visibleFilters.length + (addAction ? 1 : 0);

  const gridClass =
    trailingCount === 3
      ? 'sm:grid-cols-[50fr_15fr_15fr_15fr] sm:gap-x-[1.6667%]'
      : trailingCount === 2
        ? 'sm:grid-cols-[65fr_15fr_15fr] sm:gap-x-[2.5%]'
        : trailingCount === 1
          ? 'sm:grid-cols-[80fr_15fr] sm:gap-x-[5%]'
          : 'sm:grid-cols-[95fr_5fr] sm:gap-x-0';

  return (
    <div className={cn('mb-3 grid grid-cols-1 gap-2', gridClass, className)}>
      <label className="relative min-w-0">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
          aria-hidden="true"
        />
        <input
          type="search"
          value={searchValue}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={searchPlaceholder}
          aria-label={searchAriaLabel ?? searchPlaceholder}
          className={cn(
            'h-8 w-full min-w-0 border border-zinc-200 bg-white pl-8 text-xs text-zinc-800 outline-none transition placeholder:text-zinc-400 focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200',
            searchValue ? 'pr-7' : 'pr-2',
            tokens.inputRadius,
          )}
        />
        {searchValue && (
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="Очистить поиск"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </label>

      {visibleFilters.map((filter) => (
        <select
          key={filter.id}
          aria-label={filter.ariaLabel}
          value={filter.value}
          onChange={(event) => filter.onChange(event.target.value)}
          className={cn(
            'h-8 w-full min-w-0 border border-zinc-200 bg-white px-2 text-xs text-zinc-700 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300',
            tokens.inputRadius,
          )}
        >
          {filter.options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      ))}

      {addAction && (
        <button
          type="button"
          onClick={addAction.onClick}
          disabled={addAction.disabled}
          aria-label={addAction.ariaLabel ?? addAction.label}
          className={cn(
            'inline-flex h-8 w-full min-w-0 items-center justify-center gap-1.5 px-2.5 text-xs font-medium whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-50',
            tokens.inputRadius,
            tokens.accentButton,
          )}
        >
          {addAction.icon ?? <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
          <span className="truncate">{addAction.label}</span>
        </button>
      )}
    </div>
  );
};

interface UniversalListCardProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  badges?: React.ReactNode;
  subtitle?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  selected?: boolean;
  onOpen?: () => void;
  openAriaLabel?: string;
  onDelete?: () => void;
  deleteAriaLabel?: string;
  deleteTitle?: string;
  className?: string;
}

export const UniversalListCard: React.FC<UniversalListCardProps> = ({
  icon,
  title,
  badges,
  subtitle,
  meta,
  actions,
  selected = false,
  onOpen,
  openAriaLabel,
  onDelete,
  deleteAriaLabel = 'Удалить элемент',
  deleteTitle = 'Удалить',
  className,
}) => {
  const uiStyle = useOneCoreStore((state) => state.uiStyle);
  const tokens = getPageUiTokens(uiStyle);

  const mainContent = (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
          {title}
        </span>
        {badges}
      </div>
      {subtitle && (
        <div className="mt-1 break-words text-xs text-zinc-600 dark:text-zinc-300">{subtitle}</div>
      )}
      {meta && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-400">
          {meta}
        </div>
      )}
    </>
  );

  return (
    <article
      className={cn(
        'border bg-white transition-colors dark:bg-zinc-950',
        tokens.cardRadius,
        selected
          ? 'border-blue-300 bg-blue-50/60 dark:border-blue-900/70 dark:bg-blue-950/20'
          : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700',
        className,
      )}
    >
      <div className="flex items-start gap-3 p-3">
        {icon && (
          <span className={cn('mt-0.5 shrink-0', selected ? 'text-blue-500' : 'text-zinc-400')}>
            {icon}
          </span>
        )}
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            aria-label={openAriaLabel}
            className="min-w-0 flex-1 text-left"
          >
            {mainContent}
          </button>
        ) : (
          <div className="min-w-0 flex-1">{mainContent}</div>
        )}
        {(actions || onDelete) && (
          <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            {actions}
            {onDelete && (
              <button
                type="button"
                onClick={onDelete}
                title={deleteTitle}
                aria-label={deleteAriaLabel}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-rose-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 6h18" />
                  <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                  <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                  <line x1="10" x2="10" y1="11" y2="17" />
                  <line x1="14" x2="14" y1="11" y2="17" />
                </svg>
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
};

interface UniversalListStateViewProps {
  loading?: boolean;
  loadingText?: string;
  error?: string | null;
  onRetry?: () => void;
  totalCount: number;
  filteredCount: number;
  hasSearch?: boolean;
  hasActiveFilters?: boolean;
  emptyIcon?: React.ReactNode;
  emptyTitle: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
  noSearchTitle?: string;
  noSearchDescription?: string;
  noFilterTitle?: string;
  noFilterDescription?: string;
  onResetSearch?: () => void;
  onResetFilters?: () => void;
  children: React.ReactNode;
}

/**
 * 6 состояний универсального списка:
 * 1. Загрузка
 * 2. Ошибка получения данных
 * 3. Отсутствие исходных данных
 * 4. Отсутствие результатов поиска
 * 5. Отсутствие результатов после применения фильтров
 * 6. Наличие элементов
 */
export const UniversalListStateView: React.FC<UniversalListStateViewProps> = ({
  loading = false,
  loadingText = 'Загрузка данных…',
  error = null,
  onRetry,
  totalCount,
  filteredCount,
  hasSearch = false,
  hasActiveFilters = false,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  emptyAction,
  noSearchTitle = 'Ничего не найдено по поисковому запросу',
  noSearchDescription = 'Попробуйте изменить или сократить поисковый запрос.',
  noFilterTitle = 'Нет элементов для выбранных фильтров',
  noFilterDescription = 'Сбросьте один или несколько фильтров, чтобы увидеть записи.',
  onResetSearch,
  onResetFilters,
  children,
}) => {
  if (loading && totalCount === 0) {
    return (
      <div className="flex min-h-48 flex-col items-center justify-center rounded-xl border border-zinc-200 bg-white/70 px-4 py-10 text-center dark:border-zinc-800 dark:bg-zinc-950/40">
        <Loader2 className="h-6 w-6 animate-spin text-blue-500" aria-hidden="true" />
        <p className="mt-2.5 text-xs text-zinc-500 dark:text-zinc-400">{loadingText}</p>
      </div>
    );
  }

  if (error && totalCount === 0) {
    return (
      <div
        role="alert"
        className="flex min-h-48 flex-col items-center justify-center rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-8 text-center dark:border-rose-900/50 dark:bg-rose-950/20"
      >
        <AlertCircle className="h-7 w-7 text-rose-500" aria-hidden="true" />
        <h2 className="mt-2.5 text-sm font-semibold text-rose-900 dark:text-rose-200">Ошибка получения данных</h2>
        <p className="mt-1 max-w-md text-xs text-rose-700 dark:text-rose-300">{error}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:bg-zinc-900 dark:text-rose-300 dark:hover:bg-rose-950/40 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Повторить
          </button>
        )}
      </div>
    );
  }

  if (totalCount === 0) {
    return (
      <div className="flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 bg-white/50 px-4 py-10 text-center dark:border-zinc-800 dark:bg-zinc-950/30">
        {emptyIcon ?? <Inbox className="h-8 w-8 text-zinc-400" aria-hidden="true" />}
        <h2 className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">{emptyTitle}</h2>
        {emptyDescription && (
          <p className="mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">{emptyDescription}</p>
        )}
        {emptyAction && <div className="mt-3">{emptyAction}</div>}
      </div>
    );
  }

  if (filteredCount === 0) {
    const isSearchMissing = hasSearch;
    return (
      <div className="flex min-h-44 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 bg-white/50 px-4 py-8 text-center dark:border-zinc-800 dark:bg-zinc-950/30">
        <Search className="h-7 w-7 text-zinc-400" aria-hidden="true" />
        <h2 className="mt-2.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {isSearchMissing ? noSearchTitle : noFilterTitle}
        </h2>
        <p className="mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
          {isSearchMissing ? noSearchDescription : noFilterDescription}
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          {hasSearch && onResetSearch && (
            <button
              type="button"
              onClick={onResetSearch}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              Очистить поиск
            </button>
          )}
          {hasActiveFilters && onResetFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              Сбросить фильтры
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200"
        >
          <span>{error}</span>
          {onRetry && (
            <button type="button" onClick={onRetry} className="font-medium underline shrink-0">
              Обновить
            </button>
          )}
        </div>
      )}
      {children}
    </div>
  );
};

interface UniversalModalProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  maxWidthClass?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const UniversalModal: React.FC<UniversalModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'max-w-2xl',
  footer,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className={cn(
          'flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950',
          maxWidthClass,
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h2>
            {subtitle && (
              <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{subtitle}</div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};
