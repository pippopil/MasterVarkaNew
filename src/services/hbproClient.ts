/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

import {
  BreweryCommandPayload,
  BreweryCommandResult,
  BreweryCommandType,
  ParsedControllerTelemetry
} from './breweryLiveClient';
import { isAndroidNative, nativeLocalHttpRequest } from './nativeBridge';
import { parseBreweryAddress } from '../utils/breweryAddress';
import {
  buildHbproWireCommands,
  DEFAULT_HBPRO_PINS,
  encodeEngineIoTextPacket,
  HbproPinConfig
} from '../utils/hbproProtocol';
import { UniholicBrewStatus } from '../types/uniholic';

export interface HbproDeviceSyncResult {
  reachable: boolean;
  deviceOnline: boolean;
  host: string;
  mac?: string;
  pingMs?: number;
  telemetry?: ParsedControllerTelemetry;
  viaProxy?: boolean;
  error?: string;
}

// Распиновка по умолчанию импортируется из общего протокола hbproProtocol.ts

function extractPinConfig(cfgObj: unknown, current: HbproPinConfig): HbproPinConfig {
  if (!cfgObj || typeof cfgObj !== 'object' || Array.isArray(cfgObj)) return current;
  const cfg = cfgObj as Record<string, unknown>;
  const po = cfg.po as Record<string, unknown> | undefined;
  if (!po || typeof po !== 'object') return current;
  const next = { ...current };
  const pumpNum = (po.pump as Record<string, unknown> | undefined)?.number;
  const heatNum = (po.heat as Record<string, unknown> | undefined)?.number;
  const valveNum = (po.valve as Record<string, unknown> | undefined)?.number;
  if (typeof pumpNum === 'number' && Number.isInteger(pumpNum) && pumpNum >= 0) next.pumpPin = pumpNum;
  if (typeof heatNum === 'number' && Number.isInteger(heatNum) && heatNum >= 0) next.heatPin = heatNum;
  if (typeof valveNum === 'number' && Number.isInteger(valveNum) && valveNum >= 0) next.valvePin = valveNum;
  return next;
}

function readTempFromHbproValue(rawTemp: unknown): number | undefined {
  if (typeof rawTemp === 'number' && Number.isFinite(rawTemp)) {
    return rawTemp;
  }
  if (Array.isArray(rawTemp)) {
    // На реальном Uniholic при неподключённом/нулевом датчике приходит temp: [] — в HBPro это отображается как 0 °C
    if (rawTemp.length === 0) return 0;
    for (const item of rawTemp) {
      if (typeof item === 'number' && Number.isFinite(item)) return item;
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        for (const key of ['t', 'temp', 'val', 'value', 'v', 'c', 'temperature']) {
          const val = rec[key];
          if (typeof val === 'number' && Number.isFinite(val)) return val;
        }
      }
    }
    return 0;
  }
  return undefined;
}

/**
 * Разбор пакетов Engine.IO v3 / Socket.IO v2 от сервера 01.hbpro.ru.
 * Реальные фреймы HBPro:
 *   42["/dvc/online",[{"mac":"F4CFA2F60274","online":true}]]
 *   42["m",{"cfg":{"po":{"pump":{"number":1},"heat":{"number":3},"valve":{"number":2}}}}]
 *   42["m",{"st":{"Stage":0,"StageString":"Stage_No","temp":[],"po":[{"isOn":0},...],"brewbeer_paused":0,"bresenhamIsOn":0}}]
 *   42["dvc",{"mac":"F4CFA2F60274","st":{"t":[24.5],"p":1,"h":1,"s":0}}]
 */
