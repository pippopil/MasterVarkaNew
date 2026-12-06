/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

import { UniholicBrewStatus, UniholicHopTimer, UniholicPauseItem } from '../types/uniholic';
import { isAndroidNative, nativeLocalHttpRequest } from './nativeBridge';
import { parseBreweryAddress } from '../utils/breweryAddress';
import { probeAndSyncHbproDevice, sendHbproDeviceCommand } from './hbproClient';

export interface ParsedControllerTelemetry {
  currentTempC?: number;
  targetTempC?: number;
  heaterActive?: boolean;
  heaterPwmPercent?: number;
  pumpActive?: boolean;
  status?: UniholicBrewStatus;
  currentPauseName?: string;
  pauseRemainingSeconds?: number;
  firmware?: string;
  rawFieldsCount: number;
}

export interface TestedEndpointDiagnostic {
  path: string;
  statusCode?: number;
  ok: boolean;
  parsedTelemetry: boolean;
  snippet?: string;
  error?: string;
}

export interface BreweryLiveSyncResult {
  httpReachable: boolean;
  telemetryOk: boolean;
  pingMs?: number;
  protocol: 'json_http' | 'sse_http' | 'html_only' | 'none';
  detectedEndpoint?: string;
  telemetry?: ParsedControllerTelemetry;
  usedWifiNetwork?: boolean;
  failureReason?: 'timeout' | 'unreachable';
  error?: string;
  diagnostics: {
    baseUrl: string;
    testedEndpoints: TestedEndpointDiagnostic[];
    discoveredPaths: string[];
    discoveredWsPaths: string[];
    discoveredControlPaths: string[];
    scannedScripts: string[];
    rawRootSnippet?: string;
    timestamp: string;
  };
}

export type BreweryCommandType =
  | 'start'
  | 'pause'
  | 'stop'
  | 'next_stage'
  | 'heater'
  | 'pump'
  | 'load_recipe';

export interface BreweryCommandPayload {
  active?: boolean;
  pwmPercent?: number;
  targetTempC?: number;
  recipeName?: string;
  pauses?: UniholicPauseItem[];
  hops?: UniholicHopTimer[];
}

export interface BreweryCommandResult {
  accepted: boolean;
  endpoint?: string;
  statusCode?: number;
  responseSnippet?: string;
  rejectedReason?: 'html_fallback' | 'api_error' | 'http_error' | 'network_error';
  error?: string;
  telemetry?: ParsedControllerTelemetry;
}

interface HttpFetchResult {
  reachable: boolean;
  statusCode?: number;
  pingMs?: number;
  body: string;
  usedWifiNetwork?: boolean;
  failureReason?: 'timeout' | 'unreachable';
  error?: string;
}

async function performLocalHttp(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT';
    timeoutMs?: number;
    body?: string;
    contentType?: string;
  } = {}
): Promise<HttpFetchResult> {
  const timeoutMs = options.timeoutMs ?? 2500;

  // 1. Android APK: используем нативный Wi-Fi-привязанный HTTP-мост (возвращает реальное тело ответа без CORS!)
  if (isAndroidNative()) {
    const nativeRes = await nativeLocalHttpRequest(url, options);
    if (nativeRes) {
      return {
        reachable: nativeRes.success,
        statusCode: nativeRes.statusCode,
        pingMs: nativeRes.pingMs,
        body: nativeRes.body ?? '',
        usedWifiNetwork: nativeRes.usedWifiNetwork,
        failureReason: nativeRes.failureReason,
        error: nativeRes.error
      };
    }
  }

  // 2. Web / iOS: пробуем обычный CORS fetch (чтобы прочитать реальный JSON/HTML)
  const start = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers: Record<string, string> = {};
    if (options.body) {
      headers['Content-Type'] = options.contentType || 'application/json';
    }
    const res = await fetch(url, {
      method: options.method || 'GET',
      cache: 'no-cache',
      headers,
      body: options.body,
      signal: controller.signal
    });
    clearTimeout(timer);
    const body = await res.text().catch(() => '');
    return {
      reachable: true,
      statusCode: res.status,
      pingMs: Math.max(1, Math.round(performance.now() - start)),
      body
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        reachable: false,
        body: '',
        failureReason: 'timeout',
        error: 'Timeout'
      };
    }
    return {
      reachable: false,
      body: '',
      failureReason: 'unreachable',
      error: err instanceof Error ? err.message : 'Network error'
    };
  }
}

