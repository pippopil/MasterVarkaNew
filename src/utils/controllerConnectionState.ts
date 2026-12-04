import { UniholicDeviceInfo } from '../types/uniholic';

export type ConnectionBadgeTone = 'connected' | 'connecting' | 'disconnected' | 'warning' | 'simulator';

export interface ControllerConnectionBadge {
  label: string;
  shortLabel: 'Подключено' | 'Отключено' | 'Подключение...' | 'Симулятор';
  tone: ConnectionBadgeTone;
  isConnectedToHardware: boolean;
  showReconnectButton: boolean;
  detailText: string;
}

export interface TelemetryPollEvaluationInput {
  consecutiveFailures: number;
  telemetryOk: boolean;
  httpReachable: boolean;
  errorMessage?: string;
  failureThreshold?: number;
}

export interface TelemetryPollEvaluationResult {
  nextConsecutiveFailures: number;
  shouldMarkDisconnected: boolean;
  dataError: string | null;
  nextLinkState: 'telemetry_active' | 'http_only_no_api' | 'disconnected' | 'keep';
}

/**
 * Определяет честный статус соединения с автоматикой ('Подключено' / 'Отключено' / 'Подключение...' / 'Симулятор')
 * и необходимость показа кнопки «Повторное подключение».
 */
export function resolveControllerConnectionBadge(
  device: Pick<
    UniholicDeviceInfo,
    'connectionMode' | 'connectionStatus' | 'telemetryLinkState' | 'commandAccessState' | 'lastPingMs'
  >,
  options: {
    isTestingConnection?: boolean;
    dataError?: string | null;
    hasRealTelemetry?: boolean;
  } = {}
): ControllerConnectionBadge {
  const { isTestingConnection = false, dataError = null, hasRealTelemetry = false } = options;

  if (device.connectionMode === 'simulator') {
    return {
      label: 'Симулятор (демо)',
      shortLabel: 'Симулятор',
      tone: 'simulator',
      isConnectedToHardware: false,
      showReconnectButton: false,
      detailText: 'Демо-стенд без подключения к физическому блоку'
    };
  }

  if (isTestingConnection || device.connectionStatus === 'connecting') {
    return {
      label: 'Подключение...',
      shortLabel: 'Подключение...',
      tone: 'connecting',
      isConnectedToHardware: false,
      showReconnectButton: false,
      detailText: 'Опрос Wi-Fi автоматики и чтение датчиков...'
    };
  }

  if (dataError) {
    return {
      label: 'Отключено • ошибка данных',
      shortLabel: 'Отключено',
      tone: 'disconnected',
      isConnectedToHardware: false,
      showReconnectButton: true,
      detailText: dataError
    };
  }

  if (device.connectionStatus === 'connected' && device.telemetryLinkState === 'telemetry_active') {
    const pingText = device.lastPingMs ? `${device.lastPingMs} мс` : 'активно';
    const commandRejected = device.commandAccessState === 'rejected';
    return {
      label: commandRejected ? 'Подключено • ошибка команд' : 'Подключено',
      shortLabel: 'Подключено',
      tone: commandRejected ? 'warning' : 'connected',
      isConnectedToHardware: true,
      showReconnectButton: commandRejected,
      detailText: commandRejected
        ? `Телеметрия поступает (${pingText}), но последняя команда не подтверждена`
        : hasRealTelemetry
        ? `Данные с автоматики поступают (${pingText})`
        : `Связь с API автоматики активна (${pingText})`
    };
  }

  if (device.connectionStatus === 'connected' && device.telemetryLinkState === 'http_only_no_api') {
    return {
      label: 'Отключено • нет API данных',
      shortLabel: 'Отключено',
      tone: 'warning',
      isConnectedToHardware: false,
      showReconnectButton: true,
      detailText: 'IP-адрес отвечает по Wi-Fi, но данные датчиков не распознаны'
    };
  }

  return {
    label: 'Отключено',
    shortLabel: 'Отключено',
    tone: 'disconnected',
    isConnectedToHardware: false,
    showReconnectButton: true,
    detailText: 'Нет связи с блоком автоматики по Wi-Fi'
  };
}

/**
 * Оценивает результат очередного опроса телеметрии и переводит статус в «Отключено»
 * при серии ошибок данных или потере связи.
 */
export function evaluateTelemetryPollOutcome(
  input: TelemetryPollEvaluationInput
): TelemetryPollEvaluationResult {
  const threshold = input.failureThreshold ?? 2;

  if (input.telemetryOk) {
    return {
      nextConsecutiveFailures: 0,
      shouldMarkDisconnected: false,
      dataError: null,
      nextLinkState: 'telemetry_active'
    };
  }

  const nextFailures = input.consecutiveFailures + 1;
  if (nextFailures >= threshold) {
    return {
      nextConsecutiveFailures: nextFailures,
      shouldMarkDisconnected: true,
      dataError:
        input.errorMessage ||
        (input.httpReachable
          ? 'Контроллер перестал отдавать корректные данные телеметрии — нажмите «Повторное подключение».'
          : 'Связь с автоматикой прервана при чтении данных — нажмите «Повторное подключение».'),
      nextLinkState: input.httpReachable ? 'http_only_no_api' : 'disconnected'
    };
  }

  return {
    nextConsecutiveFailures: nextFailures,
    shouldMarkDisconnected: false,
    dataError: null,
    nextLinkState: 'keep'
  };
}