export function parseHbproSocketFrames(rawPayload: string): {
  online?: boolean;
  mac?: string;
  telemetry?: ParsedControllerTelemetry;
  events: Array<{ event: string; data: unknown }>;
} {
  const events: Array<{ event: string; data: unknown }> = [];
  if (!rawPayload) return { events };

  // Engine.IO polling payload может содержать несколько length-prefixed пакетов, либо чистый 42[...]
  let idx = 0;
  while (idx < rawPayload.length) {
    const marker = rawPayload.indexOf('42[', idx);
    if (marker === -1) break;

    // Ищем сбалансированный JSON-массив начиная с '['
    const startArr = marker + 2;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let endArr = -1;

    for (let i = startArr; i < rawPayload.length; i++) {
      const ch = rawPayload[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
      } else {
        if (ch === '"') {
          inString = true;
        } else if (ch === '[' || ch === '{') {
          depth++;
        } else if (ch === ']' || ch === '}') {
          depth--;
          if (depth === 0) {
            endArr = i;
            break;
          }
        }
      }
    }

    if (endArr === -1) break;

    const jsonSlice = rawPayload.slice(startArr, endArr + 1);
    try {
      const parsed = JSON.parse(jsonSlice) as unknown[];
      if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
        events.push({ event: parsed[0], data: parsed[1] });
      }
    } catch {
      // skip malformed slice
    }

    idx = endArr + 1;
  }

  let online: boolean | undefined;
  let mac: string | undefined;
  let telemetry: ParsedControllerTelemetry | undefined;
  let pinConfig: HbproPinConfig = { ...DEFAULT_HBPRO_PINS };

  // Сначала извлекаем распиновку из cfg (если пришла в одном из фреймов "m")
  for (const ev of events) {
    if (ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data)) {
      const obj = ev.data as Record<string, unknown>;
      if (obj.cfg) {
        pinConfig = extractPinConfig(obj.cfg, pinConfig);
      }
    }
  }

  for (const ev of events) {
    if (ev.event === '/dvc/online' && Array.isArray(ev.data)) {
      const item = ev.data[0] as Record<string, unknown> | undefined;
      if (item && typeof item === 'object') {
        if (typeof item.mac === 'string') mac = item.mac.toUpperCase();
        if (typeof item.online === 'boolean') online = item.online;
      }
    } else if (
      ev.event === 'm' ||
      ev.event === 'dvc' ||
      ev.event === '/dvc/data' ||
      ev.event === '/dvc/state'
    ) {
      const extracted = extractHbproTelemetryFromObject(ev.data, pinConfig);
      if (extracted) {
        telemetry = telemetry
          ? {
              ...telemetry,
              ...extracted,
              rawFieldsCount: Math.max(telemetry.rawFieldsCount, extracted.rawFieldsCount)
            }
          : extracted;
        if (online === undefined) online = true;
      }
      if (ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data)) {
        const obj = ev.data as Record<string, unknown>;
        if (typeof obj.mac === 'string') mac = obj.mac.toUpperCase();
        if (typeof obj.connected === 'boolean' && online === undefined) {
          online = obj.connected;
        }
      }
    }
  }

  return { online, mac, telemetry, events };
}

function mapHbproBrewStage(stageNum: unknown, isPaused?: unknown): UniholicBrewStatus | undefined {
  if (isPaused === 1 || isPaused === true) return 'paused';
  if (typeof stageNum !== 'number' || !Number.isFinite(stageNum)) return undefined;
  switch (stageNum) {
    case 0:
      return 'idle';
    case 1:
    case 2:
    case 3:
      return 'heating_strike';
    case 4:
    case 5:
      return 'wait_malt_add';
    case 6:
      return 'mashing';
    case 7:
    case 8:
      return 'wait_sparge';
    case 9:
      return 'heating_boil';
    case 10:
      return 'boiling';
    case 11:
    case 12:
    case 13:
    case 14:
      return 'whirlpool';
    case 15:
    case 16:
    case 17:
      return 'finished';
    default:
      return undefined;
  }
}

