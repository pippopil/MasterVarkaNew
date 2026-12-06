import { describe, it, expect } from 'vitest';
import {
  parseBreweryAddress,
  buildBreweryWebConsoleUrl,
  extractHbproMac,
  isHbproHost
} from '../src/utils/breweryAddress';
import { parseHbproSocketFrames, extractHbproTelemetryFromObject } from '../src/services/hbproClient';

describe('breweryAddress & QR URL parsing', () => {
  it('parses full HBPro QR link and preserves /device/<MAC>/ path', () => {
    const res = parseBreweryAddress('http://01.hbpro.ru/device/F4CFA2F60274/');
    expect(res.valid).toBe(true);
    expect(res.isHbproCloud).toBe(true);
    expect(res.host).toBe('01.hbpro.ru');
    expect(res.port).toBe(80);
    expect(res.basePath).toBe('/device/F4CFA2F60274/');
    expect(res.fullUrl).toBe('http://01.hbpro.ru/device/F4CFA2F60274/');
    expect(res.hbproMac).toBe('F4CFA2F60274');
  });

  it('normalizes https://01.hbpro.ru/device/ or bare 01.hbpro.ru/device/ to http', () => {
    const res = parseBreweryAddress('https://01.hbpro.ru/device/');
    expect(res.valid).toBe(true);
    expect(res.isHbproCloud).toBe(true);
    expect(res.protocol).toBe('http');
    expect(res.fullUrl).toBe('http://01.hbpro.ru/device/');
    expect(res.hbproMac).toBeUndefined();
  });

  it('converts bare MAC address (with or without colons) to HBPro device URL', () => {
    const res1 = parseBreweryAddress('F4:CF:A2:F6:02:74');
    expect(res1.valid).toBe(true);
    expect(res1.isHbproCloud).toBe(true);
    expect(res1.hbproMac).toBe('F4CFA2F60274');
    expect(res1.fullUrl).toBe('http://01.hbpro.ru/device/F4CFA2F60274/');

    const res2 = parseBreweryAddress('5ccf7f01691d');
    expect(res2.hbproMac).toBe('5CCF7F01691D');
    expect(res2.fullUrl).toBe('http://01.hbpro.ru/device/5CCF7F01691D/');
  });

  it('parses local IP, custom port, and subpath without stripping', () => {
    const res = parseBreweryAddress('http://192.168.1.55:8080/panel');
    expect(res.valid).toBe(true);
    expect(res.isHbproCloud).toBe(false);
    expect(res.host).toBe('192.168.1.55');
    expect(res.port).toBe(8080);
    expect(res.fullUrl).toBe('http://192.168.1.55:8080/panel');
  });

  it('rejects dangerous URL schemes (javascript:, data:, file:)', () => {
    expect(parseBreweryAddress('javascript:alert(1)').valid).toBe(false);
    expect(parseBreweryAddress('data:text/html,<h1>x</h1>').valid).toBe(false);
    expect(parseBreweryAddress('file:///etc/passwd').valid).toBe(false);
  });

  it('buildBreweryWebConsoleUrl preserves HBPro QR path instead of truncating to host:80/', () => {
    expect(buildBreweryWebConsoleUrl('http://01.hbpro.ru/device/F4CFA2F60274/', 80)).toBe(
      'http://01.hbpro.ru/device/F4CFA2F60274/'
    );
    expect(buildBreweryWebConsoleUrl('192.168.4.1', 80)).toBe('http://192.168.4.1/');
    expect(extractHbproMac('01.hbpro.ru/device/F4CFA2F60274')).toBe('F4CFA2F60274');
    expect(isHbproHost('01.hbpro.ru')).toBe(true);
    expect(isHbproHost('evil-hbpro.ru')).toBe(false);
  });
});

describe('hbproClient Socket.IO frame parsing', () => {
  it('parses /dvc/online offline & online frames', () => {
    const offline = parseHbproSocketFrames('57:42["/dvc/online",[{"mac":"5CCF7F01691D","online":false}]]');
    expect(offline.online).toBe(false);
    expect(offline.mac).toBe('5CCF7F01691D');

    const online = parseHbproSocketFrames('56:42["/dvc/online",[{"mac":"F4CFA2F60274","online":true}]]');
    expect(online.online).toBe(true);
    expect(online.mac).toBe('F4CFA2F60274');
  });

  it('parses HBPro telemetry including exact 0°C without replacing with fallback', () => {
    const frame = '42["dvc",{"mac":"F4CFA2F60274","state":{"temp":0,"pump_on":false,"heat_on":false,"brew":{"stage":0,"pause":0}}}]';
    const parsed = parseHbproSocketFrames(frame);
    expect(parsed.telemetry).toBeDefined();
    expect(parsed.telemetry?.currentTempC).toBe(0);
    expect(parsed.telemetry?.pumpActive).toBe(false);
    expect(parsed.telemetry?.heaterActive).toBe(false);
    expect(parsed.telemetry?.status).toBe('idle');
  });

  it('extracts compact Uniholic st telemetry payload', () => {
    const t = extractHbproTelemetryFromObject({
      mac: 'F4CFA2F60274',
      st: { t: [65.4], p: 1, h: 75, s: 3 }
    });
    expect(t).not.toBeNull();
    expect(t?.currentTempC).toBe(65.4);
    expect(t?.pumpActive).toBe(true);
    expect(t?.heaterActive).toBe(true);
    expect(t?.heaterPwmPercent).toBe(75);
    expect(t?.status).toBe('mashing');
  });
});
