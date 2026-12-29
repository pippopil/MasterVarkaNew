/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

import { Recipe } from '../types/brewing';
import { EasyBrewConnectionConfig, EasyBrewDpMap } from '../types/breweryDevice';

export const DEFAULT_EASY_BREW_DP_MAP: EasyBrewDpMap = {
  power: '1',
  mode: '2',
  targetTemp: '3',
  currentTemp: '4',
  heaterPower: '5',
  pump: '6',
  timer: '7',
  status: '8',
  tempScale: 10,
  powerUnit: 'watt'
};

export const DEFAULT_EASY_BREW_CONFIG: EasyBrewConnectionConfig = {
  variant: 'standalone_5btn',
  deviceId: '',
  localKey: '',
  protocolVersion: '3.3',
  dpMap: { ...DEFAULT_EASY_BREW_DP_MAP }
};

export interface EasyBrewDiscoveredDevice {
  ip: string;
  gwId: string;
  productKey?: string;
  version: string;
  port: number;
}

export interface EasyBrewTelemetry {
  powerOn?: boolean;
  mode?: string;
  targetTempC?: number;
  currentTempC?: number;
  heaterPowerWatt?: number;
  heaterPowerPercent?: number;
  pumpOn?: boolean;
  timerMinutes?: number;
  statusRaw?: string;
  rawDps: Record<string, unknown>;
}

export interface EasyBrewProgramHopAlert {
  name: string;
  weightG: number;
  atRemainingMin: number;
}

export interface EasyBrewProgramStep {
  stepCode: string; // S1 .. S9
  stepIndex: number;
  name: string;
  type: 'strike' | 'mash' | 'mashout' | 'boil' | 'whirlpool';
  targetTempC: number;
  durationMin: number;
  powerWatt: number; // округлено к шагу 100 Вт (как на пульте Easy Brew)
  pumpOn: boolean;
  buttonHint: string;
  operatorNotes: string[];
  hopAlerts: EasyBrewProgramHopAlert[];
}

export interface EasyBrewApiResult<T> {
  success: boolean;
  data?: T;
  pingMs?: number;
  error?: string;
  serverUnavailable?: boolean;
}

function toFiniteNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val.trim().replace(',', '.'));
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function toBool(val: unknown): boolean | undefined {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val > 0;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'on') return true;
    if (s === 'false' || s === '0' || s === 'off') return false;
  }
  return undefined;
}

/**
 * Округляет мощность ТЭНа к шагу 100 Вт, как на оригинальной автоматике Easy Brew.
 */
export function roundToEasyBrewWattStep(watt: number, maxWatt = 2500): number {
  const safeMax = Math.max(500, Math.round(maxWatt / 100) * 100);
  const clamped = Math.max(100, Math.min(safeMax, watt));
  return Math.round(clamped / 100) * 100;
}

/**
 * Парсинг сырого словаря Tuya DPS по карте DP пользователя.
 * Гарантированно сохраняет 0 / 0.0°C (никогда не подменяет ноль на фейковое число).
 */
export function parseEasyBrewDps(
  dps: Record<string, unknown>,
  dpMap: EasyBrewDpMap,
  maxHeaterWatt = 2500
): EasyBrewTelemetry {
  const scale = dpMap.tempScale === 10 ? 10 : 1;

  const rawTargetTemp = toFiniteNumber(dps[dpMap.targetTemp]);
  const rawCurrentTemp = toFiniteNumber(dps[dpMap.currentTemp]);
  const rawPower = toFiniteNumber(dps[dpMap.heaterPower]);
  const rawTimer = toFiniteNumber(dps[dpMap.timer]);

  let heaterPowerWatt: number | undefined;
  let heaterPowerPercent: number | undefined;

  if (rawPower !== undefined) {
    if (dpMap.powerUnit === 'percent') {
      heaterPowerPercent = Math.max(0, Math.min(100, Math.round(rawPower)));
      heaterPowerWatt = Math.round((maxHeaterWatt * heaterPowerPercent) / 100);
    } else {
      heaterPowerWatt = Math.max(0, Math.round(rawPower));
      heaterPowerPercent =
        maxHeaterWatt > 0 ? Math.max(0, Math.min(100, Math.round((heaterPowerWatt / maxHeaterWatt) * 100))) : 0;
    }
  }

  return {
    powerOn: toBool(dps[dpMap.power]),
    mode: dps[dpMap.mode] !== undefined ? String(dps[dpMap.mode]) : undefined,
    targetTempC: rawTargetTemp !== undefined ? Number((rawTargetTemp / scale).toFixed(1)) : undefined,
    currentTempC: rawCurrentTemp !== undefined ? Number((rawCurrentTemp / scale).toFixed(1)) : undefined,
    heaterPowerWatt,
    heaterPowerPercent,
    pumpOn: toBool(dps[dpMap.pump]),
    timerMinutes: rawTimer !== undefined ? Math.max(0, Math.round(rawTimer)) : undefined,
    statusRaw: dps[dpMap.status] !== undefined ? String(dps[dpMap.status]) : undefined,
    rawDps: dps
  };
}