export function extractHbproTelemetryFromObject(
  data: unknown,
  pinConfig: HbproPinConfig = DEFAULT_HBPRO_PINS
): ParsedControllerTelemetry | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const root = data as Record<string, unknown>;
  const resolvedPins = root.cfg ? extractPinConfig(root.cfg, pinConfig) : pinConfig;
  const st = (root.st || root.state || root) as Record<string, unknown>;
  if (!st || typeof st !== 'object') return null;

  // Если пришёл только объект cfg без st/po — телеметрии в этом фрейме нет
  if (root.cfg && !root.st && !root.state && !root.po) return null;

  const currentTempC = readTempFromHbproValue(st.temp ?? st.t ?? st.temperature);

  let pumpActive: boolean | undefined;
  const rawPump = st.pump_on ?? st.pump ?? st.p;
  if (typeof rawPump === 'boolean') pumpActive = rawPump;
  else if (typeof rawPump === 'number') pumpActive = rawPump > 0;

  let heaterActive: boolean | undefined;
  let heaterPwmPercent: number | undefined;
  const rawHeat = st.heat_on ?? st.heat ?? st.h;
  if (typeof rawHeat === 'boolean') {
    heaterActive = rawHeat;
    heaterPwmPercent = rawHeat ? 100 : 0;
  } else if (typeof rawHeat === 'number') {
    heaterActive = rawHeat > 0;
    heaterPwmPercent = rawHeat > 1 ? Math.min(100, Math.round(rawHeat)) : rawHeat > 0 ? 100 : 0;
  }

  // Реальный формат HBPro Uniholic: st.po = [{ isOn: 0|1, time_last_change: ... }, ...]
  if (Array.isArray(st.po)) {
    const pumpOut = st.po[resolvedPins.pumpPin] as Record<string, unknown> | undefined;
    const heatOut = st.po[resolvedPins.heatPin] as Record<string, unknown> | undefined;
    if (pumpActive === undefined && pumpOut && typeof pumpOut === 'object' && 'isOn' in pumpOut) {
      pumpActive = Boolean(pumpOut.isOn);
    }
    if (heaterActive === undefined && heatOut && typeof heatOut === 'object' && 'isOn' in heatOut) {
      const heatOn = Boolean(heatOut.isOn) || Boolean(st.bresenhamIsOn);
      heaterActive = heatOn;
      heaterPwmPercent = heatOn ? 100 : 0;
    }
  }

  if (heaterActive === undefined && typeof st.bresenhamIsOn === 'number') {
    heaterActive = st.bresenhamIsOn > 0;
    heaterPwmPercent = heaterActive ? 100 : 0;
  }

  const brew = (st.brew && typeof st.brew === 'object' ? st.brew : undefined) as
    | Record<string, unknown>
    | undefined;
  const status = mapHbproBrewStage(brew?.stage ?? st.Stage ?? st.stage ?? st.s, st.brewbeer_paused);

  let rawFieldsCount = 0;
  if (currentTempC !== undefined) rawFieldsCount++;
  if (pumpActive !== undefined) rawFieldsCount++;
  if (heaterActive !== undefined) rawFieldsCount++;
  if (status !== undefined) rawFieldsCount++;

  if (rawFieldsCount === 0) return null;

  return {
    currentTempC: currentTempC !== undefined ? Number(currentTempC.toFixed(1)) : undefined,
    pumpActive,
    heaterActive,
    heaterPwmPercent,
    status,
    rawFieldsCount
  };
}

function encodeEngineIoPacket(packet: string): string {
  return `${packet.length}:${packet}`;
}

async function hbproHttp(
  url: string,
  options: { method?: 'GET' | 'POST'; body?: string; timeoutMs?: number } = {}
): Promise<{ ok: boolean; statusCode?: number; body: string; pingMs?: number; error?: string }> {
  const timeoutMs = options.timeoutMs ?? 3500;

  if (isAndroidNative()) {
    const res = await nativeLocalHttpRequest(url, {
      method: options.method || 'GET',
      body: options.body,
      contentType: 'text/plain;charset=UTF-8',
      timeoutMs
    });
    if (res) {
      return {
        ok: res.success && (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 400,
        statusCode: res.statusCode,
        body: res.body ?? '',
        pingMs: res.pingMs,
        error: res.error
      };
    }
  }

  const start = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: options.method || 'GET',
      body: options.body,
      headers: options.body ? { 'Content-Type': 'text/plain;charset=UTF-8' } : undefined,
      cache: 'no-cache',
      signal: controller.signal
    });
    clearTimeout(timer);
    const body = await res.text().catch(() => '');
    return {
      ok: res.ok,
      statusCode: res.status,
      body,
      pingMs: Math.max(1, Math.round(performance.now() - start))
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    return {
      ok: false,
      body: '',
      error: err instanceof Error ? err.message : 'Network error'
    };
  }
}

/**
 * Опрашивает облачный портал HBPro (например http://01.hbpro.ru/device/F4CFA2F60274/)
 * по родному протоколу Engine.IO v3 (/socket.io/?EIO=3&transport=polling).
 * В HTTPS-браузере, где прямой HTTP-запрос к 01.hbpro.ru блокируется Mixed Content,
 * автоматически использует серверный прокси /api/uniholic/hbpro/status.
 */
