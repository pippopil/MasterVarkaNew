import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  parseControllerTelemetry,
  extractDiscoveredPathsFromHtml,
  discoverAndReadBreweryTelemetry,
  sendBreweryCommand
} from '../src/services/breweryLiveClient';

describe('Brewery Live Client (Real Telemetry & Commands)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves 0.0°C sensor reading without replacing it with a fake default', () => {
    const parsed = parseControllerTelemetry(
      JSON.stringify({
        current_temp: 0,
        target_temp: 65,
        heater: false,
        pump: false,
        state: 'IDLE',
        pwm: 0
      })
    );

    expect(parsed).not.toBeNull();
    expect(parsed?.currentTempC).toBe(0);
    expect(parsed?.targetTempC).toBe(65);
    expect(parsed?.heaterActive).toBe(false);
    expect(parsed?.pumpActive).toBe(false);
    expect(parsed?.status).toBe('idle');
  });

  it('parses SSE data frames and normalizes 0..255 PWM values to 0..100%', () => {
    const ssePayload = 'event: status\ndata: {"temp":"64.8","sp":66,"pwm_heater_val":128,"pump":1,"state":"MASH"}\n';
    const parsed = parseControllerTelemetry(ssePayload);

    expect(parsed).not.toBeNull();
    expect(parsed?.currentTempC).toBe(64.8);
    expect(parsed?.targetTempC).toBe(66);
    expect(parsed?.heaterPwmPercent).toBe(50);
    expect(parsed?.heaterActive).toBe(true);
    expect(parsed?.pumpActive).toBe(true);
    expect(parsed?.status).toBe('mashing');
  });

  it('returns null for HTML pages instead of faking telemetry', () => {
    const html = '<!DOCTYPE html><html><body><h1>Uniholic 3.0</h1><script>fetch("/getData"); new WebSocket("ws://192.168.4.1/ws");</script></body></html>';
    expect(parseControllerTelemetry(html)).toBeNull();

    const paths = extractDiscoveredPathsFromHtml(html);
    expect(paths).toContain('/getData');
    expect(paths).toContain('ws://192.168.4.1/ws');
  });

  it('reports http_only (telemetryOk=false) when controller serves HTML without JSON API', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/')) {
        return new Response('<html><body>Uniholic Web UI</body></html>', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const result = await discoverAndReadBreweryTelemetry('192.168.4.1', 80);
    expect(result.httpReachable).toBe(true);
    expect(result.telemetryOk).toBe(false);
    expect(result.protocol).toBe('html_only');
  });

  it('honestly rejects commands when controller returns HTTP 404', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Not Found', { status: 404 }));

    const result = await sendBreweryCommand('192.168.4.1', 80, 'start');
    expect(result.accepted).toBe(false);
    expect(result.statusCode).toBe(404);
  });

  it('accepts commands only when controller responds HTTP 200', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"ok":true}', { status: 200 }));

    const result = await sendBreweryCommand('192.168.4.1', 80, 'heater', { active: true });
    expect(result.accepted).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(result.endpoint).toBe('/api/control');
  });
});