export function isHtmlDocument(rawText: string): boolean {
  const trimmed = rawText.trim().toLowerCase();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body') ||
    (trimmed.includes('<html') && trimmed.includes('</html>'))
  );
}

function isApiErrorPayload(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower === 'not found' ||
    lower === '404 not found' ||
    lower.startsWith('error:') ||
    lower.includes('unknown command') ||
    lower.includes('invalid command')
  ) {
    return trimmed.slice(0, 120);
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj.ok === false || obj.success === false || obj.accepted === false) {
        return typeof obj.error === 'string'
          ? obj.error
          : typeof obj.message === 'string'
          ? obj.message
          : 'Контроллер вернул ошибку';
      }
      if (typeof obj.error === 'string' && obj.error.trim().length > 0) {
        return obj.error.trim();
      }
    } catch {
      // ignore non-JSON
    }
  }
  return null;
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(',', '.');
    if (trimmed === '') return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function toBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === '1' || v === 'true' || v === 'on' || v === 'active' || v === 'yes') return true;
    if (v === '0' || v === 'false' || v === 'off' || v === 'inactive' || v === 'no') return false;
  }
  return undefined;
}

function mapRawStatus(raw: unknown): UniholicBrewStatus | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim().toLowerCase();
  if (!s) return undefined;
  if (s.includes('idle') || s.includes('stop') || s.includes('wait') || s === 'off' || s === 'ready') return 'idle';
  if (s.includes('pause')) return 'paused';
  if (s.includes('strike') || (s.includes('heat') && s.includes('water'))) return 'heating_strike';
  if (s.includes('malt')) return 'wait_malt_add';
  if (s.includes('mashout') || s.includes('mash_out')) return 'mash_out';
  if (s.includes('sparge')) return 'wait_sparge';
  if (s.includes('mash') || s.includes('run')) return 'mashing';
  if (s.includes('boil')) return 'boiling';
  if (s.includes('whirl') || s.includes('cool')) return 'whirlpool';
  if (s.includes('finish') || s.includes('done')) return 'finished';
  return undefined;
}

function flattenObject(obj: Record<string, unknown>, prefix = '', depth = 0): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (depth > 3) return result;
  for (const [key, val] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase();
    const fullKey = prefix ? `${prefix}.${lowerKey}` : lowerKey;
    result[lowerKey] = result[lowerKey] ?? val;
    result[fullKey] = val;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const nested = flattenObject(val as Record<string, unknown>, fullKey, depth + 1);
      for (const [nk, nv] of Object.entries(nested)) {
        if (result[nk] === undefined) {
          result[nk] = nv;
        }
      }
    }
  }
  return result;
}

function pickNumber(flat: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const val = toFiniteNumber(flat[key]);
    if (val !== undefined) return val;
  }
  return undefined;
}

function pickBoolean(flat: Record<string, unknown>, keys: string[]): boolean | undefined {
  for (const key of keys) {
    const val = toBoolean(flat[key]);
    if (val !== undefined) return val;
  }
  return undefined;
}

/**
 * Разбор реальной телеметрии из JSON, SSE-строки или key=value ответа
 * (поддержка Uniholic, BrewManiacEx, CraftBeerPi, Open ArdBir, ESP REST).
 * Корректно обрабатывает 0 / 0.0°C (никогда не заменяет 0 на дефолтное значение).
 */
