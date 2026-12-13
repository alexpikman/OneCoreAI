import type {
  ProviderQuotaAlertSettings,
  ProviderQuotaSnapshot,
} from '../types/onecore';

export const DEFAULT_PROVIDER_QUOTA_ALERTS: ProviderQuotaAlertSettings = {
  enabled: true,
  thresholdPercent: 20,
  lowBalanceThresholdUsd: 1,
  channels: {
    toast: true,
    tray: true,
    banner: true,
    sound: false,
    journal: true,
  },
};

export function normalizeProviderQuotaAlerts(
  raw?: Partial<ProviderQuotaAlertSettings> | null,
): ProviderQuotaAlertSettings {
  const threshold = Number(raw?.thresholdPercent);
  const lowBalance = Number(raw?.lowBalanceThresholdUsd);
  const channels = raw?.channels;

  return {
    enabled: raw?.enabled !== false,
    thresholdPercent: Number.isFinite(threshold)
      ? Math.max(1, Math.min(95, Math.round(threshold)))
      : DEFAULT_PROVIDER_QUOTA_ALERTS.thresholdPercent,
    lowBalanceThresholdUsd: Number.isFinite(lowBalance)
      ? Math.max(0, Math.min(100000, Number(lowBalance.toFixed(2))))
      : DEFAULT_PROVIDER_QUOTA_ALERTS.lowBalanceThresholdUsd,
    channels: {
      toast: channels?.toast ?? DEFAULT_PROVIDER_QUOTA_ALERTS.channels.toast,
      tray: channels?.tray ?? DEFAULT_PROVIDER_QUOTA_ALERTS.channels.tray,
      banner: channels?.banner ?? DEFAULT_PROVIDER_QUOTA_ALERTS.channels.banner,
      sound: channels?.sound ?? DEFAULT_PROVIDER_QUOTA_ALERTS.channels.sound,
      journal: channels?.journal ?? DEFAULT_PROVIDER_QUOTA_ALERTS.channels.journal,
    },
  };
}

export function evaluateQuotaAlertState(
  providerName: string,
  quota: ProviderQuotaSnapshot,
  settings: ProviderQuotaAlertSettings,
): {
  status: ProviderQuotaSnapshot['status'];
  alertTriggered: boolean;
  alertSeverity: 'none' | 'warning' | 'exhausted';
  alertMessage: string | null;
} {
  if (!quota.supported || quota.source === 'unlimited-local' || quota.source === 'unsupported') {
    return {
      status: quota.status,
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    };
  }

  let severity: 'none' | 'warning' | 'exhausted' = 'none';
  let status = quota.status;

  if (quota.status === 'exhausted') {
    severity = 'exhausted';
  } else if (quota.remainingPercent !== null) {
    if (quota.remainingPercent <= 0) {
      severity = 'exhausted';
      status = 'exhausted';
    } else if (quota.remainingPercent <= settings.thresholdPercent) {
      severity = 'warning';
      status = 'warning';
    } else {
      status = 'ok';
    }
  } else if (
    (quota.unit === 'usd' || quota.unit === 'cny' || quota.unit === 'credits') &&
    quota.remainingValue !== null
  ) {
    if (quota.remainingValue <= 0) {
      severity = 'exhausted';
      status = 'exhausted';
    } else if (quota.remainingValue <= settings.lowBalanceThresholdUsd) {
      severity = 'warning';
      status = 'warning';
    } else {
      status = 'ok';
    }
  } else if (
    (quota.unit === 'requests' || quota.unit === 'tokens') &&
    quota.remainingValue !== null &&
    quota.remainingValue <= 0
  ) {
    severity = 'exhausted';
    status = 'exhausted';
  } else if (quota.status === 'warning') {
    severity = 'warning';
  }

  if (!settings.enabled || severity === 'none') {
    return {
      status,
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    };
  }

  const alertMessage =
    severity === 'exhausted'
      ? `Квота «${providerName}» исчерпана (${quota.label}). Возможен переход на резервный маршрут.`
      : quota.remainingPercent !== null
        ? `Квота «${providerName}» подходит к концу: осталось ${Math.round(quota.remainingPercent)}% (порог ${settings.thresholdPercent}%). ${quota.label}.`
        : `Баланс «${providerName}» снизился (${quota.label}, порог ${settings.lowBalanceThresholdUsd}).`;

  return {
    status,
    alertTriggered: true,
    alertSeverity: severity,
    alertMessage,
  };
}
