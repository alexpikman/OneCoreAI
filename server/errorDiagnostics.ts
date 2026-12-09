import crypto from 'node:crypto';
import type { DiagnosticCategory, DiagnosticError } from '../src/types/onecore';

export interface DiagnosticContext {
  category?: DiagnosticCategory;
  component?: string | null;
  agentId?: string | null;
  agentName?: string | null;
  subagentId?: string | null;
  model?: string | null;
  provider?: string | null;
  operationId?: string | null;
  parentOperationId?: string | null;
  correlationId?: string | null;
  executionStage?: string | null;
  durationMs?: number | null;
  rootCause?: string | null;
  configuredLimits?: Record<string, string | number | null>;
  actualValues?: Record<string, string | number | null>;
  expectedValues?: Record<string, string | number | null>;
  retryCount?: number | null;
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '$1[REDACTED]'],
  [/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)\s*[:=]\s*["']?[^\s"',;]+/gi, '$1=[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_API_KEY]'],
  [/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[REDACTED]@'],
  [/([?&](?:token|key|api_key|access_token)=)[^&#\s]+/gi, '$1[REDACTED]'],
];

export function redactDiagnosticText(value: string): string {
  return SECRET_PATTERNS.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value).slice(0, 12000);
}

function asError(value: unknown): Error | null {
  if (value instanceof Error) return value;
  if (typeof value === 'string') return new Error(value);
  if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).message === 'string') {
    const record = value as Record<string, unknown>;
    const error = new Error(record.message as string);
    if (typeof record.name === 'string') error.name = record.name;
    if (typeof record.stack === 'string') error.stack = record.stack;
    return error;
  }
  return null;
}

function errorCode(error: Error | null): string | null {
  const code = error ? (error as Error & { code?: unknown }).code : null;
  return typeof code === 'string' || typeof code === 'number' ? String(code).slice(0, 120) : null;
}

function errorChainText(error: unknown): string {
  const queue: unknown[] = [error];
  const parts: string[] = [];
  let depth = 0;
  while (queue.length && depth < 8) {
    const current = asError(queue.shift());
    if (!current) continue;
    parts.push(current.name, current.message, errorCode(current) ?? '');
    const cause = (current as Error & { cause?: unknown }).cause;
    if (cause !== undefined) queue.push(cause);
    if (current instanceof AggregateError) queue.push(...current.errors.slice(0, 8));
    depth += 1;
  }
  return parts.join(' ');
}

export function classifyDiagnosticError(error: unknown, context: Pick<DiagnosticContext, 'category' | 'component'> = {}): DiagnosticCategory {
  if (context.category) return context.category;
  const text = (errorChainText(error) + ' ' + (context.component ?? '')).toLowerCase();
  if (/timeout|timed out|etimedout|deadline exceeded|превышено.*время|время ожидания/.test(text)) return 'TIMEOUT';
  if (/429|rate.?limit|too many requests|quota exceeded|слишком много запросов/.test(text)) return 'RATE_LIMIT';
  if (/exceed_context_size_error|context[_ ]length|context window|maximum context|контекст.*превыш|окно контекста/.test(text)) return 'CONTEXT_OVERFLOW';
  if (/max[_ ]tokens|token limit|maximum output tokens|превыш.*токен/.test(text)) return 'TOKEN_LIMIT';
  if (/econnrefused|econnreset|enotfound|eai_again|fetch failed|network|socket hang up|сеть|соединени/.test(text)) return 'NETWORK_ERROR';
  if (/401|403|unauthorized|forbidden|permission denied|access denied|доступ запрещ|нет прав/.test(text)) return 'PERMISSION_ERROR';
  if (/enoent|eacces|eisdir|file not found|файл не найден|ошибка файла/.test(text)) return 'FILE_ERROR';
  if (/memory|out of memory|heap out of memory|памят/.test(text)) return 'MEMORY_ERROR';
  if (/configuration|invalid config|missing config|неверн.*настрой|конфигурац/.test(text)) return 'CONFIGURATION_ERROR';
  if (/лимит циклов|лимит итераций|лимит инструментальных вызовов|превысила лимит.*инструмент|maxtoolrounds|maxtoolcalls|tool.?loop|iteration limit/.test(text)) return 'AGENT_ERROR';
  if (/subagent|субагент/.test(text)) return 'SUBAGENT_ERROR';
  if (/dispatcher|диспетчер|planning stage/.test(text)) return 'DISPATCHER_ERROR';
  if (/failed to parse tool call arguments as json|json\.exception\.parse_error|некорректный json в аргументах инструмента|unterminated string in json|unexpected end of json/i.test(text)) return 'MODEL_ERROR';
  if (/tool|инструмент|command failed/.test(text)) return 'TOOL_EXECUTION_ERROR';
  if (/provider|upstream|провайдер/.test(text)) return 'PROVIDER_ERROR';
  if (/model|модель|inference/.test(text)) return 'MODEL_ERROR';
  if (/http\s*\d{3}|api|request failed|ошибка запроса/.test(text)) return 'API_ERROR';
  if (/agent|агент/.test(text)) return 'AGENT_ERROR';
  return 'UNKNOWN_ERROR';
}