export async function probeAndSyncHbproDevice(
  addressInput: string,
  timeoutMs = 4500
): Promise<HbproDeviceSyncResult> {
  const parsed = parseBreweryAddress(addressInput, 80);
  if (!parsed.valid || !parsed.isHbproCloud) {
    return {
      reachable: false,
      deviceOnline: false,
      host: parsed.host || '01.hbpro.ru',
      error: 'Укажите корректную ссылку HBPro (например http://01.hbpro.ru/device/F4CFA2F60274/)'
    };
  }

  const host = parsed.host;
  const mac = parsed.hbproMac;

  // В веб-браузере (не Android APK) сначала идём через серверный прокси (устраняет CORS и Mixed Content)
  const shouldPreferProxy = !isAndroidNative() && typeof window !== 'undefined';

  if (shouldPreferProxy) {
    const proxyRes = await queryHbproViaBackendProxy(host, mac, timeoutMs);
    if (proxyRes) return proxyRes;
  }

  // Прямой Engine.IO v3 polling handshake (Android APK или fallback)
  const directRes = await queryHbproDirectly(host, mac, timeoutMs);
  if (directRes.reachable) {
    return directRes;
  }

  // Fallback на серверный прокси, если прямой запрос не прошёл (например CORS/Mixed Content)
  if (!isAndroidNative()) {
    const proxyRes = await queryHbproViaBackendProxy(host, mac, timeoutMs);
    if (proxyRes && proxyRes.reachable) {
      return proxyRes;
    }
  }

  return directRes;
}

async function queryHbproDirectly(
  host: string,
  mac: string | undefined,
  timeoutMs: number
): Promise<HbproDeviceSyncResult> {
  const base = `http://${host}/socket.io/?EIO=3&transport=polling`;
  const start = performance.now();

  const openRes = await hbproHttp(`${base}&t=${Date.now()}`, { method: 'GET', timeoutMs });
  if (!openRes.ok) {
    return {
      reachable: false,
      deviceOnline: false,
      host,
      mac,
      error: openRes.error || `Сервер ${host} не отвечает`
    };
  }

  const sidMatch = openRes.body.match(/"sid":"([^"]+)"/);
  if (!sidMatch) {
    return {
      reachable: true,
      deviceOnline: false,
      host,
      mac,
      pingMs: openRes.pingMs ?? Math.max(1, Math.round(performance.now() - start)),
      error: mac
        ? `Сервер ${host} доступен, но не вернул сессию Socket.IO.`
        : `Портал ${host} доступен. Откройте «Веб-пульт автоматики» или укажите полный QR-адрес с MAC устройства.`
    };
  }

  const sid = sidMatch[1];
  if (!mac) {
    return {
      reachable: true,
      deviceOnline: false,
      host,
      pingMs: openRes.pingMs ?? Math.max(1, Math.round(performance.now() - start)),
      error:
        'Портал HBPro (01.hbpro.ru) доступен! Чтобы читать датчик устройства, вставьте полную ссылку из QR-кода (с 12-значным кодом после /device/) или откройте «Веб-пульт автоматики».'
    };
  }

  // Отправляем подписку /dvc/mac, запрос статуса /dvc/online и запрос состояния dvc
  const batchPayload =
    encodeEngineIoPacket(`42["/dvc/mac",{"mac":"${mac}","h":false}]`) +
    encodeEngineIoPacket(`42["/dvc/online",["${mac}"]]`) +
    encodeEngineIoPacket(`42["dvc",{"mac":"${mac}","c":{"t":199}}]`);

  await hbproHttp(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
    method: 'POST',
    body: batchPayload,
    timeoutMs: Math.min(timeoutMs, 2500)
  });

  const pollRes1 = await hbproHttp(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
    method: 'GET',
    timeoutMs: Math.min(timeoutMs, 2500)
  });

  let combinedPayload = pollRes1.body || '';
  let parsed = parseHbproSocketFrames(combinedPayload);

  // На реальном Uniholic пакет "m" со st (temp/po/Stage) часто приходит сразу вслед за /dvc/online + cfg
  if (parsed.online !== false && !parsed.telemetry) {
    const pollRes2 = await hbproHttp(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
      method: 'GET',
      timeoutMs: Math.min(timeoutMs, 1600)
    });
    if (pollRes2.ok && pollRes2.body) {
      combinedPayload += '\n' + pollRes2.body;
      parsed = parseHbproSocketFrames(combinedPayload);
    }
  }

  const pingMs = Math.max(1, Math.round(performance.now() - start));

  return {
    reachable: true,
    deviceOnline: Boolean(parsed.online),
    host,
    mac,
    pingMs,
    telemetry: parsed.telemetry,
    error: parsed.online
      ? undefined
      : `Сервер HBPro (${host}) доступен, но контроллер Uniholic_${mac.slice(-6)} сейчас offline. Убедитесь, что блок включён и подключён к Wi-Fi роутеру.`
  };
}

