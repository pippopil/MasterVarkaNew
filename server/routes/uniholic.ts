/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Router } from 'express';
import {
  buildHbproWireCommands,
  DEFAULT_HBPRO_PINS,
  encodeEngineIoTextPacket,
  HbproPinConfig
} from '../../src/utils/hbproProtocol.js';

export const uniholicRouter = Router();

// Активное состояние варки в памяти сервера (синхронизируется с блоком или эмулятором)
let activeBrewSession: {
  recipeName: string;
  recipeId: string;
  targetIp: string;
  isBrewing: boolean;
  status: string;
  currentTemp: number;
  targetTemp: number;
  lastUpdated: string;
} | null = null;

function isValidLocalDeviceIp(ipStr: string): boolean {
  if (!ipStr || typeof ipStr !== 'string') return false;
  const clean = ipStr.trim().toLowerCase();
  if (
    clean.includes('169.254') ||
    clean.includes('metadata') ||
    clean.includes('localhost') ||
    clean.includes('127.0.0') ||
    clean.includes('0.0.0.0') ||
    clean.includes('::') ||
    clean.includes('@') ||
    clean.includes('/') ||
    clean.includes('\\') ||
    clean.startsWith('http:') ||
    clean.startsWith('https:')
  ) {
    return false;
  }
  const match = clean.match(/^([a-z0-9.-]+)(?::(\d{1,5}))?$/);
  if (!match) return false;
  const hostPart = match[1];
  const portPart = match[2];
  if (portPart !== undefined) {
    const port = Number(portPart);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  if (hostPart.endsWith('.local') && /^[a-z0-9][a-z0-9.-]*\.local$/.test(hostPart)) {
    return true;
  }
  const octets = hostPart.split('.');
  if (octets.length !== 4 || octets.some((o) => !/^\d{1,3}$/.test(o))) return false;
  const [a, b, c, d] = octets.map(Number);
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

const HBPRO_ALLOWED_HOST_RE = /^(?:[a-z0-9-]+\.)?hbpro\.ru$/i;
const HBPRO_MAC_RE = /^[0-9A-F]{12}$/i;

function mapHbproStageServer(stageNum: unknown, isPaused?: unknown): string | undefined {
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

function parseHbproFramesServer(
  rawPayload: string,
  initialPins: HbproPinConfig = DEFAULT_HBPRO_PINS
): {
  online?: boolean;
  hasCfg: boolean;
  pinConfig: HbproPinConfig;
  telemetry?: {
    currentTempC?: number;
    pumpActive?: boolean;
    heaterActive?: boolean;
    heaterPwmPercent?: number;
    status?: string;
    rawFieldsCount: number;
  };
} {
  const events: Array<{ event: string; data: unknown }> = [];

  let idx = 0;
  while (idx < rawPayload.length) {
    const marker = rawPayload.indexOf('42[', idx);
    if (marker === -1) break;
    const startArr = marker + 2;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let endArr = -1;
    for (let i = startArr; i < rawPayload.length; i++) {
      const ch = rawPayload[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else {
        if (ch === '"') inString = true;
        else if (ch === '[' || ch === '{') depth++;
        else if (ch === ']' || ch === '}') {
          depth--;
          if (depth === 0) {
            endArr = i;
            break;
          }
        }
      }
    }
    if (endArr === -1) break;
    try {
      const parsed = JSON.parse(rawPayload.slice(startArr, endArr + 1)) as unknown[];
      if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
        events.push({ event: parsed[0], data: parsed[1] });
      }
    } catch {
      // ignore malformed frames
    }
    idx = endArr + 1;
  }

  let online: boolean | undefined;
  let hasCfg = false;
  let pumpPin = initialPins.pumpPin;
  let heatPin = initialPins.heatPin;
  let valvePin = initialPins.valvePin;
  let telemetry:
    | {
        currentTempC?: number;
        pumpActive?: boolean;
        heaterActive?: boolean;
        heaterPwmPercent?: number;
        status?: string;
        rawFieldsCount: number;
      }
    | undefined;

  // Первый проход: извлекаем распиновку из cfg
  for (const ev of events) {
    if (ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data)) {
      const root = ev.data as Record<string, unknown>;
      const po = (root.cfg as Record<string, unknown> | undefined)?.po as Record<string, unknown> | undefined;
      if (po && typeof po === 'object') {
        hasCfg = true;
        const pNum = (po.pump as Record<string, unknown> | undefined)?.number;
        const hNum = (po.heat as Record<string, unknown> | undefined)?.number;
        const vNum = (po.valve as Record<string, unknown> | undefined)?.number;
        if (typeof pNum === 'number' && Number.isInteger(pNum) && pNum >= 0) pumpPin = pNum;
        if (typeof hNum === 'number' && Number.isInteger(hNum) && hNum >= 0) heatPin = hNum;
        if (typeof vNum === 'number' && Number.isInteger(vNum) && vNum >= 0) valvePin = vNum;
      }
    }
  }

  for (const ev of events) {
    if (ev.event === '/dvc/online' && Array.isArray(ev.data)) {
      const first = ev.data[0] as Record<string, unknown> | undefined;
      if (first && typeof first.online === 'boolean') {
        online = first.online;
      }
    } else if (
      (ev.event === 'm' || ev.event === 'dvc' || ev.event === '/dvc/data' || ev.event === '/dvc/state') &&
      ev.data &&
      typeof ev.data === 'object' &&
      !Array.isArray(ev.data)
    ) {
      const root = ev.data as Record<string, unknown>;
      if (root.cfg && !root.st && !root.state && !root.po) continue;
      const st = (root.st || root.state || root) as Record<string, unknown>;

      let currentTempC: number | undefined;
      const rawTemp = st.temp ?? st.t;
      if (typeof rawTemp === 'number' && Number.isFinite(rawTemp)) {
        currentTempC = Number(rawTemp.toFixed(1));
      } else if (Array.isArray(rawTemp)) {
        if (rawTemp.length === 0) {
          currentTempC = 0;
        } else {
          for (const item of rawTemp) {
            if (typeof item === 'number' && Number.isFinite(item)) {
              currentTempC = Number(item.toFixed(1));
              break;
            }
            if (item && typeof item === 'object') {
              const rec = item as Record<string, unknown>;
              const num = rec.t ?? rec.temp ?? rec.val ?? rec.value ?? rec.v ?? rec.c;
              if (typeof num === 'number' && Number.isFinite(num)) {
                currentTempC = Number(num.toFixed(1));
                break;
              }
            }
          }
          if (currentTempC === undefined) currentTempC = 0;
        }
      }

      const rawPump = st.pump_on ?? st.pump ?? st.p;
      let pumpActive =
        typeof rawPump === 'boolean' ? rawPump : typeof rawPump === 'number' ? rawPump > 0 : undefined;
      const rawHeat = st.heat_on ?? st.heat ?? st.h;
      let heaterActive =
        typeof rawHeat === 'boolean' ? rawHeat : typeof rawHeat === 'number' ? rawHeat > 0 : undefined;
      let heaterPwmPercent =
        typeof rawHeat === 'number'
          ? rawHeat > 1
            ? Math.min(100, Math.round(rawHeat))
            : rawHeat > 0
            ? 100
            : 0
          : typeof rawHeat === 'boolean'
          ? rawHeat
            ? 100
            : 0
          : undefined;

      if (Array.isArray(st.po)) {
        const pumpOut = st.po[pumpPin] as Record<string, unknown> | undefined;
        const heatOut = st.po[heatPin] as Record<string, unknown> | undefined;
        if (pumpActive === undefined && pumpOut && typeof pumpOut === 'object' && 'isOn' in pumpOut) {
          pumpActive = Boolean(pumpOut.isOn);
        }
        if (heaterActive === undefined && heatOut && typeof heatOut === 'object' && 'isOn' in heatOut) {
          heaterActive = Boolean(heatOut.isOn) || Boolean(st.bresenhamIsOn);
          heaterPwmPercent = heaterActive ? 100 : 0;
        }
      }

      if (heaterActive === undefined && typeof st.bresenhamIsOn === 'number') {
        heaterActive = st.bresenhamIsOn > 0;
        heaterPwmPercent = heaterActive ? 100 : 0;
      }

      const brew = st.brew && typeof st.brew === 'object' ? (st.brew as Record<string, unknown>) : undefined;
      const status = mapHbproStageServer(brew?.stage ?? st.Stage ?? st.stage ?? st.s, st.brewbeer_paused);

      let count = 0;
      if (currentTempC !== undefined) count++;
      if (pumpActive !== undefined) count++;
      if (heaterActive !== undefined) count++;
      if (status !== undefined) count++;
      if (count > 0) {
        telemetry = telemetry
          ? {
              currentTempC: currentTempC ?? telemetry.currentTempC,
              pumpActive: pumpActive ?? telemetry.pumpActive,
              heaterActive: heaterActive ?? telemetry.heaterActive,
              heaterPwmPercent: heaterPwmPercent ?? telemetry.heaterPwmPercent,
              status: status ?? telemetry.status,
              rawFieldsCount: Math.max(telemetry.rawFieldsCount, count)
            }
          : { currentTempC, pumpActive, heaterActive, heaterPwmPercent, status, rawFieldsCount: count };
        if (online === undefined) online = true;
      }
    }
  }

  return {
    online,
    hasCfg,
    pinConfig: { pumpPin, heatPin, valvePin },
    telemetry
  };
}

/**
 * Безопасный прокси проверки статуса и телеметрии Uniholic через облако HBPro (01.hbpro.ru).
 * Разрешены строго домены *.hbpro.ru и валидный 12-символьный hex MAC.
 */
uniholicRouter.get('/hbpro/status', async (req, res) => {
  const rawHost = String(req.query.host || '01.hbpro.ru').trim().toLowerCase();
  const rawMac = String(req.query.mac || '')
    .trim()
    .replace(/[:-]/g, '')
    .toUpperCase();

  if (!HBPRO_ALLOWED_HOST_RE.test(rawHost)) {
    return res.status(400).json({
      reachable: false,
      deviceOnline: false,
      error: 'Разрешены только официальные серверы HBPro (*.hbpro.ru)'
    });
  }

  if (rawMac && !HBPRO_MAC_RE.test(rawMac)) {
    return res.status(400).json({
      reachable: false,
      deviceOnline: false,
      error: 'Некорректный MAC-адрес устройства (ожидается 12 hex-символов)'
    });
  }

  const startMs = Date.now();
  const base = `http://${rawHost}/socket.io/?EIO=3&transport=polling`;

  try {
    const c1 = new AbortController();
    const t1 = setTimeout(() => c1.abort(), 3000);
    const openRes = await fetch(`${base}&t=${Date.now()}`, { signal: c1.signal, redirect: 'manual' });
    clearTimeout(t1);
    const openText = (await openRes.text()).slice(0, 4096);
    const sessionCookie = openRes.headers.get('set-cookie')?.split(';')[0] || '';

    if (!openRes.ok) {
      return res.json({
        reachable: false,
        deviceOnline: false,
        host: rawHost,
        mac: rawMac || undefined,
        error: `Сервер ${rawHost} вернул HTTP ${openRes.status}`
      });
    }

    const sidMatch = openText.match(/"sid":"([^"]+)"/);
    if (!sidMatch || !rawMac) {
      return res.json({
        reachable: true,
        deviceOnline: false,
        host: rawHost,
        mac: rawMac || undefined,
        pingMs: Math.max(1, Date.now() - startMs),
        error: rawMac
          ? 'Сервер HBPro ответил, но не открыл Socket.IO сессию.'
          : 'Портал HBPro (01.hbpro.ru) доступен. Вставьте полную QR-ссылку с MAC устройства (например http://01.hbpro.ru/device/F4CFA2F60274/) или откройте «Веб-пульт автоматики».'
      });
    }

    const sid = sidMatch[1];
    const enc = (p: string) => `${p.length}:${p}`;
    const batch =
      enc(`42["/dvc/mac",{"mac":"${rawMac}","h":false}]`) +
      enc(`42["/dvc/online",["${rawMac}"]]`) +
      enc(`42["dvc",{"mac":"${rawMac}","c":{"t":199}}]`);

    const postHeaders: Record<string, string> = { 'Content-Type': 'text/plain;charset=UTF-8' };
    const getHeaders: Record<string, string> = {};
    if (sessionCookie) {
      postHeaders.Cookie = sessionCookie;
      getHeaders.Cookie = sessionCookie;
    }

    const c2 = new AbortController();
    const t2 = setTimeout(() => c2.abort(), 2500);
    await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
      method: 'POST',
      headers: postHeaders,
      body: batch,
      signal: c2.signal,
      redirect: 'manual'
    });
    clearTimeout(t2);

    const c3 = new AbortController();
    const t3 = setTimeout(() => c3.abort(), 2500);
    const pollRes1 = await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
      headers: getHeaders,
      signal: c3.signal,
      redirect: 'manual'
    });
    clearTimeout(t3);
    let combinedPayload = (await pollRes1.text()).slice(0, 32768);
    let parsed = parseHbproFramesServer(combinedPayload);

    // Если пришёл только online + cfg, делаем короткий второй опрос за пакетом st (температура/выходы)
    if (parsed.online !== false && !parsed.telemetry) {
      const c4 = new AbortController();
      const t4 = setTimeout(() => c4.abort(), 1600);
      try {
        const pollRes2 = await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
          headers: getHeaders,
          signal: c4.signal,
          redirect: 'manual'
        });
        clearTimeout(t4);
        if (pollRes2.ok) {
          combinedPayload += '\n' + (await pollRes2.text()).slice(0, 32768);
          parsed = parseHbproFramesServer(combinedPayload);
        }
      } catch {
        clearTimeout(t4);
      }
    }

    const pingMs = Math.max(1, Date.now() - startMs);

    return res.json({
      reachable: true,
      deviceOnline: Boolean(parsed.online),
      host: rawHost,
      mac: rawMac,
      pingMs,
      telemetry: parsed.telemetry,
      error: parsed.online
        ? undefined
        : `Сервер HBPro (${rawHost}) доступен, но контроллер Uniholic_${rawMac.slice(-6)} сейчас offline.`
    });
  } catch (err: unknown) {
    return res.json({
      reachable: false,
      deviceOnline: false,
      host: rawHost,
      mac: rawMac || undefined,
      error: err instanceof Error ? err.message : 'Сервер HBPro недоступен'
    });
  }
});

