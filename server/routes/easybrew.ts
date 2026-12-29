/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

import { Router } from 'express';
import {
  discoverTuyaDevices,
  isPrivateLanIpv4,
  queryTuyaDevice,
  setTuyaDeviceDps,
  TuyaProtocolVersion
} from '../services/tuyaLocalClient.js';

export const easyBrewRouter = Router();

function parseVersion(raw: unknown): TuyaProtocolVersion {
  if (raw === '3.4' || raw === '3.5') return raw;
  return '3.3';
}

/**
 * Автопоиск пивоварен Easy Brew Connect (Tuya Wi-Fi) в локальной сети через UDP 6666/6667.
 */
easyBrewRouter.post('/discover', async (req, res) => {
  const rawTimeout = Number(req.body?.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.max(1000, Math.min(6000, Math.round(rawTimeout)))
    : 3500;

  try {
    const devices = await discoverTuyaDevices(timeoutMs);
    return res.json({
      success: true,
      devices,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      devices: [],
      error: err instanceof Error ? err.message : 'Ошибка сканирования локальной сети'
    });
  }
});

/**
 * Чтение реальных точек данных (DPS) с контроллера Easy Brew Connect.
 */
easyBrewRouter.post('/status', async (req, res) => {
  const { ip, port = 6668, deviceId, localKey, version } = req.body ?? {};

  if (typeof ip !== 'string' || !isPrivateLanIpv4(ip)) {
    return res.status(400).json({
      success: false,
      error: 'Укажите локальный IP-адрес Easy Brew в вашей сети Wi-Fi (192.168.x.x / 10.x.x.x).'
    });
  }
  if (typeof deviceId !== 'string' || deviceId.trim().length < 6) {
    return res.status(400).json({
      success: false,
      error: 'Не указан Device ID устройства Tuya / Easy Brew.'
    });
  }
  if (typeof localKey !== 'string' || Buffer.byteLength(localKey.trim(), 'utf8') !== 16) {
    return res.status(400).json({
      success: false,
      error: 'Local Key должен содержать ровно 16 символов.'
    });
  }

  const parsedPort = Number(port);
  if (parsedPort !== 6668) {
    return res.status(400).json({
      success: false,
      error: 'Для прямого локального подключения Easy Brew (Tuya) разрешён только порт 6668.'
    });
  }
  const safePort = 6668;
  const start = Date.now();

  const result = await queryTuyaDevice({
    ip: ip.trim(),
    port: safePort,
    deviceId: deviceId.trim(),
    localKey: localKey.trim(),
    version: parseVersion(version),
    timeoutMs: 3500
  });

  if (!result.success) {
    return res.status(502).json({
      success: false,
      error: result.error || 'Контроллер Easy Brew не ответил.',
      pingMs: Date.now() - start,
      timestamp: new Date().toISOString()
    });
  }

  return res.json({
    success: true,
    dps: result.dps || {},
    raw: result.raw,
    pingMs: Date.now() - start,
    timestamp: new Date().toISOString()
  });
});

/**
 * Отправка управляющей команды (DPS) на контроллер Easy Brew Connect.
 */
easyBrewRouter.post('/control', async (req, res) => {
  const { ip, port = 6668, deviceId, localKey, version, dps } = req.body ?? {};

  if (typeof ip !== 'string' || !isPrivateLanIpv4(ip)) {
    return res.status(400).json({
      success: false,
      error: 'Разрешены только локальные IP-адреса в сети Wi-Fi.'
    });
  }
  if (typeof deviceId !== 'string' || deviceId.trim().length < 6) {
    return res.status(400).json({
      success: false,
      error: 'Не указан Device ID устройства.'
    });
  }
  if (typeof localKey !== 'string' || Buffer.byteLength(localKey.trim(), 'utf8') !== 16) {
    return res.status(400).json({
      success: false,
      error: 'Local Key должен содержать ровно 16 символов.'
    });
  }
  if (!dps || typeof dps !== 'object' || Array.isArray(dps) || Object.keys(dps).length === 0) {
    return res.status(400).json({
      success: false,
      error: 'Передайте хотя бы один параметр DPS для отправки на пивоварню.'
    });
  }

  const parsedPort = Number(port);
  if (parsedPort !== 6668) {
    return res.status(400).json({
      success: false,
      error: 'Для прямого локального подключения Easy Brew (Tuya) разрешён только порт 6668.'
    });
  }
  const safePort = 6668;

  const result = await setTuyaDeviceDps(
    {
      ip: ip.trim(),
      port: safePort,
      deviceId: deviceId.trim(),
      localKey: localKey.trim(),
      version: parseVersion(version),
      timeoutMs: 3500
    },
    dps as Record<string, unknown>
  );

  if (!result.success) {
    return res.status(502).json({
      success: false,
      error: result.error || 'Easy Brew отклонил команду управления.',
      timestamp: new Date().toISOString()
    });
  }

  return res.json({
    success: true,
    dps: result.dps || {},
    raw: result.raw,
    timestamp: new Date().toISOString()
  });
});