/**
 * Кодирует целевую температуру и мощность в формат Tuya DP для отправки на Easy Brew.
 */
export function buildEasyBrewTempDp(targetTempC: number, dpMap: EasyBrewDpMap): Record<string, unknown> {
  const clamped = Math.max(0, Math.min(110, targetTempC));
  const scaled = dpMap.tempScale === 10 ? Math.round(clamped * 10) : Math.round(clamped);
  return { [dpMap.targetTemp]: scaled };
}

export function buildEasyBrewPowerDp(
  watt: number,
  dpMap: EasyBrewDpMap,
  maxHeaterWatt = 2500
): Record<string, unknown> {
  const safeWatt = roundToEasyBrewWattStep(watt, maxHeaterWatt);
  if (dpMap.powerUnit === 'percent') {
    const pct = Math.max(0, Math.min(100, Math.round((safeWatt / Math.max(100, maxHeaterWatt)) * 100)));
    return { [dpMap.heaterPower]: pct };
  }
  return { [dpMap.heaterPower]: safeWatt };
}

/**
 * Преобразует любой рецепт МастерВарки в точную программу шагов S1..S9
 * для 5-кнопочной автоматики Easy Brew (шаг мощности 100 Вт, защита от пригорания на затирании).
 */
export function buildEasyBrewProgramSteps(
  recipe: Recipe,
  maxHeaterWatt = 2500,
  boilPowerPercent = 85
): EasyBrewProgramStep[] {
  const steps: EasyBrewProgramStep[] = [];
  const fullPower = roundToEasyBrewWattStep(maxHeaterWatt, maxHeaterWatt);
  // На затирании снижаем мощность до ~60% от максимума (1200–1700 Вт), чтобы солод не пригорал на дне
  const mashSafeWatt = roundToEasyBrewWattStep(Math.round(maxHeaterWatt * 0.6), maxHeaterWatt);
  const boilWatt = roundToEasyBrewWattStep(
    Math.round((maxHeaterWatt * Math.max(40, Math.min(100, boilPowerPercent))) / 100),
    maxHeaterWatt
  );

  const sortedMash = [...(recipe.mashSchedule || [])].filter((s) => s.timeMin > 0);
  const strikeTemp = recipe.calculated?.strikeTempC
    ? Math.round(recipe.calculated.strikeTempC)
    : sortedMash[0]
    ? Math.min(78, Math.round(sortedMash[0].tempC + 3))
    : 68;

  // S1: Нагрев заторной воды и засыпь солода
  steps.push({
    stepCode: 'S1',
    stepIndex: 0,
    name: 'Нагрев воды (засыпь солода)',
    type: 'strike',
    targetTempC: strikeTemp,
    durationMin: 0,
    powerWatt: fullPower,
    pumpOn: false,
    buttonHint: '⚙ → TEMP +/− → POWER (макс) → ⏻/⏯ Старт',
    operatorNotes: [
      `Залейте ${recipe.calculated?.strikeWaterL ? `${recipe.calculated.strikeWaterL.toFixed(1)} л` : 'заторную'} воды и проверьте, что фильтр «базука» закреплён.`,
      'После сигнала достижения температуры установите солодовый бункер, наденьте колпачок на трубку перелива и засыпьте солод.'
    ],
    hopAlerts: []
  });

  // S2..Sn: Температурные паузы затирания (не более 6 шагов затирания, чтобы уместиться в S1..S9)
  const mashLimit = Math.min(sortedMash.length, 6);
  for (let i = 0; i < mashLimit; i++) {
    const rest = sortedMash[i];
    const isMashOut = rest.tempC >= 75 || rest.type === 'mashout';
    const stepNum = steps.length + 1;
    steps.push({
      stepCode: `S${stepNum}`,
      stepIndex: steps.length,
      name: rest.name || (isMashOut ? 'Мэшаут (78°C)' : `Пауза ${i + 1}`),
      type: isMashOut ? 'mashout' : 'mash',
      targetTempC: Math.round(rest.tempC),
      durationMin: Math.round(rest.timeMin),
      powerWatt: mashSafeWatt,
      pumpOn: true,
      buttonHint: '⚙ → TEMP / TIMER / POWER → кнопка «Насос» ВКЛ',
      operatorNotes: [
        isMashOut
          ? 'После окончания паузы поднимите солодовый бункер на упоры и промойте дробину водой ~76–78°C.'
          : 'Приглушите кран циркуляции так, чтобы сусло не переливалось через край внутренней корзины.',
        `Мощность снижена до ${mashSafeWatt} Вт для защиты от пригорания затора.`
      ],
      hopAlerts: []
    });
  }

  // Кипячение и напоминания по хмелю
  const boilDuration = Math.max(30, Math.round(recipe.boilTimeMin || 60));
  const boilHops: EasyBrewProgramHopAlert[] = (recipe.hops || [])
    .filter((h) => h.use === 'boil')
    .map((h) => ({
      name: h.name,
      weightG: Math.round(h.weightG),
      atRemainingMin: Math.max(0, Math.round(h.boilTimeMin))
    }))
    .sort((a, b) => b.atRemainingMin - a.atRemainingMin);

  const boilStepNum = steps.length + 1;
  steps.push({
    stepCode: `S${boilStepNum}`,
    stepIndex: steps.length,
    name: 'Кипячение и охмеление',
    type: 'boil',
    targetTempC: 100,
    durationMin: boilDuration,
    powerWatt: boilWatt,
    pumpOn: false,
    buttonHint: '«Насос» ВЫКЛ → TEMP 100°C → POWER (кип) → TIMER',
    operatorNotes: [
      'Обязательно выключите насос перед кипячением.',
      'Включайте максимальную мощность для выхода на кип, затем убавьте до рабочего уровня, чтобы избежать убегания сусла.'
    ],
    hopAlerts: boilHops
  });

  // Вирпул / пауза охмеления (если в рецепте есть whirlpool/aroma хмель и есть слот до S9)
  const aromaHops: EasyBrewProgramHopAlert[] = (recipe.hops || [])
    .filter((h) => h.use === 'whirlpool' || h.use === 'aroma')
    .map((h) => ({
      name: h.name,
      weightG: Math.round(h.weightG),
      atRemainingMin: Math.max(0, Math.round(h.boilTimeMin || 15))
    }));

  if (steps.length < 9) {
    const wpNum = steps.length + 1;
    steps.push({
      stepCode: `S${wpNum}`,
      stepIndex: steps.length,
      name: aromaHops.length > 0 ? 'Вирпул и ароматный хмель' : 'Охлаждение чиллером',
      type: 'whirlpool',
      targetTempC: aromaHops.length > 0 ? 80 : 20,
      durationMin: aromaHops.length > 0 ? 15 : 20,
      powerWatt: 100,
      pumpOn: false,
      buttonHint: '⏻/⏯ Пауза (ТЭН ВЫКЛ) → опустите чиллер в сусло',
      operatorNotes:
        aromaHops.length > 0
          ? ['Охладите сусло до ~80°C, внесите ароматный хмель на 15 мин, затем охладите до температуры задачи дрожжей.']
          : ['Опустите продезинфицированный чиллер в котёл, охладите сусло до температуры брожения и перелейте через кран в ферментер.'],
      hopAlerts: aromaHops
    });
  }

  return steps.slice(0, 9);
}