export function parseControllerTelemetry(rawText: string): ParsedControllerTelemetry | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // Извлекаем JSON из SSE формата ("data: {...}") или чистого JSON
  let jsonCandidate = trimmed;
  if (trimmed.includes('data:')) {
    const dataLine = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('data:') && line.includes('{'));
    if (dataLine) {
      jsonCandidate = dataLine.replace(/^data:\s*/, '').trim();
    }
  }

  // Пропускаем HTML-документы
  if (isHtmlDocument(jsonCandidate)) {
    return null;
  }

  let parsedObj: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(jsonCandidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      parsedObj = parsed as Record<string, unknown>;
    }
  } catch {
    // Не JSON — проверяем key=value формат, например "temp=0.0;target=65;heater=0;pump=0"
    if (/[a-zA-Z_]+\s*=\s*[-0-9.]+/.test(trimmed) && !trimmed.includes('<body') && !trimmed.includes('<html')) {
      const kv: Record<string, unknown> = {};
      const regex = /([a-zA-Z0-9_]+)\s*=\s*([^;&,\r\n]+)/g;
      let match: RegExpExecArray | null = regex.exec(trimmed);
      while (match) {
        kv[match[1].toLowerCase()] = match[2].trim();
        match = regex.exec(trimmed);
      }
      if (Object.keys(kv).length > 0) {
        parsedObj = kv;
      }
    }
  }

  if (!parsedObj) return null;

  const flat = flattenObject(parsedObj);

  const currentTempC = pickNumber(flat, [
    'current_temp',
    'currenttemp',
    'current_temp_c',
    'temp',
    'temperature',
    'tempc',
    'temp_c',
    't',
    't1',
    't0',
    'temp1',
    'temp0',
    'ct',
    'rt',
    'pv',
    'curtemp',
    'cur_temp',
    'ds18b20',
    'ds18b20_1',
    'temperatures.ds18b20_1',
    'sensor_temp',
    'wort_temp',
    'mash_temp',
    'kettle_temp'
  ]);

  const targetTempC = pickNumber(flat, [
    'target_temp',
    'targettemp',
    'target_temp_c',
    'target',
    'setpoint',
    'set_temp',
    'settemp',
    'sp',
    'st',
    'tt',
    'sv'
  ]);

  const pwmRaw = pickNumber(flat, [
    'heater_pwm',
    'heaterpwm',
    'pwm_heater_val',
    'pwm',
    'power',
    'heater_power',
    'pwr',
    'output',
    'ten_pwm',
    'heat_power'
  ]);

  // Нормализация ШИМ: если контроллер шлёт 0..255 (ESP8266/Arduino), приводим к 0..100%
  const heaterPwmPercent =
    pwmRaw !== undefined
      ? pwmRaw > 100
        ? Math.min(100, Math.round((pwmRaw / 255) * 100))
        : Math.max(0, Math.round(pwmRaw))
      : undefined;

  const heaterFlag = pickBoolean(flat, [
    'heater',
    'heater_active',
    'heater_on',
    'heater1',
    'ssr',
    'heat',
    'h',
    'ht',
    'ten',
    'ten1'
  ]);
  const heaterActive =
    heaterFlag !== undefined
      ? heaterFlag
      : heaterPwmPercent !== undefined
      ? heaterPwmPercent > 0
      : undefined;

  const pumpActive = pickBoolean(flat, [
    'pump',
    'pump_active',
    'pump_on',
    'pump1',
    'p',
    'pmp',
    'recirc',
    'nasos'
  ]);

  const pauseRemainingSeconds = pickNumber(flat, [
    'timer_sec',
    'time_left',
    'remaining',
    'remaining_sec',
    'pause_remaining',
    'tr',
    'timer'
  ]);

  const status = mapRawStatus(flat['state'] ?? flat['status'] ?? flat['mode'] ?? flat['stage']);
  const currentPauseName =
    typeof flat['step'] === 'string'
      ? flat['step']
      : typeof flat['stage_name'] === 'string'
      ? flat['stage_name']
      : typeof flat['pause_name'] === 'string'
      ? flat['pause_name']
      : undefined;

  const firmware =
    typeof flat['firmware'] === 'string'
      ? flat['firmware']
      : typeof flat['fw'] === 'string'
      ? flat['fw']
      : typeof flat['version'] === 'string'
      ? flat['version']
      : undefined;

  let rawFieldsCount = 0;
  if (currentTempC !== undefined) rawFieldsCount++;
  if (targetTempC !== undefined) rawFieldsCount++;
  if (heaterActive !== undefined) rawFieldsCount++;
  if (pumpActive !== undefined) rawFieldsCount++;
  if (pauseRemainingSeconds !== undefined) rawFieldsCount++;
  if (status !== undefined) rawFieldsCount++;

  if (rawFieldsCount === 0) return null;

  return {
    currentTempC: currentTempC !== undefined ? Number(currentTempC.toFixed(1)) : undefined,
    targetTempC: targetTempC !== undefined ? Number(targetTempC.toFixed(1)) : undefined,
    heaterActive,
    heaterPwmPercent,
    pumpActive,
    status,
    currentPauseName,
    pauseRemainingSeconds:
      pauseRemainingSeconds !== undefined ? Math.max(0, Math.round(pauseRemainingSeconds)) : undefined,
    firmware,
    rawFieldsCount
  };
}