/**
 * Безопасная отправка управляющей команды на Uniholic через облачный сервер HBPro (*.hbpro.ru).
 * Строго валидирует хост, MAC, имя команды и диапазоны параметров.
 */
uniholicRouter.post('/hbpro/command', async (req, res) => {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const rawHost = String(body.host || '01.hbpro.ru').trim().toLowerCase();
  const rawMac = String(body.mac || '')
    .trim()
    .replace(/[:-]/g, '')
    .toUpperCase();
  const command = String(body.command || '').trim();
  const payload =
    body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {};

  if (!HBPRO_ALLOWED_HOST_RE.test(rawHost)) {
    return res.status(400).json({
      accepted: false,
      error: 'Разрешены только официальные серверы HBPro (*.hbpro.ru)'
    });
  }

  if (!HBPRO_MAC_RE.test(rawMac)) {
    return res.status(400).json({
      accepted: false,
      error: 'Некорректный MAC-адрес устройства (ожидается 12 hex-символов)'
    });
  }

  // Предварительная валидация команды и параметров до сетевых вызовов
  const dryCheck = buildHbproWireCommands(command, payload, DEFAULT_HBPRO_PINS);
  if (!dryCheck.ok) {
    return res.status(400).json({
      accepted: false,
      error: dryCheck.error
    });
  }

  const base = `http://${rawHost}/socket.io/?EIO=3&transport=polling`;

  try {
    // 1. Открываем сессию Engine.IO v3
    const c1 = new AbortController();
    const t1 = setTimeout(() => c1.abort(), 3000);
    const openRes = await fetch(`${base}&t=${Date.now()}`, { signal: c1.signal, redirect: 'manual' });
    clearTimeout(t1);
    const openText = (await openRes.text()).slice(0, 4096);
    const sessionCookie = openRes.headers.get('set-cookie')?.split(';')[0] || '';

    const sidMatch = openText.match(/"sid":"([^"]+)"/);
    if (!openRes.ok || !sidMatch) {
      return res.json({
        accepted: false,
        statusCode: openRes.status,
        error: `Сервер HBPro (${rawHost}) не открыл сессию управления (HTTP ${openRes.status})`
      });
    }

    const sid = sidMatch[1];
    const postHeaders: Record<string, string> = { 'Content-Type': 'text/plain;charset=UTF-8' };
    const getHeaders: Record<string, string> = {};
    if (sessionCookie) {
      postHeaders.Cookie = sessionCookie;
      getHeaders.Cookie = sessionCookie;
    }

    // 2. Подписываемся на устройство (/dvc/mac + /dvc/online) и запрашиваем cfg (t=199),
    // чтобы проверить online, получить точную распиновку выходов (cfg.po) и вычитать начальный burst до отправки команды
    const initBatch =
      encodeEngineIoTextPacket(`42["/dvc/mac",{"mac":"${rawMac}","h":false}]`) +
      encodeEngineIoTextPacket(`42["/dvc/online",["${rawMac}"]]`) +
      encodeEngineIoTextPacket(`42["dvc",{"mac":"${rawMac}","c":{"t":199}}]`);

    const c2 = new AbortController();
    const t2 = setTimeout(() => c2.abort(), 2500);
    await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
      method: 'POST',
      headers: postHeaders,
      body: initBatch,
      signal: c2.signal,
      redirect: 'manual'
    });
    clearTimeout(t2);

    let initCombined = '';
    let initParsed = parseHbproFramesServer('');

    // До 2 быстрых опросов: сначала приходит /dvc/online, следом cfg + начальный st
    for (let attempt = 0; attempt < 2; attempt++) {
      const cPoll = new AbortController();
      const tPoll = setTimeout(() => cPoll.abort(), attempt === 0 ? 2000 : 1200);
      try {
        const pollRes = await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
          headers: getHeaders,
          signal: cPoll.signal,
          redirect: 'manual'
        });
        clearTimeout(tPoll);
        if (pollRes.ok) {
          initCombined += '\n' + (await pollRes.text()).slice(0, 32768);
          initParsed = parseHbproFramesServer(initCombined);
        }
      } catch {
        clearTimeout(tPoll);
        break;
      }
      if (initParsed.online === false || initParsed.hasCfg) break;
    }

    if (initParsed.online === false) {
      return res.json({
        accepted: false,
        statusCode: 503,
        error: `Контроллер Uniholic_${rawMac.slice(-6)} сейчас offline в облаке HBPro — команда не может быть выполнена.`
      });
    }

    // 3. Собираем реальную команду с учётом фактической распиновки контроллера (cfg.po)
    const built = buildHbproWireCommands(command, payload, initParsed.pinConfig);
    if (!built.ok) {
      return res.status(400).json({ accepted: false, error: built.error });
    }

    const cmdBatch = built.commands
      .map(c => {
        const cPayload = c.p !== undefined ? { t: c.t, p: c.p } : { t: c.t };
        return encodeEngineIoTextPacket(`42["dvc",${JSON.stringify({ mac: rawMac, c: cPayload })}]`);
      })
      .join('');

    const c4 = new AbortController();
    const t4 = setTimeout(() => c4.abort(), 2500);
    const cmdRes = await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
      method: 'POST',
      headers: postHeaders,
      body: cmdBatch,
      signal: c4.signal,
      redirect: 'manual'
    });
    clearTimeout(t4);
    const cmdText = (await cmdRes.text()).slice(0, 256);

    if (!cmdRes.ok || cmdText.trim().toLowerCase() !== 'ok') {
      return res.json({
        accepted: false,
        statusCode: cmdRes.status,
        error: `Сервер HBPro отклонил команду (HTTP ${cmdRes.status}: ${cmdText || 'err'})`
      });
    }

    // 4. Ждём свежее подтверждение от контроллера ПОСЛЕ отправки команды
    // (НЕ возвращаем старый initParsed.telemetry, чтобы не откатывать состояние кнопок в UI)
    let freshTelemetry: typeof initParsed.telemetry;
    const c5 = new AbortController();
    const t5 = setTimeout(() => c5.abort(), 1600);
    try {
      const afterRes = await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
        headers: getHeaders,
        signal: c5.signal,
        redirect: 'manual'
      });
      clearTimeout(t5);
      if (afterRes.ok) {
        const afterText = (await afterRes.text()).slice(0, 32768);
        const afterParsed = parseHbproFramesServer(afterText, initParsed.pinConfig);
        if (afterParsed.telemetry) {
          freshTelemetry = afterParsed.telemetry;
        }
      }
    } catch {
      clearTimeout(t5);
    }

    return res.json({
      accepted: true,
      endpoint: `hbpro:${rawMac}`,
      statusCode: 200,
      responseSnippet: `HBPro cmd(${built.commands.map(c => c.t).join(',')}) -> ok`,
      telemetry: freshTelemetry
    });
  } catch (err: unknown) {
    return res.json({
      accepted: false,
      error: err instanceof Error ? err.message : 'Ошибка отправки команды на сервер HBPro'
    });
  }
});