function explanation(category: DiagnosticCategory): { message: string; suggestions: string[] } {
  const values: Record<DiagnosticCategory, { message: string; suggestions: string[] }> = {
    TIMEOUT: { message: 'Операция не завершилась в установленное время.', suggestions: ['Проверьте фактический timeout компонента и время ответа провайдера.', 'Если лимит задан настройкой приложения, увеличивайте его только при необходимости.'] },
    MODEL_ERROR: { message: 'Модель не смогла обработать запрос или вернуть корректный ответ.', suggestions: ['Проверьте доступность выбранной модели и совместимость её API.', 'Проверьте параметры запроса и ограничения модели.'] },
    PROVIDER_ERROR: { message: 'Провайдер не смог обработать запрос.', suggestions: ['Проверьте доступность сервера провайдера и настройки подключения.', 'Проверьте статус сервиса и корректность выбранного endpoint.'] },
    API_ERROR: { message: 'API вернул ошибку при обработке запроса.', suggestions: ['Проверьте HTTP-статус и тело безопасной диагностики ответа.', 'Убедитесь, что endpoint и формат запроса соответствуют API.'] },
    NETWORK_ERROR: { message: 'Не удалось установить или сохранить соединение с удалённым сервисом.', suggestions: ['Проверьте сеть, DNS, адрес сервера и доступность порта.', 'Повторите запрос после восстановления соединения.'] },
    TOKEN_LIMIT: { message: 'Запрос или ответ превышает доступный токенный лимит.', suggestions: ['Уменьшите объём истории или входных данных.', 'Проверьте лимит генерации и ограничения выбранной модели.'] },
    CONTEXT_OVERFLOW: { message: 'Размер входного контекста превышает доступное окно модели.', suggestions: ['Сократите историю и прикреплённый контекст либо выберите модель с большим контекстным окном.', 'Сверьте фактическое число токенов с размером контекстного окна.'] },
    RATE_LIMIT: { message: 'Провайдер ограничил частоту или квоту запросов.', suggestions: ['Проверьте квоту и ограничения тарифного плана.', 'Уменьшите частоту запросов и учитывайте Retry-After, если он предоставлен.'] },
    MEMORY_ERROR: { message: 'Компонент не смог выделить или использовать необходимую память.', suggestions: ['Проверьте потребление памяти и размер обрабатываемых данных.', 'Закройте лишние процессы или уменьшите объём операции.'] },
    AGENT_ERROR: { message: 'Агент не смог завершить текущий этап выполнения.', suggestions: ['Откройте подробности диагностики и проверьте неудачный этап.', 'Проверьте доступность необходимых инструментов и контекста.'] },
    SUBAGENT_ERROR: { message: 'Делегированная задача завершилась с ошибкой.', suggestions: ['Проверьте диагностическую запись субагента и его модель.', 'Уточните входную задачу и доступные субагенту инструменты.'] },
    DISPATCHER_ERROR: { message: 'Диспетчер не смог выполнить этап планирования или маршрутизации.', suggestions: ['Проверьте доступность модели планирования и её ответ.', 'Проверьте корректность плана и входных ограничений.'] },
    PERMISSION_ERROR: { message: 'Операция запрещена текущими разрешениями или учётными данными.', suggestions: ['Проверьте разрешения инструмента и выбранный режим доступа.', 'Для внешнего API проверьте права ключа, не раскрывая сам ключ.'] },
    CONFIGURATION_ERROR: { message: 'Настройки компонента отсутствуют или имеют неподдерживаемое значение.', suggestions: ['Проверьте настройки соответствующего компонента.', 'Сверьте обязательные параметры с документацией используемого провайдера.'] },
    FILE_ERROR: { message: 'Не удалось прочитать, создать или изменить файл.', suggestions: ['Проверьте существование файла, путь и права доступа.', 'Убедитесь, что путь находится в разрешённой рабочей области.'] },
    TOOL_EXECUTION_ERROR: { message: 'Инструмент завершился с ошибкой.', suggestions: ['Проверьте входные параметры, разрешения и результат выполнения инструмента.', 'Откройте технический журнал по ID ошибки для исходной причины.'] },
    UNKNOWN_ERROR: { message: 'Операция завершилась с ошибкой, но её первопричина пока не установлена.', suggestions: ['Передайте ID ошибки техническому специалисту и проверьте соответствующую запись журнала.', 'Не меняйте настройки наугад: сначала сопоставьте ошибку с этапом выполнения.'] },
  };
  return values[category];
}

