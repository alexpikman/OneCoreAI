import loaderThreadsUrl from "./svg/loader-threads.svg?url";

export const StartupScreen = () => (
  <main className="flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-[#F7FAFF] px-6 text-center text-slate-800 dark:bg-slate-950 dark:text-slate-100">
    <div className="flex flex-col items-center">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-100 text-blue-600 dark:bg-blue-950 dark:text-blue-300">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2" />
            <circle cx="12" cy="12" r="2.5" fill="currentColor" />
            <path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </span>
        <span className="text-sm font-bold tracking-[0.16em]">ONE CORE AI</span>
      </div>

      <div
        className="my-2 flex h-[120px] w-[320px] items-center justify-center"
        role="progressbar"
        aria-label="Загрузка ONE CORE AI"
        aria-valuetext="Загрузка продолжается"
      >
        <div
          aria-hidden="true"
          className="h-[320px] w-[320px] bg-gradient-to-r from-sky-400 via-blue-500 to-sky-400 dark:from-sky-400 dark:via-blue-400 dark:to-sky-400"
          style={{
            WebkitMaskImage: `url("${loaderThreadsUrl}")`,
            maskImage: `url("${loaderThreadsUrl}")`,
            WebkitMaskRepeat: "no-repeat",
            maskRepeat: "no-repeat",
            WebkitMaskPosition: "center",
            maskPosition: "center",
            WebkitMaskSize: "contain",
            maskSize: "contain",
          }}
        />
      </div>

      <h1 className="mt-3 text-lg font-semibold tracking-tight">Запускаем ONE CORE AI</h1>
      <p className="mt-1.5 max-w-xs text-sm leading-6 text-slate-500 dark:text-slate-400">
        Подготавливаем рабочее пространство
      </p>

      <span className="mt-5 text-[11px] font-medium tracking-wide text-slate-400 dark:text-slate-500">
        ИНИЦИАЛИЗАЦИЯ СИСТЕМЫ
      </span>
    </div>
  </main>
);