/**
 * Проверка статуса связи с блоком Uniholic
 */
uniholicRouter.get('/status', async (req, res) => {
  const targetIp = (req.query.ip as string) || '192.168.4.1';
  let isHardwareReachable = false;
  let deviceTelemetry = null;

  if (!isValidLocalDeviceIp(targetIp)) {
    return res.status(400).json({
      success: false,
      error: 'Недопустимый адрес контроллера (разрешены только локальные IP-адреса пивоварен 192.168.x.x / 10.x.x.x)',
      isHardwareReachable: false
    });
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1200);

    const pingRes = await fetch(`http://${targetIp}/status`, {
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (pingRes.ok) {
      isHardwareReachable = true;
      deviceTelemetry = await pingRes.json().catch(() => null);
    }
  } catch (e) {
    // Контроллер недоступен по сети (работаем в режиме эмулятора / офлайн)
    isHardwareReachable = false;
  }

  res.json({
    success: true,
    targetIp,
    isHardwareReachable,
    deviceTelemetry,
    activeBrewSession,
    timestamp: new Date().toISOString()
  });
});

/**
 * Передача рецепта и пауз в блок Uniholic
 */
uniholicRouter.post('/send-recipe', async (req, res) => {
  const { targetIp = '192.168.4.1', recipe, pauses, hops, settings } = req.body;

  if (!recipe) {
    return res.status(400).json({ success: false, error: 'Recipe payload required' });
  }
  if (!isValidLocalDeviceIp(targetIp)) {
    return res.status(400).json({
      success: false,
      error: 'Недопустимый адрес контроллера (разрешены только локальные IP-адреса пивоварен 192.168.x.x / 10.x.x.x / 172.16-31.x.x или *.local)'
    });
  }

  activeBrewSession = {
    recipeName: recipe.name,
    recipeId: recipe.id,
    targetIp,
    isBrewing: false,
    status: 'idle',
    currentTemp: 20.0,
    targetTemp: pauses?.[0]?.targetTempC || 65,
    lastUpdated: new Date().toISOString()
  };

  // Попытка передать на физический блок, если он на связи
  let transmittedToHardware = false;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);

    const hwRes = await fetch(`http://${targetIp}/api/recipe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipeName: recipe.name,
        pauses,
        hops,
        settings
      }),
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (hwRes.ok) {
      transmittedToHardware = true;
    }
  } catch (e) {
    transmittedToHardware = false;
  }

  res.json({
    success: true,
    message: transmittedToHardware
      ? `Рецепт «${recipe.name}» успешно передан в память физического блока Uniholic 3.0 (${targetIp})!`
      : `Рецепт «${recipe.name}» успешно загружен в приложение и готов к варке (режим симулятора / Wi-Fi прямое соединение)!`,
    transmittedToHardware,
    session: activeBrewSession
  });
});

/**
 * Отправка команды управления (Старт / Пауза / Стоп / След. пауза)
 */
uniholicRouter.post('/command', async (req, res) => {
  const { targetIp = '192.168.4.1', action } = req.body;

  if (!isValidLocalDeviceIp(targetIp)) {
    return res.status(400).json({
      success: false,
      error: 'Недопустимый адрес контроллера (разрешены только локальные IP-адреса пивоварен 192.168.x.x / 10.x.x.x / 172.16-31.x.x или *.local)'
    });
  }
  if (typeof action !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(action)) {
    return res.status(400).json({
      success: false,
      error: 'Некорректная команда управления контроллером'
    });
  }

  if (activeBrewSession) {
    if (action === 'start') {
      activeBrewSession.isBrewing = true;
      activeBrewSession.status = 'heating_strike';
    } else if (action === 'pause') {
      activeBrewSession.status = 'paused';
    } else if (action === 'stop') {
      activeBrewSession.isBrewing = false;
      activeBrewSession.status = 'idle';
    }
    activeBrewSession.lastUpdated = new Date().toISOString();
  }

  // Трансляция на физический контроллер
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1200);

    await fetch(`http://${targetIp}/api/cmd?action=${encodeURIComponent(action)}`, {
      method: 'POST',
      signal: controller.signal
    });
    clearTimeout(timeout);
  } catch (e) {
    // Офлайн или контроллер в режиме точки доступа
  }

  res.json({
    success: true,
    action,
    session: activeBrewSession
  });
});
