import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EASY_BREW_DP_MAP,
  buildEasyBrewPowerDp,
  buildEasyBrewProgramSteps,
  buildEasyBrewTempDp,
  parseEasyBrewDps,
  roundToEasyBrewWattStep
} from '../src/services/easyBrewService';
import {
  decodeTuyaV33Packet,
  encodeTuyaV33Packet,
  isPrivateLanIpv4
} from '../server/services/tuyaLocalClient';
import { INITIAL_RECIPES } from '../src/data/defaultData';

describe('Easy Brew & Tuya Local Protocol', () => {
  it('validates only private LAN IPv4 addresses (SSRF guard)', () => {
    expect(isPrivateLanIpv4('192.168.1.42')).toBe(true);
    expect(isPrivateLanIpv4('192.168.4.1')).toBe(true);
    expect(isPrivateLanIpv4('10.0.0.15')).toBe(true);
    expect(isPrivateLanIpv4('172.16.5.20')).toBe(true);

    expect(isPrivateLanIpv4('127.0.0.1')).toBe(false);
    expect(isPrivateLanIpv4('169.254.169.254')).toBe(false);
    expect(isPrivateLanIpv4('8.8.8.8')).toBe(false);
    expect(isPrivateLanIpv4('172.32.0.1')).toBe(false);
    expect(isPrivateLanIpv4('0.0.0.0')).toBe(false);
    expect(isPrivateLanIpv4('localhost')).toBe(false);
  });

  it('encodes and decodes Tuya v3.3 TCP packets symmetrically (including 0.0°C)', () => {
    const key = '0123456789abcdef';
    const payload = {
      devId: 'bf1234567890abcd',
      dps: { '1': true, '3': 670, '4': 0, '5': 1500, '6': true }
    };
    const encoded = encodeTuyaV33Packet(0x07, payload, key, 42);

    // В ответах от контроллера после 16-байтового заголовка идёт 4-байтовый retcode
    const header = encoded.subarray(0, 16);
    const bodyWithTrailer = encoded.subarray(16);
    const retcode = Buffer.alloc(4, 0);
    const simulatedReply = Buffer.concat([header, retcode, bodyWithTrailer]);
    simulatedReply.writeUInt32BE(bodyWithTrailer.length - 8 + 4 + 8, 12);

    const decoded = decodeTuyaV33Packet(simulatedReply, key);
    expect(decoded).not.toBeNull();
    expect(decoded?.dps?.['1']).toBe(true);
    expect(decoded?.dps?.['3']).toBe(670);
    expect(decoded?.dps?.['4']).toBe(0);
    expect(decoded?.dps?.['5']).toBe(1500);
  });

  it('parses Easy Brew DPS accurately while preserving exact 0.0°C reading', () => {
    const parsed = parseEasyBrewDps(
      { '1': true, '2': 'auto', '3': 650, '4': 0, '5': 1500, '6': true, '7': 60, '8': 'mashing' },
      DEFAULT_EASY_BREW_DP_MAP,
      2500
    );

    expect(parsed.powerOn).toBe(true);
    expect(parsed.targetTempC).toBe(65);
    expect(parsed.currentTempC).toBe(0);
    expect(parsed.heaterPowerWatt).toBe(1500);
    expect(parsed.heaterPowerPercent).toBe(60);
    expect(parsed.pumpOn).toBe(true);
    expect(parsed.timerMinutes).toBe(60);
    expect(parsed.statusRaw).toBe('mashing');
  });

  it('supports custom DP remapping with tempScale=1 and percent power unit', () => {
    const customMap = {
      ...DEFAULT_EASY_BREW_DP_MAP,
      currentTemp: '101',
      targetTemp: '102',
      heaterPower: '103',
      pump: '104',
      tempScale: 1 as const,
      powerUnit: 'percent' as const
    };

    const parsed = parseEasyBrewDps(
      { '101': 67, '102': 78, '103': 80, '104': false },
      customMap,
      2500
    );

    expect(parsed.currentTempC).toBe(67);
    expect(parsed.targetTempC).toBe(78);
    expect(parsed.heaterPowerPercent).toBe(80);
    expect(parsed.heaterPowerWatt).toBe(2000);
    expect(parsed.pumpOn).toBe(false);

    expect(buildEasyBrewTempDp(66.6, customMap)).toEqual({ '102': 67 });
    expect(buildEasyBrewPowerDp(1500, customMap, 2500)).toEqual({ '103': 60 });
  });

  it('rounds Easy Brew wattage to 100W steps safely', () => {
    expect(roundToEasyBrewWattStep(1540, 2500)).toBe(1500);
    expect(roundToEasyBrewWattStep(1560, 2500)).toBe(1600);
    expect(roundToEasyBrewWattStep(4000, 2500)).toBe(2500);
    expect(roundToEasyBrewWattStep(0, 2500)).toBe(100);
  });

  it('converts a recipe into Easy Brew S1..S9 steps with safe mash power and pump OFF during boil', () => {
    const sample = INITIAL_RECIPES[0];
    const steps = buildEasyBrewProgramSteps(sample, 2500, 85);

    expect(steps.length).toBeGreaterThanOrEqual(3);
    expect(steps.length).toBeLessThanOrEqual(9);
    expect(steps[0].stepCode).toBe('S1');
    expect(steps[0].powerWatt).toBe(2500);

    const mashSteps = steps.filter((s) => s.type === 'mash');
    for (const s of mashSteps) {
      expect(s.powerWatt % 100).toBe(0);
      expect(s.powerWatt).toBeLessThanOrEqual(1600);
      expect(s.pumpOn).toBe(true);
    }

    const boilStep = steps.find((s) => s.type === 'boil');
    expect(boilStep).toBeDefined();
    expect(boilStep?.pumpOn).toBe(false);
    expect(boilStep?.targetTempC).toBe(100);
    expect(boilStep?.powerWatt).toBe(2100);
  });
});