function knownRootCause(category: DiagnosticCategory, text: string): string | null {
  if (category === 'TIMEOUT' && /agentoperationtimeoutms/i.test(text)) return 'Сработал общий timeout агентской операции, заданный конфигурацией приложения.';
  if (category === 'CONTEXT_OVERFLOW' && /exceed_context_size_error|context[_ ]length|context window/i.test(text)) return 'Провайдер или модель отклонили запрос из-за превышения доступного контекстного окна.';
  if (category === 'RATE_LIMIT' && /429|rate.?limit|too many requests/i.test(text)) return 'Сервис явно сообщил об ограничении частоты или квоты запросов.';
  if (category === 'NETWORK_ERROR' && /econnrefused/i.test(text)) return 'Удалённый адрес отклонил сетевое соединение.';
  if (category === 'NETWORK_ERROR' && /enotfound|eai_again/i.test(text)) return 'Не удалось разрешить DNS-имя удалённого сервиса.';
  if (category === 'PERMISSION_ERROR' && /401|unauthorized/i.test(text)) return 'Сервис отклонил аутентификацию.';
  if (category === 'PERMISSION_ERROR' && /403|forbidden/i.test(text)) return 'Сервис запретил операцию для текущих учётных данных или разрешений.';
  if (category === 'MODEL_ERROR' && /failed to parse tool call arguments as json|json\.exception\.parse_error/i.test(text)) {
    return 'Провайдер модели (LlamaServer) не смог разобрать аргументы вызова инструмента как JSON — обычно из-за обрыва генерации по лимиту длины или неэкранированных кавычек/переносов строк (например, в большом HTML-документе).';
  }
  if (category === 'MODEL_ERROR' && /некорректный json в аргументах инструмента|unterminated string in json|unexpected end of json/i.test(text)) {
    return 'Модель сгенерировала обрезанный или синтаксически некорректный JSON аргументов вызова инструмента (обычно при попытке записать большой файл одним вызовом и достижении лимита длины вывода).';
  }
  if (category === 'AGENT_ERROR' && /лимит циклов|лимит итераций|лимит инструментальных вызовов|превысила лимит.*инструмент|maxtoolrounds|maxtoolcalls/i.test(text)) {
    return 'Агент исчерпал лимит циклов/вызовов инструментов (maxToolRounds / maxToolCalls) до того, как модель сформировала итоговый ответ.';
  }
  return null;
}

function safeValues(values?: Record<string, string | number | null>): Record<string, string | number | null> {
  if (!values) return {};
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === 'string' ? redactDiagnosticText(value).slice(0, 500) : value]));
}

function nestedErrors(error: Error | null, depth = 0): DiagnosticError['nestedExceptions'] {
  if (!error || depth >= 4) return [];
  const cause = (error as Error & { cause?: unknown }).cause;
  const children: unknown[] = error instanceof AggregateError ? [...error.errors] : cause === undefined ? [] : [cause];
  return children.slice(0, 8).map((child) => {
    const nested = asError(child);
    if (!nested) return { name: 'UnknownError', message: redactDiagnosticText(String(child)), stackTrace: null, nestedExceptions: [] };
    return {
      name: redactDiagnosticText(nested.name || 'Error'),
      message: redactDiagnosticText(nested.message),
      stackTrace: nested.stack ? redactDiagnosticText(nested.stack).slice(0, 8000) : null,
      nestedExceptions: nestedErrors(nested, depth + 1),
    };
  });
}

export function createDiagnosticError(error: unknown, context: DiagnosticContext = {}): DiagnosticError {
  const current = asError(error);
  const technicalMessage = redactDiagnosticText(current?.message ?? String(error ?? 'Unknown error'));
  const category = classifyDiagnosticError(error, context);
  const details = explanation(category);
  const code = errorCode(current);
  const chainText = errorChainText(error);
  const original = current ? {
    name: redactDiagnosticText(current.name || 'Error'),
    message: technicalMessage,
    stackTrace: current.stack ? redactDiagnosticText(current.stack).slice(0, 12000) : null,
  } : null;
  return {
    errorId: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    category,
    errorCode: code,
    severity: 'error',
    userMessage: details.message,
    technicalMessage,
    rootCause: context.rootCause ?? knownRootCause(category, chainText),
    component: context.component ?? null,
    agentId: context.agentId ?? null,
    agentName: context.agentName ?? null,
    subagentId: context.subagentId ?? null,
    model: context.model ?? null,
    provider: context.provider ?? null,
    operationId: context.operationId ?? null,
    parentOperationId: context.parentOperationId ?? null,
    executionStage: context.executionStage ?? null,
    durationMs: context.durationMs ?? null,
    configuredLimits: safeValues(context.configuredLimits),
    actualValues: safeValues(context.actualValues),
    expectedValues: safeValues(context.expectedValues),
    stackTrace: original?.stackTrace ?? null,
    originalException: original,
    nestedExceptions: nestedErrors(current),
    retryCount: context.retryCount ?? null,
    recoverySuggestions: details.suggestions,
    correlationId: context.correlationId ?? null,
  };
}