async function postEasyBrewApi<T>(path: string, body: Record<string, unknown>): Promise<EasyBrewApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        success: false,
        serverUnavailable: true,
        error:
          'Локальный шлюз Easy Brew (Tuya TCP) недоступен в автономной сборке без запущенного сервера МастерВарки. Используйте «Пульт-ассистент (5 кнопок)» или откройте приложение через сервер в домашней сети Wi-Fi.'
      };
    }

    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok || !json.success) {
      return {
        success: false,
        pingMs: typeof json.pingMs === 'number' ? json.pingMs : undefined,
        error: typeof json.error === 'string' ? json.error : `Ошибка запроса (HTTP ${res.status})`
      };
    }

    return {
      success: true,
      pingMs: typeof json.pingMs === 'number' ? json.pingMs : undefined,
      data: json as T
    };
  } catch {
    return {
      success: false,
      serverUnavailable: true,
      error:
        'Нет связи с локальным сервером МастерВарки (/api/easybrew). Если вы открыли APK офлайн, используйте встроенный «Пульт-ассистент (5 кнопок)».'
    };
  }
}

export async function discoverEasyBrewOnLan(timeoutMs = 3500): Promise<EasyBrewApiResult<{ devices: EasyBrewDiscoveredDevice[] }>> {
  return postEasyBrewApi<{ devices: EasyBrewDiscoveredDevice[] }>('/api/easybrew/discover', { timeoutMs });
}

export async function fetchEasyBrewStatus(
  ip: string,
  port: number,
  config: EasyBrewConnectionConfig
): Promise<EasyBrewApiResult<{ dps: Record<string, unknown>; raw?: string }>> {
  return postEasyBrewApi<{ dps: Record<string, unknown>; raw?: string }>('/api/easybrew/status', {
    ip,
    port: port || 6668,
    deviceId: config.deviceId || '',
    localKey: config.localKey || '',
    version: config.protocolVersion || '3.3'
  });
}

export async function sendEasyBrewControl(
  ip: string,
  port: number,
  config: EasyBrewConnectionConfig,
  dps: Record<string, unknown>
): Promise<EasyBrewApiResult<{ dps: Record<string, unknown>; raw?: string }>> {
  return postEasyBrewApi<{ dps: Record<string, unknown>; raw?: string }>('/api/easybrew/control', {
    ip,
    port: port || 6668,
    deviceId: config.deviceId || '',
    localKey: config.localKey || '',
    version: config.protocolVersion || '3.3',
    dps
  });
}