/**
 * Извлечение путей к локальным JS-скриптам контроллера из HTML (<script src="...">)
 */
export function extractScriptSourcesFromHtml(html: string): string[] {
  if (!html) return [];
  const found = new Set<string>();
  const regex = /<script[^>]+src\s*=\s*['"]([^'"]+)['"]/gi;
  let match: RegExpExecArray | null = regex.exec(html);
  while (match) {
    const raw = match[1]?.trim();
    if (
      raw &&
      !raw.startsWith('http://') &&
      !raw.startsWith('https://') &&
      !raw.startsWith('//') &&
      raw.length <= 120
    ) {
      const normalized = raw.startsWith('/') ? raw : `/${raw.replace(/^\.\//, '')}`;
      found.add(normalized);
    }
    match = regex.exec(html);
  }
  return Array.from(found).slice(0, 3);
}

/**
 * Поиск потенциальных HTTP / SSE / WebSocket эндпоинтов внутри HTML или JS контроллера
 */
export function extractDiscoveredPathsFromHtml(source: string): string[] {
  if (!source) return [];
  const found = new Set<string>();

  const patterns = [
    /(?:fetch|getJSON|ajax|axios\.(?:get|post))\s*\(\s*['"`]([^'"`\s]+)['"`]/gi,
    /\.open\s*\(\s*['"`](?:GET|POST|PUT)['"`]\s*,\s*['"`]([^'"`\s]+)['"`]/gi,
    /new\s+WebSocket\s*\(\s*['"`]([^'"`\s]+)['"`]/gi,
    /new\s+EventSource\s*\(\s*['"`]([^'"`\s]+)['"`]/gi,
    /['"`](\/(?:api\/[a-zA-Z0-9_/-]+|[a-zA-Z0-9_-]+\.(?:php|json)|status|state|data|sensors|control|cmd|ws|websocket|events|sse|telemetry|lcd|config|settings|temp|live|values|info|get[a-zA-Z0-9_-]*|set[a-zA-Z0-9_-]*))['"`]/gi
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null = regex.exec(source);
    while (match) {
      const candidate = match[1]?.trim();
      if (
        candidate &&
        candidate.length <= 100 &&
        !candidate.endsWith('.css') &&
        !candidate.endsWith('.png') &&
        !candidate.endsWith('.jpg') &&
        !candidate.endsWith('.svg') &&
        !candidate.endsWith('.ico') &&
        !candidate.endsWith('.woff') &&
        !candidate.endsWith('.woff2') &&
        !candidate.endsWith('.js')
      ) {
        found.add(candidate);
      }
      match = regex.exec(source);
    }
  }

  return Array.from(found).slice(0, 20);
}

/**
 * Извлечение WebSocket URL/путей (включая шаблон `ws://${location.hostname}:81/ws`)
 */
export function extractWebSocketUrlsFromSource(
  source: string,
  cleanHost: string,
  defaultPort: number
): string[] {
  if (!source) return [];
  const found = new Set<string>();

  // 1. Прямые строки new WebSocket("ws://...") или new WebSocket("/ws")
  const wsRegex = /new\s+WebSocket\s*\(\s*['"`]([^'"`]+)['"`]/gi;
  let match: RegExpExecArray | null = wsRegex.exec(source);
  while (match) {
    const raw = match[1]?.trim();
    if (raw) {
      if (raw.startsWith('ws://') || raw.startsWith('wss://')) {
        // Подставляем реальный cleanHost, если внутри шаблон ${location.hostname} / ${window.location.host}
        const resolved = raw
          .replace(/\$\{[^}]*hostname[^}]*\}/gi, cleanHost)
          .replace(/\$\{[^}]*host[^}]*\}/gi, `${cleanHost}:${defaultPort}`);
        if (!resolved.includes('${')) {
          found.add(resolved);
        }
      } else if (raw.startsWith('/')) {
        found.add(`ws://${cleanHost}:${defaultPort}${raw}`);
      }
    }
    match = wsRegex.exec(source);
  }

  // 2. Явные пути вида "/ws" или "/websocket"
  if (/['"`]\/websocket['"`]/i.test(source)) {
    found.add(`ws://${cleanHost}:${defaultPort}/websocket`);
  }
  if (/['"`]\/ws['"`]/i.test(source)) {
    found.add(`ws://${cleanHost}:${defaultPort}/ws`);
  }
  if (/:81\b/.test(source) && /WebSocket/i.test(source)) {
    found.add(`ws://${cleanHost}:81/`);
  }

  return Array.from(found).slice(0, 6);
}

const DEFAULT_TELEMETRY_PATHS = [
  '/status',
  '/api/status',
  '/api/telemetry',
  '/api/data',
  '/data',
  '/state',
  '/sensors',
  '/api/sensors',
  '/json',
  '/status.php',
  '/getparams',
  '/get_status',
  '/temp',
  '/live',
  '/info',
  '/events'
];

/**
 * Поиск рабочего эндпоинта и чтение реальной телеметрии с Wi-Fi контроллера пивоварни.
 * В отличие от простого ping, честно различает:
 * 1) httpReachable + telemetryOk (реальные данные получены с датчика)
 * 2) httpReachable + !telemetryOk (Wi-Fi и веб-интерфейс есть, но API прошивки не распознан)
 * 3) !httpReachable (контроллер недоступен по Wi-Fi)
 */
export async function discoverAndReadBreweryTelemetry(
  ip: string,
  port: number = 80,
  preferredEndpoint?: string,
  timeoutMs = 2500,
  modelStatusPath?: string
): Promise<BreweryLiveSyncResult> {
  const timestamp = new Date().toISOString();
  const parsedAddr = parseBreweryAddress(ip, port);

  // Специализированная ветка для облачного портала Uniholic / HBPro (например http://01.hbpro.ru/device/F4CFA2F60274/)
  if (parsedAddr.valid && parsedAddr.isHbproCloud) {
    const hbproRes = await probeAndSyncHbproDevice(parsedAddr.fullUrl, Math.max(timeoutMs, 3500));
    const hasTelemetry = Boolean(hbproRes.telemetry);
    return {
      httpReachable: hbproRes.reachable,
      telemetryOk: hbproRes.reachable && hbproRes.deviceOnline && hasTelemetry,
      pingMs: hbproRes.pingMs,
      protocol: hasTelemetry ? 'json_http' : hbproRes.reachable ? 'html_only' : 'none',
      detectedEndpoint: hbproRes.mac ? `hbpro:${hbproRes.mac}` : 'hbpro:portal',
      telemetry: hbproRes.telemetry,
      failureReason: hbproRes.reachable ? undefined : 'unreachable',
      error: hbproRes.error || (hbproRes.reachable && !hasTelemetry
        ? 'Портал HBPro (01.hbpro.ru) на связи! Откройте вкладку «Веб-пульт автоматики» для полного управления блоком как в браузере.'
        : undefined),
      diagnostics: {
        baseUrl: parsedAddr.fullUrl,
        testedEndpoints: [
          {
            path: parsedAddr.basePath,
            statusCode: hbproRes.reachable ? 200 : undefined,
            ok: hbproRes.reachable,
            parsedTelemetry: hasTelemetry,
            snippet: hbproRes.mac
              ? `HBPro ${hbproRes.host} | MAC=${hbproRes.mac} | online=${hbproRes.deviceOnline}${hbproRes.viaProxy ? ' (proxy)' : ''}`
              : `HBPro ${hbproRes.host} | reachable=${hbproRes.reachable}`,
            error: hbproRes.error
          }
        ],
        discoveredPaths: ['/socket.io/?EIO=3&transport=polling'],
        discoveredWsPaths: [`ws://${parsedAddr.host}/socket.io/?EIO=3&transport=websocket`],
        discoveredControlPaths: hbproRes.mac ? [`hbpro:${hbproRes.mac}`] : [],
        scannedScripts: ['/js/dvc.min.js'],
        timestamp
      }
    };
  }

  const cleanHost = parsedAddr.valid
    ? parsedAddr.host
    : ip.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const resolvedPort = parsedAddr.valid ? parsedAddr.port : port;
  const baseUrl = `http://${cleanHost}:${resolvedPort}`;

  const testedEndpoints: TestedEndpointDiagnostic[] = [];
  let discoveredPaths: string[] = [];
  let discoveredWsPaths: string[] = [];
  let discoveredControlPaths: string[] = [];
  const scannedScripts: string[] = [];
  let rawRootSnippet: string | undefined;
  let anyReachable = false;
  let lastPingMs: number | undefined;
  let usedWifiNetwork: boolean | undefined;
  let lastFailureReason: 'timeout' | 'unreachable' | undefined;
  let lastError: string | undefined;

  // Быстрый путь: если эндпоинт уже известен из предыдущего опроса, опрашиваем сначала только его
  if (preferredEndpoint) {
    const res = await performLocalHttp(`${baseUrl}${preferredEndpoint}`, {
      method: 'GET',
      timeoutMs
    });
    usedWifiNetwork = res.usedWifiNetwork;
    if (res.reachable) {
      anyReachable = true;
      lastPingMs = res.pingMs;
      const parsed = parseControllerTelemetry(res.body);
      testedEndpoints.push({
        path: preferredEndpoint,
        statusCode: res.statusCode,
        ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
        parsedTelemetry: Boolean(parsed),
        snippet: res.body.slice(0, 180)
      });
      if (parsed) {
        return {
          httpReachable: true,
          telemetryOk: true,
          pingMs: res.pingMs,
          protocol: res.body.includes('data:') ? 'sse_http' : 'json_http',
          detectedEndpoint: preferredEndpoint,
          telemetry: parsed,
          usedWifiNetwork,
          diagnostics: {
            baseUrl,
            testedEndpoints,
            discoveredPaths,
            discoveredWsPaths,
            discoveredControlPaths,
            scannedScripts,
            timestamp
          }
        };
      }
    } else {
      lastFailureReason = res.failureReason;
      lastError = res.error;
    }
  }

  // Полное автообнаружение: проверяем корень '/' и анализируем HTML + подключённые локальные JS-скрипты
  const rootRes = await performLocalHttp(`${baseUrl}/`, { method: 'GET', timeoutMs });
  usedWifiNetwork = rootRes.usedWifiNetwork ?? usedWifiNetwork;
  if (rootRes.reachable) {
    anyReachable = true;
    lastPingMs = rootRes.pingMs;
    rawRootSnippet = rootRes.body.slice(0, 600);
    const rootParsed = parseControllerTelemetry(rootRes.body);
    testedEndpoints.push({
      path: '/',
      statusCode: rootRes.statusCode,
      ok: (rootRes.statusCode ?? 0) >= 200 && (rootRes.statusCode ?? 0) < 300,
      parsedTelemetry: Boolean(rootParsed),
      snippet: rootRes.body.slice(0, 180)
    });

    if (rootParsed) {
      return {
        httpReachable: true,
        telemetryOk: true,
        pingMs: rootRes.pingMs,
        protocol: 'json_http',
        detectedEndpoint: '/',
        telemetry: rootParsed,
        usedWifiNetwork,
        diagnostics: {
          baseUrl,
          testedEndpoints,
          discoveredPaths,
          discoveredWsPaths,
          discoveredControlPaths,
          scannedScripts,
          rawRootSnippet,
          timestamp
        }
      };
    }

    const pathSet = new Set<string>(extractDiscoveredPathsFromHtml(rootRes.body));
    const wsSet = new Set<string>(extractWebSocketUrlsFromSource(rootRes.body, cleanHost, port));

    // Сканируем до 3 локальных JS-скриптов (<script src="/app.js">), где обычно описаны fetch/WebSocket вызовы
    const scripts = extractScriptSourcesFromHtml(rootRes.body);
    for (const scriptPath of scripts) {
      const jsRes = await performLocalHttp(`${baseUrl}${scriptPath}`, {
        method: 'GET',
        timeoutMs: Math.min(timeoutMs, 1500)
      });
      if (jsRes.reachable && (jsRes.statusCode ?? 0) >= 200 && (jsRes.statusCode ?? 0) < 300 && jsRes.body) {
        scannedScripts.push(scriptPath);
        for (const p of extractDiscoveredPathsFromHtml(jsRes.body)) {
          pathSet.add(p);
        }
        for (const ws of extractWebSocketUrlsFromSource(jsRes.body, cleanHost, port)) {
          wsSet.add(ws);
        }
      }
    }

    discoveredPaths = Array.from(pathSet);
    discoveredWsPaths = Array.from(wsSet);
    discoveredControlPaths = discoveredPaths.filter(
      (p) =>
        p.startsWith('/') &&
        /(control|cmd|command|set|button|action|start|stop|heater|pump|recipe)/i.test(p)
    );
  } else {
    lastFailureReason = rootRes.failureReason;
    lastError = rootRes.error;
    testedEndpoints.push({
      path: '/',
      ok: false,
      parsedTelemetry: false,
      error: rootRes.error
    });
  }

  // Если корень вообще не ответил (таймаут/недоступен), проверяем только эндпоинт модели или /status и выходим быстро
  const quickFallbackPath = modelStatusPath && modelStatusPath !== '/' ? modelStatusPath : '/status';
  const candidatePaths = anyReachable
    ? Array.from(
        new Set([
          ...(modelStatusPath && modelStatusPath.startsWith('/') && modelStatusPath !== '/' ? [modelStatusPath] : []),
          ...discoveredPaths.filter((p) => p.startsWith('/') && !p.includes('ws')),
          ...DEFAULT_TELEMETRY_PATHS
        ])
      ).filter((p) => p !== preferredEndpoint && p !== '/')
    : [quickFallbackPath];

  for (const path of candidatePaths) {
    const res = await performLocalHttp(`${baseUrl}${path}`, {
      method: 'GET',
      timeoutMs: Math.min(timeoutMs, 1500)
    });
    usedWifiNetwork = res.usedWifiNetwork ?? usedWifiNetwork;

    if (!res.reachable) {
      testedEndpoints.push({
        path,
        ok: false,
        parsedTelemetry: false,
        error: res.error
      });
      continue;
    }

    anyReachable = true;
    lastPingMs = res.pingMs ?? lastPingMs;
    const parsed = parseControllerTelemetry(res.body);
    const isHttpOk = (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300;

    testedEndpoints.push({
      path,
      statusCode: res.statusCode,
      ok: isHttpOk,
      parsedTelemetry: Boolean(parsed),
      snippet: res.body.slice(0, 180)
    });

    if (parsed) {
      return {
        httpReachable: true,
        telemetryOk: true,
        pingMs: lastPingMs,
        protocol: res.body.includes('data:') ? 'sse_http' : 'json_http',
        detectedEndpoint: path,
        telemetry: parsed,
        usedWifiNetwork,
        diagnostics: {
          baseUrl,
          testedEndpoints,
          discoveredPaths,
          discoveredWsPaths,
          discoveredControlPaths,
          scannedScripts,
          rawRootSnippet,
          timestamp
        }
      };
    }
  }

  return {
    httpReachable: anyReachable,
    telemetryOk: false,
    pingMs: lastPingMs,
    protocol: anyReachable ? 'html_only' : 'none',
    usedWifiNetwork,
    failureReason: anyReachable ? undefined : lastFailureReason || 'unreachable',
    error: anyReachable
      ? 'Контроллер отвечает по HTTP, но формат телеметрии этой прошивки не распознан автоматически.'
      : lastError || `Контроллер ${cleanHost}:${port} не отвечает по Wi-Fi.`,
    diagnostics: {
      baseUrl,
      testedEndpoints,
      discoveredPaths,
      discoveredWsPaths,
      discoveredControlPaths,
      scannedScripts,
      rawRootSnippet,
      timestamp
    }
  };
}

/**
 * Отправка реальной управляющей команды на Wi-Fi контроллер пивоварни.
 * Честно возвращает accepted=true ТОЛЬКО если контроллер вернул HTTP 200..299
 * И ответ НЕ является HTML-заглушкой (captive portal / index.html) и НЕ содержит ошибку API.
 */
export async function sendBreweryCommand(
  ip: string,
  port: number,
  command: BreweryCommandType,
  payload: BreweryCommandPayload = {},
  preferredControlEndpoint?: string,
  discoveredControlPaths: string[] = []
): Promise<BreweryCommandResult> {
  // Облачные устройства HBPro (01.hbpro.ru/device/<MAC>/) управляются по протоколу Socket.IO Engine.IO v3
  const parsedAddress = parseBreweryAddress(ip, port);
  if (parsedAddress.valid && parsedAddress.isHbproCloud) {
    return sendHbproDeviceCommand(parsedAddress.fullUrl, command, payload);
  }

  const cleanHost = ip.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const baseUrl = `http://${cleanHost}:${port}`;

  const jsonBody = JSON.stringify({
    command,
    action: command,
    ...payload,
    ...(command === 'heater'
      ? { heater: payload.active ? 'on' : 'off', pwm: payload.pwmPercent ?? (payload.active ? 100 : 0) }
      : {}),
    ...(command === 'pump' ? { pump: payload.active ? 'on' : 'off' } : {})
  });

  const attempts: Array<{ path: string; method: 'POST' | 'GET'; body?: string }> = [];
  const seenKeys = new Set<string>();
  const addAttempt = (attempt: { path: string; method: 'POST' | 'GET'; body?: string }) => {
    const key = `${attempt.method}:${attempt.path}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      attempts.push(attempt);
    }
  };

  if (preferredControlEndpoint) {
    addAttempt({ path: preferredControlEndpoint, method: 'POST', body: jsonBody });
  }

  for (const p of discoveredControlPaths) {
    if (p.startsWith('/')) {
      addAttempt({ path: p, method: 'POST', body: jsonBody });
    }
  }

  if (command === 'load_recipe') {
    addAttempt({ path: '/api/recipe', method: 'POST', body: jsonBody });
    addAttempt({ path: '/recipe', method: 'POST', body: jsonBody });
    addAttempt({ path: '/automation.php', method: 'POST', body: jsonBody });
  } else {
    addAttempt({ path: '/api/control', method: 'POST', body: jsonBody });
    addAttempt({ path: '/control', method: 'POST', body: jsonBody });
    addAttempt({ path: '/cmd', method: 'POST', body: jsonBody });

    // BrewManiacEx / классические GET-команды
    if (command === 'start') {
      addAttempt({ path: '/button.php?code=start', method: 'GET' });
    } else if (command === 'stop') {
      addAttempt({ path: '/button.php?code=stop', method: 'GET' });
    } else if (command === 'heater') {
      addAttempt({ path: `/control?heater=${payload.active ? 1 : 0}`, method: 'GET' });
    } else if (command === 'pump') {
      addAttempt({ path: `/control?pump=${payload.active ? 1 : 0}`, method: 'GET' });
    }
  }

  let lastStatusCode: number | undefined;
  let lastError: string | undefined;
  let lastRejectedReason: BreweryCommandResult['rejectedReason'];
  let sawHtmlFallback = false;

  for (const attempt of attempts) {
    const res = await performLocalHttp(`${baseUrl}${attempt.path}`, {
      method: attempt.method,
      body: attempt.body,
      timeoutMs: 2200
    });

    if (res.reachable) {
      lastStatusCode = res.statusCode;
      if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
        // Защита от ложного срабатывания на captive portal / SPA catch-all HTML (HTTP 200 + <html>)
        if (isHtmlDocument(res.body)) {
          sawHtmlFallback = true;
          lastRejectedReason = 'html_fallback';
          lastError = `Эндпоинт ${attempt.path} вернул HTML-страницу вместо подтверждения команды (прошивка не поддерживает этот API-маршрут)`;
          continue;
        }

        const apiErr = isApiErrorPayload(res.body);
        if (apiErr) {
          lastRejectedReason = 'api_error';
          lastError = `Контроллер отклонил команду на ${attempt.path}: ${apiErr}`;
          continue;
        }

        return {
          accepted: true,
          endpoint: attempt.path,
          statusCode: res.statusCode,
          responseSnippet: res.body.slice(0, 160)
        };
      }
      lastRejectedReason = 'http_error';
      lastError = `HTTP ${res.statusCode ?? 'err'} на ${attempt.path}`;
    } else {
      lastRejectedReason = 'network_error';
      lastError = res.error || `Нет ответа от ${attempt.path}`;
    }
  }

  return {
    accepted: false,
    statusCode: lastStatusCode,
    rejectedReason: sawHtmlFallback ? 'html_fallback' : lastRejectedReason || 'network_error',
    error: sawHtmlFallback
      ? 'Автоматика вернула обычную HTML-страницу вместо API-подтверждения. Эта прошивка использует собственный протокол — управляйте через вкладку «Веб-пульт автоматики» или пришлите лог диагностики.'
      : lastError || 'Контроллер не принял команду через стандартные REST-эндпоинты'
  };
}
