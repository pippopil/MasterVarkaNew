/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Router } from 'express';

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
    clean.startsWith('http:') ||
    clean.startsWith('https:')
  ) {
    return false;
  }
  const ipPattern = /^(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|[a-zA-Z0-9.-]+\.local)(?::\d{1,5})?$/;
  return ipPattern.test(clean);
}

const HBPRO_ALLOWED_HOST_RE = /^(?:[a-z0-9-]+\.)?hbpro\.ru$/i;
const HBPRO_MAC_RE = /^[0-9A-F]{12}$/i;

function parseHbproFramesServer(rawPayload: string): {
  online?: boolean;
  telemetry?: {
    currentTempC?: number;
    pumpActive?: boolean;
    heaterActive?: boolean;
    heaterPwmPercent?: number;
    rawFieldsCount: number;
  };
} {
  let online: boolean | undefined;
  let telemetry:
    | {
        currentTempC?: number;
        pumpActive?: boolean;
        heaterActive?: boolean;
        heaterPwmPercent?: number;
        rawFieldsCount: number;
      }
    | undefined;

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
        const [eventName, payload] = parsed;
        if (eventName === '/dvc/online' && Array.isArray(payload)) {
          const first = payload[0] as Record<string, unknown> | undefined;
          if (first && typeof first.online === 'boolean') {
            online = first.online;
          }
        } else if (eventName === 'dvc' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
          const root = payload as Record<string, unknown>;
          const st = (root.st || root.state || root) as Record<string, unknown>;
          let currentTempC: number | undefined;
          const rawTemp = st.temp ?? st.t;
          if (typeof rawTemp === 'number' && Number.isFinite(rawTemp)) {
            currentTempC = Number(rawTemp.toFixed(1));
          } else if (Array.isArray(rawTemp) && typeof rawTemp[0] === 'number' && Number.isFinite(rawTemp[0])) {
            currentTempC = Number(rawTemp[0].toFixed(1));
          }
          const rawPump = st.pump_on ?? st.pump ?? st.p;
          const pumpActive =
            typeof rawPump === 'boolean' ? rawPump : typeof rawPump === 'number' ? rawPump > 0 : undefined;
          const rawHeat = st.heat_on ?? st.heat ?? st.h;
          const heaterActive =
            typeof rawHeat === 'boolean' ? rawHeat : typeof rawHeat === 'number' ? rawHeat > 0 : undefined;
          const heaterPwmPercent =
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
          let count = 0;
          if (currentTempC !== undefined) count++;
          if (pumpActive !== undefined) count++;
          if (heaterActive !== undefined) count++;
          if (count > 0) {
            telemetry = { currentTempC, pumpActive, heaterActive, heaterPwmPercent, rawFieldsCount: count };
            if (online === undefined) online = true;
          }
        }
      }
    } catch {
      // ignore malformed frames
    }
    idx = endArr + 1;
  }

  return { online, telemetry };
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
    const openRes = await fetch(`${base}&t=${Date.now()}`, { signal: c1.signal });
    clearTimeout(t1);
    const openText = (await openRes.text()).slice(0, 4096);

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

    const c2 = new AbortController();
    const t2 = setTimeout(() => c2.abort(), 2500);
    await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: batch,
      signal: c2.signal
    });
    clearTimeout(t2);

    const c3 = new AbortController();
    const t3 = setTimeout(() => c3.abort(), 2500);
    const pollRes = await fetch(`${base}&sid=${encodeURIComponent(sid)}&t=${Date.now()}`, {
      signal: c3.signal
    });
    clearTimeout(t3);
    const pollText = (await pollRes.text()).slice(0, 16384);
    const parsed = parseHbproFramesServer(pollText);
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
