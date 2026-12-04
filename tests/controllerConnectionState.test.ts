import { describe, it, expect } from 'vitest';
import {
  resolveControllerConnectionBadge,
  evaluateTelemetryPollOutcome
} from '../src/utils/controllerConnectionState';

describe('Controller Connection Status & Reconnect State Machine', () => {
  it('returns "Подключено" without reconnect prompt when real telemetry is active and healthy', () => {
    const badge = resolveControllerConnectionBadge(
      {
        connectionMode: 'real',
        connectionStatus: 'connected',
        telemetryLinkState: 'telemetry_active',
        commandAccessState: 'verified',
        lastPingMs: 18
      },
      { hasRealTelemetry: true }
    );

    expect(badge.shortLabel).toBe('Подключено');
    expect(badge.label).toBe('Подключено');
    expect(badge.tone).toBe('connected');
    expect(badge.isConnectedToHardware).toBe(true);
    expect(badge.showReconnectButton).toBe(false);
  });

  it('returns "Отключено" and shows reconnect button when disconnected or failed', () => {
    const badge = resolveControllerConnectionBadge({
      connectionMode: 'real',
      connectionStatus: 'failed',
      telemetryLinkState: 'disconnected',
      commandAccessState: 'unverified'
    });

    expect(badge.shortLabel).toBe('Отключено');
    expect(badge.tone).toBe('disconnected');
    expect(badge.isConnectedToHardware).toBe(false);
    expect(badge.showReconnectButton).toBe(true);
  });

  it('returns "Отключено" with reconnect button when a live data error occurs', () => {
    const badge = resolveControllerConnectionBadge(
      {
        connectionMode: 'real',
        connectionStatus: 'connected',
        telemetryLinkState: 'telemetry_active',
        commandAccessState: 'verified'
      },
      { dataError: 'Повреждённый JSON телеметрии' }
    );

    expect(badge.shortLabel).toBe('Отключено');
    expect(badge.label).toContain('ошибка данных');
    expect(badge.showReconnectButton).toBe(true);
    expect(badge.detailText).toContain('Повреждённый JSON');
  });

  it('returns "Отключено" and enables reconnect when controller only serves HTML without API', () => {
    const badge = resolveControllerConnectionBadge({
      connectionMode: 'real',
      connectionStatus: 'connected',
      telemetryLinkState: 'http_only_no_api',
      commandAccessState: 'unverified'
    });

    expect(badge.shortLabel).toBe('Отключено');
    expect(badge.tone).toBe('warning');
    expect(badge.showReconnectButton).toBe(true);
  });

  it('returns "Подключение..." while actively probing', () => {
    const badge = resolveControllerConnectionBadge(
      {
        connectionMode: 'real',
        connectionStatus: 'connecting',
        telemetryLinkState: 'disconnected'
      },
      { isTestingConnection: true }
    );

    expect(badge.shortLabel).toBe('Подключение...');
    expect(badge.tone).toBe('connecting');
    expect(badge.showReconnectButton).toBe(false);
  });

  it('returns "Симулятор" in demo mode without claiming hardware connection', () => {
    const badge = resolveControllerConnectionBadge({
      connectionMode: 'simulator',
      connectionStatus: 'connected',
      telemetryLinkState: 'simulator'
    });

    expect(badge.shortLabel).toBe('Симулятор');
    expect(badge.isConnectedToHardware).toBe(false);
    expect(badge.showReconnectButton).toBe(false);
  });

  it('tolerates a single transient poll hiccup and marks disconnected after 2 consecutive data errors', () => {
    const first = evaluateTelemetryPollOutcome({
      consecutiveFailures: 0,
      telemetryOk: false,
      httpReachable: false
    });
    expect(first.nextConsecutiveFailures).toBe(1);
    expect(first.shouldMarkDisconnected).toBe(false);
    expect(first.dataError).toBeNull();

    const second = evaluateTelemetryPollOutcome({
      consecutiveFailures: first.nextConsecutiveFailures,
      telemetryOk: false,
      httpReachable: true
    });
    expect(second.nextConsecutiveFailures).toBe(2);
    expect(second.shouldMarkDisconnected).toBe(true);
    expect(second.nextLinkState).toBe('http_only_no_api');
    expect(second.dataError).toContain('Повторное подключение');

    const recovered = evaluateTelemetryPollOutcome({
      consecutiveFailures: second.nextConsecutiveFailures,
      telemetryOk: true,
      httpReachable: true
    });
    expect(recovered.nextConsecutiveFailures).toBe(0);
    expect(recovered.shouldMarkDisconnected).toBe(false);
    expect(recovered.dataError).toBeNull();
    expect(recovered.nextLinkState).toBe('telemetry_active');
  });
});