async function queryHbproViaBackendProxy(
  host: string,
  mac: string | undefined,
  timeoutMs: number
): Promise<HbproDeviceSyncResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const params = new URLSearchParams({ host });
    if (mac) params.set('mac', mac);
    const res = await fetch(`/api/uniholic/hbpro/status?${params.toString()}`, {
      method: 'GET',
      cache: 'no-cache',
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      reachable?: boolean;
      deviceOnline?: boolean;
      host?: string;
      mac?: string;
      pingMs?: number;
      telemetry?: ParsedControllerTelemetry;
      error?: string;
    };
    return {
      reachable: Boolean(data.reachable),
      deviceOnline: Boolean(data.deviceOnline),
      host: data.host || host,
      mac: data.mac || mac,
      pingMs: data.pingMs,
      telemetry: data.telemetry,
      viaProxy: true,
      error: data.error
    };
  } catch {
    clearTimeout(timer);
    return null;
  }
}

/**
 * Отправка управляющей команды (насос, ТЭН, старт/пауза/стоп, загрузка рецепта)
 * на контроллер Uniholic через облачный портал HBPro (01.hbpro.ru).
 */
export async function sendHbproDeviceCommand(
  addressInput: string,
  command: BreweryCommandType,
  payload: BreweryCommandPayload = {},
  timeoutMs = 5000
): Promise<BreweryCommandResult & { telemetry?: ParsedControllerTelemetry }> {
  const parsed = parseBreweryAddress(addressInput, 80);
  if (!parsed.valid || !parsed.isHbproCloud) {
    return {
      accepted: false,
      rejectedReason: 'api_error',
      error: 'Некорректный адрес облака HBPro'
    };
  }

  const host = parsed.host;
  const mac = parsed.hbproMac;
  if (!mac) {
    return {
      accepted: false,
      rejectedReason: 'api_error',
      error:
        'Для отправки команд через HBPro нужна полная QR-ссылка с 12-значным MAC устройства (например http://01.hbpro.ru/device/F4CFA2F60274/).'
    };
  }

  // В веб-браузере (не Android APK) всегда идём через серверный прокси (устраняет CORS, Mixed Content и потерю cookie io)
  const shouldPreferProxy = !isAndroidNative() && typeof window !== 'undefined';

  if (shouldPreferProxy) {
    const proxyRes = await sendHbproCommandViaBackendProxy(host, mac, command, payload, timeoutMs);
    if (proxyRes) return proxyRes;
  }

  const directRes = await sendHbproCommandDirectly(host, mac, command, payload, timeoutMs);
  if (directRes.accepted) return directRes;

  return directRes;
}

