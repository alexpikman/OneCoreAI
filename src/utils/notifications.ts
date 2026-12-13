export type NotificationKind = 'success' | 'error' | 'info';

export interface NotificationOptions {
  kind: NotificationKind;
  title: string;
  message?: string;
  duration?: number;
}

export const NOTIFICATION_EVENT = 'onecore:notification';

export const notify = (options: NotificationOptions): void => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<NotificationOptions>(NOTIFICATION_EVENT, { detail: options }));
};

export const notifySuccess = (title: string, message?: string): void =>
  notify({ kind: 'success', title, message });

export const notifyError = (title: string, message?: string): void =>
  notify({ kind: 'error', title, message, duration: 7000 });

export const notifyInfo = (title: string, message?: string): void =>
  notify({ kind: 'info', title, message });

export const playQuotaAlertSound = (severity: 'warning' | 'exhausted' = 'warning'): void => {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = severity === 'exhausted' ? [440, 330] : [587.33, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.13);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 600);
  } catch {
    // Web Audio API may be unavailable or blocked before user gesture
  }
};
