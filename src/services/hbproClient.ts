/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

import { ParsedControllerTelemetry } from './breweryLiveClient';
import { isAndroidNative, nativeLocalHttpRequest } from './nativeBridge';
import { parseBreweryAddress } from '../utils/breweryAddress';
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

/**
 * Разбор пакетов Engine.IO v3 / Socket.IO v2 от сервера 01.hbpro.ru.
 * Примеры фреймов:
 *   42["/dvc/online",[{"mac":"5CCF7F01691D","online":true}]]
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

  for (const ev of events) {
    if (ev.event === '/dvc/online' && Array.isArray(ev.data)) {
      const item = ev.data[0] as Record<string, unknown> | undefined;
      if (item && typeof item === 'object') {
        if (typeof item.mac === 'string') mac = item.mac.toUpperCase();
        if (typeof item.online === 'boolean') online = item.online;
      }
    } else if (ev.event === 'dvc' || ev.event === '/dvc/data' || ev.event === '/dvc/state') {
      const extracted = extractHbproTelemetryFromObject(ev.data);
      if (extracted) {
        telemetry = extracted;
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

function mapHbproBrewStage(stageNum: unknown): UniholicBrewStatus | undefined {
  if (typeof stageNum !== 'number' || !Number.isFinite(stageNum)) return undefined;
  switch (stageNum) {
    case 0:
      return 'idle';
    case 1:
      return 'heating_strike';
    case 2:
      return 'wait_malt_add';
    case 3:
    case 4:
      return 'mashing';
    case 5:
      return 'wait_sparge';
    case 6:
      return 'heating_boil';
    case 7:
      return 'boiling';
    case 8:
      return 'whirlpool';
    case 9:
      return 'finished';
    default:
      return undefined;
  }
}

export function extractHbproTelemetryFromObject(data: unknown): ParsedControllerTelemetry | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const root = data as Record<string, unknown>;
  const st = (root.st || root.state || root) as Record<string, unknown>;
  if (!st || typeof st !== 'object') return null;

  let currentTempC: number | undefined;
  const rawTemp = st.temp ?? st.t ?? st.temperature;
  if (typeof rawTemp === 'number' && Number.isFinite(rawTemp)) {
    currentTempC = rawTemp;
  } else if (Array.isArray(rawTemp) && rawTemp.length > 0) {
    const first = rawTemp[0];
    if (typeof first === 'number' && Number.isFinite(first)) {
      currentTempC = first;
    } else if (first && typeof first === 'object' && typeof (first as Record<string, unknown>).v === 'number') {
      currentTempC = (first as Record<string, unknown>).v as number;
    }
  }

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

  const brew = (st.brew && typeof st.brew === 'object' ? st.brew : undefined) as
    | Record<string, unknown>
    | undefined;
  const status = mapHbproBrewStage(brew?.stage ?? st.s ?? st.stage);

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

  // В HTTPS веб-браузере (не Android APK) браузер блокирует HTTP к 01.hbpro.ru (Mixed Content) — идём через серверный прокси
  const shouldPreferProxy =
    !isAndroidNative() &&
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:';

  if (shouldPreferProxy) {
    const proxyRes = await queryHbproViaBackendProxy(host, mac, timeoutMs);
    if (proxyRes) return proxyRes;
  }

  // Прямой Engine.IO v3 polling handshake (Android APK / HTTP браузер)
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

  const pollRes = await hbproHttp(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
    method: 'GET',
    timeoutMs: Math.min(timeoutMs, 2500)
  });

  const parsed = parseHbproSocketFrames(pollRes.body);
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