async function sendHbproCommandViaBackendProxy(
  host: string,
  mac: string,
  command: BreweryCommandType,
  payload: BreweryCommandPayload,
  timeoutMs: number
): Promise<(BreweryCommandResult & { telemetry?: ParsedControllerTelemetry }) | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch('/api/uniholic/hbpro/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host, mac, command, payload }),
      signal: controller.signal
    });
    clearTimeout(timer);
    const data = (await res.json().catch(() => null)) as
      | (BreweryCommandResult & { telemetry?: ParsedControllerTelemetry })
      | null;
    if (!data) return null;
    return {
      accepted: Boolean(data.accepted),
      endpoint: data.endpoint || `hbpro:${mac}`,
      statusCode: data.statusCode ?? res.status,
      responseSnippet: data.responseSnippet,
      rejectedReason: data.accepted ? undefined : res.ok ? 'api_error' : 'http_error',
      error: data.error,
      telemetry: data.telemetry
    };
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function sendHbproCommandDirectly(
  host: string,
  mac: string,
  command: BreweryCommandType,
  payload: BreweryCommandPayload,
  timeoutMs: number
): Promise<BreweryCommandResult & { telemetry?: ParsedControllerTelemetry }> {
  const base = `http://${host}/socket.io/?EIO=3&transport=polling`;
  const openRes = await hbproHttp(`${base}&t=${Date.now()}`, {
    method: 'GET',
    timeoutMs: Math.min(timeoutMs, 3000)
  });

  const sidMatch = openRes.body.match(/"sid":"([^"]+)"/);
  if (!openRes.ok || !sidMatch) {
    return {
      accepted: false,
      statusCode: openRes.statusCode,
      rejectedReason: 'network_error',
      error: openRes.error || `Сервер HBPro (${host}) не открыл сессию управления`
    };
  }

  const sid = sidMatch[1];

  // Подписываемся, чтобы проверить online, получить распиновку выходов (cfg.po) и вычитать начальный burst
  const initBatch =
    encodeEngineIoTextPacket(`42["/dvc/mac",{"mac":"${mac}","h":false}]`) +
    encodeEngineIoTextPacket(`42["/dvc/online",["${mac}"]]`) +
    encodeEngineIoTextPacket(`42["dvc",{"mac":"${mac}","c":{"t":199}}]`);

  await hbproHttp(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
    method: 'POST',
    body: initBatch,
    timeoutMs: Math.min(timeoutMs, 2500)
  });

  let initCombined = '';
  let initParsed = parseHbproSocketFrames('');
  let discoveredPins: HbproPinConfig = { ...DEFAULT_HBPRO_PINS };
  let hasCfg = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    const poll = await hbproHttp(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
      method: 'GET',
      timeoutMs: Math.min(timeoutMs, attempt === 0 ? 2000 : 1200)
    });
    if (poll.ok && poll.body) {
      initCombined += '\n' + poll.body;
      initParsed = parseHbproSocketFrames(initCombined);
      for (const ev of initParsed.events) {
        if (ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data)) {
          const obj = ev.data as Record<string, unknown>;
          if (obj.cfg) {
            discoveredPins = extractPinConfig(obj.cfg, discoveredPins);
            hasCfg = true;
          }
        }
      }
    }
    if (initParsed.online === false || hasCfg) break;
  }

  if (initParsed.online === false) {
    return {
      accepted: false,
      statusCode: 503,
      rejectedReason: 'api_error',
      error: `Контроллер Uniholic_${mac.slice(-6)} сейчас offline в облаке HBPro`
    };
  }

  const built = buildHbproWireCommands(command, payload, discoveredPins);
  if (!built.ok) {
    return {
      accepted: false,
      rejectedReason: 'api_error',
      error: built.error
    };
  }

  const cmdBatch = built.commands
    .map(c => {
      const cPayload = c.p !== undefined ? { t: c.t, p: c.p } : { t: c.t };
      return encodeEngineIoTextPacket(`42["dvc",${JSON.stringify({ mac, c: cPayload })}]`);
    })
    .join('');

  const cmdRes = await hbproHttp(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
    method: 'POST',
    body: cmdBatch,
    timeoutMs: Math.min(timeoutMs, 2500)
  });

  if (!cmdRes.ok || cmdRes.body.trim().toLowerCase() !== 'ok') {
    return {
      accepted: false,
      statusCode: cmdRes.statusCode,
      rejectedReason: 'http_error',
      error: cmdRes.error || `Сервер HBPro отклонил команду (HTTP ${cmdRes.statusCode ?? 'err'})`
    };
  }

  // Читаем только свежее подтверждение ПОСЛЕ команды (не возвращаем устаревший initParsed.telemetry)
  let freshTelemetry: ParsedControllerTelemetry | undefined;
  const afterPoll = await hbproHttp(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
    method: 'GET',
    timeoutMs: Math.min(timeoutMs, 1500)
  });
  if (afterPoll.ok && afterPoll.body) {
    const afterParsed = parseHbproSocketFrames(afterPoll.body);
    if (afterParsed.telemetry) {
      freshTelemetry = afterParsed.telemetry;
    }
  }

  return {
    accepted: true,
    endpoint: `hbpro:${mac}`,
    statusCode: 200,
    responseSnippet: `HBPro cmd(${built.commands.map(c => c.t).join(',')}) -> ok`,
    telemetry: freshTelemetry
  };
}
