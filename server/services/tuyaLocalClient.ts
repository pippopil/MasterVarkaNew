/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

import net from 'net';
import dgram from 'dgram';
import crypto from 'crypto';

export type TuyaProtocolVersion = '3.3' | '3.4' | '3.5';

export interface TuyaConnectionParams {
  ip: string;
  port?: number;
  deviceId: string;
  localKey: string;
  version?: TuyaProtocolVersion;
  timeoutMs?: number;
}

export interface TuyaDiscoveredDevice {
  ip: string;
  gwId: string;
  productKey?: string;
  version: string;
  encrypt?: boolean;
  port: number;
}

export interface TuyaResponse {
  success: boolean;
  commandByte?: number;
  dps?: Record<string, unknown>;
  raw?: string;
  error?: string;
}

const TUYA_PREFIX = 0x000055aa;
const TUYA_SUFFIX = 0x0000aa55;
const TUYA_VERSION_33_HEADER = Buffer.from('3.3', 'ascii');
const TUYA_VERSION_HEADER_PADDING = Buffer.alloc(12, 0);
const TUYA_UDP_KEY = crypto
  .createHash('md5')
  .update(Buffer.from('yGAdlopoPVldABfn', 'ascii'))
  .digest();

const CMD_CONTROL = 0x07;
const CMD_DP_QUERY = 0x0a;
const CMD_UPDATEDPS = 0x12;

/**
 * Стандартный CRC32 (IEEE 802.3) для кадрирования пакетов Tuya Local Protocol.
 */
export function tuyaCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Строгая проверка локального приватного IPv4-адреса (защита от SSRF).
 */
export function isPrivateLanIpv4(ip: string): boolean {
  if (!ip || typeof ip !== 'string') return false;
  const trimmed = ip.trim();
  if (
    trimmed.includes('169.254.') ||
    trimmed.includes('127.') ||
    trimmed === '0.0.0.0' ||
    trimmed.includes(':') ||
    trimmed.includes('/') ||
    trimmed.includes('@')
  ) {
    return false;
  }
  const parts = trimmed.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;

  const [a, b] = nums;
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function encryptTuyaAesEcb(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

export function decryptTuyaAesEcb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
  decipher.setAutoPadding(true);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Формирует бинарный пакет Tuya Local Protocol v3.3.
 */
export function encodeTuyaV33Packet(
  command: number,
  payloadObj: Record<string, unknown>,
  localKey: string,
  seqNo = 1
): Buffer {
  const keyBuf = Buffer.from(localKey, 'utf8');
  if (keyBuf.length !== 16) {
    throw new Error('Local Key должен содержать ровно 16 символов для Tuya AES-128.');
  }

  const jsonBuf = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const encrypted = encryptTuyaAesEcb(jsonBuf, keyBuf);

  // Для команды DP_QUERY (0x0a) v3.3 не добавляет заголовок "3.3\0..."
  const needsHeader = command !== CMD_DP_QUERY && command !== CMD_UPDATEDPS;
  const body = needsHeader
    ? Buffer.concat([TUYA_VERSION_33_HEADER, TUYA_VERSION_HEADER_PADDING, encrypted])
    : encrypted;

  const lengthField = body.length + 8; // crc (4) + suffix (4)
  const header = Buffer.alloc(16);
  header.writeUInt32BE(TUYA_PREFIX, 0);
  header.writeUInt32BE(seqNo, 4);
  header.writeUInt32BE(command, 8);
  header.writeUInt32BE(lengthField, 12);

  const withoutCrc = Buffer.concat([header, body]);
  const crc = tuyaCrc32(withoutCrc);

  const trailer = Buffer.alloc(8);
  trailer.writeUInt32BE(crc, 0);
  trailer.writeUInt32BE(TUYA_SUFFIX, 4);

  return Buffer.concat([withoutCrc, trailer]);
}

/**
 * Разбирает бинарный пакет ответа Tuya Local Protocol v3.3.
 */
export function decodeTuyaV33Packet(
  buffer: Buffer,
  localKey: string
): { commandByte: number; payloadText: string; dps?: Record<string, unknown> } | null {
  if (buffer.length < 24) return null;
  const prefixIndex = buffer.indexOf(Buffer.from([0x00, 0x00, 0x55, 0xaa]));
  if (prefixIndex === -1 || buffer.length - prefixIndex < 24) return null;

  const slice = buffer.subarray(prefixIndex);
  const commandByte = slice.readUInt32BE(8);
  const lengthField = slice.readUInt32BE(12);
  const totalPacketLength = 16 + lengthField;

  if (slice.length < totalPacketLength) return null;

  const suffix = slice.readUInt32BE(totalPacketLength - 4);
  if (suffix !== TUYA_SUFFIX) return null;

  // После 16-байтового заголовка в ответах идёт 4-байтовый код возврата (retcode)
  let payload = slice.subarray(20, totalPacketLength - 8);
  if (payload.length === 0) {
    return { commandByte, payloadText: '' };
  }

  // Убираем возможный префикс версии "3.3" + 12 нулевых байт
  if (
    payload.length > 15 &&
    payload.subarray(0, 3).toString('ascii') === '3.3'
  ) {
    payload = payload.subarray(15);
  }

  const keyBuf = Buffer.from(localKey, 'utf8');
  let payloadText = '';
  try {
    const rawText = payload.toString('utf8');
    if (rawText.trim().startsWith('{')) {
      payloadText = rawText.trim();
    } else {
      const decrypted = decryptTuyaAesEcb(payload, keyBuf);
      payloadText = decrypted.toString('utf8').replace(/\0+$/, '').trim();
    }
  } catch {
    return { commandByte, payloadText: '' };
  }

  let dps: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(payloadText) as Record<string, unknown>;
    if (parsed && typeof parsed.dps === 'object' && parsed.dps !== null) {
      dps = parsed.dps as Record<string, unknown>;
    }
  } catch {
    // Некоторые пакеты подтверждения возвращают пустую строку или текст состояния
  }

  return { commandByte, payloadText, dps };
}

function sendRawTcpCommand(
  params: TuyaConnectionParams,
  command: number,
  payloadObj: Record<string, unknown>
): Promise<TuyaResponse> {
  const { ip, port = 6668, localKey, version = '3.3' } = params;
  const safeTimeoutMs = Number.isFinite(params.timeoutMs)
    ? Math.max(500, Math.min(8000, Math.round(params.timeoutMs as number)))
    : 3500;
  const MAX_RX_BYTES = 64 * 1024;

  if (!isPrivateLanIpv4(ip)) {
    return Promise.resolve({
      success: false,
      error: 'Разрешены только локальные IP-адреса в сети Wi-Fi (192.168.x.x / 10.x.x.x / 172.16-31.x.x).'
    });
  }

  if (port !== 6668) {
    return Promise.resolve({
      success: false,
      error: 'Разрешён только штатный локальный порт Tuya (6668).'
    });
  }

  if (!params.deviceId || params.deviceId.trim().length < 6) {
    return Promise.resolve({
      success: false,
      error: 'Укажите корректный Device ID контроллера Easy Brew.'
    });
  }

  if (!localKey || Buffer.byteLength(localKey, 'utf8') !== 16) {
    return Promise.resolve({
      success: false,
      error: 'Local Key должен содержать ровно 16 символов (ключи Tuya AES-128).'
    });
  }

  if (version === '3.4' || version === '3.5') {
    return Promise.resolve({
      success: false,
      error: `Протокол Tuya v${version} использует динамическое сессионное шифрование. Для прямого локального TCP-управления выберите прошивку v3.3 или проверьте версию через кнопку «Найти в сети Wi-Fi».`
    });
  }

  let packet: Buffer;
  try {
    packet = encodeTuyaV33Packet(command, payloadObj, localKey, Math.floor(Date.now() % 100000));
  } catch (err) {
    return Promise.resolve({
      success: false,
      error: err instanceof Error ? err.message : 'Ошибка кодирования пакета Tuya'
    });
  }

  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    let rxBuffer = Buffer.alloc(0);

    const finish = (res: TuyaResponse) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({
        success: false,
        error: `Таймаут ожидания ответа от ${ip}:${port} (${safeTimeoutMs} мс). Проверьте, что Easy Brew Connect включена и находится в одной сети Wi-Fi.`
      });
    }, safeTimeoutMs);

    socket.on('error', (err) => {
      clearTimeout(timer);
      finish({
        success: false,
        error: `Ошибка TCP-соединения с ${ip}:${port}: ${err.message}`
      });
    });

    socket.on('data', (chunk) => {
      if (rxBuffer.length + chunk.length > MAX_RX_BYTES) {
        clearTimeout(timer);
        finish({
          success: false,
          error: 'Ответ контроллера превышает допустимый размер буфера.'
        });
        return;
      }
      rxBuffer = Buffer.concat([rxBuffer, chunk]);
      const decoded = decodeTuyaV33Packet(rxBuffer, localKey);
      if (decoded) {
        clearTimeout(timer);
        if (decoded.dps || command === CMD_CONTROL) {
          finish({
            success: true,
            commandByte: decoded.commandByte,
            dps: decoded.dps,
            raw: decoded.payloadText
          });
        } else {
          finish({
            success: false,
            commandByte: decoded.commandByte,
            raw: decoded.payloadText,
            error: 'Контроллер ответил, но не удалось расшифровать DPS — проверьте Local Key (16 символов).'
          });
        }
      }
    });

    socket.connect(port, ip, () => {
      socket.write(packet);
    });
  });
}

/**
 * Запрос текущих точек данных (DPS) с контроллера Easy Brew Connect (Tuya).
 */
export async function queryTuyaDevice(params: TuyaConnectionParams): Promise<TuyaResponse> {
  const payload = {
    gwId: params.deviceId,
    devId: params.deviceId,
    uid: params.deviceId,
    t: String(Math.floor(Date.now() / 1000))
  };
  return sendRawTcpCommand(params, CMD_DP_QUERY, payload);
}

/**
 * Отправка управляющих значений DPS на контроллер Easy Brew Connect (Tuya).
 */
export async function setTuyaDeviceDps(
  params: TuyaConnectionParams,
  dps: Record<string, unknown>
): Promise<TuyaResponse> {
  const payload = {
    devId: params.deviceId,
    uid: params.deviceId,
    t: String(Math.floor(Date.now() / 1000)),
    dps
  };
  return sendRawTcpCommand(params, CMD_CONTROL, payload);
}

function parseUdpBroadcastPacket(msg: Buffer, rinfoIp: string): TuyaDiscoveredDevice | null {
  try {
    if (msg.length < 28) return null;
    const prefix = msg.readUInt32BE(0);
    if (prefix !== TUYA_PREFIX) return null;
    const lengthField = msg.readUInt32BE(12);
    const totalLen = 16 + lengthField;
    if (msg.length < totalLen) return null;

    const payload = msg.subarray(20, totalLen - 8);
    let jsonText = payload.toString('utf8').trim();
    if (!jsonText.startsWith('{')) {
      const decrypted = decryptTuyaAesEcb(payload, TUYA_UDP_KEY);
      jsonText = decrypted.toString('utf8').replace(/\0+$/, '').trim();
    }

    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const gwId = typeof parsed.gwId === 'string' ? parsed.gwId : '';
    if (!gwId) return null;

    return {
      ip: typeof parsed.ip === 'string' ? parsed.ip : rinfoIp,
      gwId,
      productKey: typeof parsed.productKey === 'string' ? parsed.productKey : undefined,
      version: typeof parsed.version === 'string' ? parsed.version : '3.3',
      encrypt: Boolean(parsed.encrypt),
      port: 6668
    };
  } catch {
    return null;
  }
}

/**
 * Прослушивание широковещательных UDP-анонсов Tuya (порты 6666 и 6667) в локальной Wi-Fi сети.
 */
export async function discoverTuyaDevices(listenMs = 3500): Promise<TuyaDiscoveredDevice[]> {
  const found = new Map<string, TuyaDiscoveredDevice>();
  const ports = [6666, 6667];

  await Promise.all(
    ports.map(
      (port) =>
        new Promise<void>((resolve) => {
          const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
          const done = () => {
            try {
              socket.close();
            } catch {
              // socket already closed
            }
            resolve();
          };

          const timer = setTimeout(done, listenMs);

          socket.on('error', () => {
            clearTimeout(timer);
            done();
          });

          socket.on('message', (msg, rinfo) => {
            const parsed = parseUdpBroadcastPacket(msg, rinfo.address);
            if (parsed && isPrivateLanIpv4(parsed.ip)) {
              found.set(parsed.gwId, parsed);
            }
          });

          try {
            socket.bind(port);
          } catch {
            clearTimeout(timer);
            done();
          }
        })
    )
  );

  return Array.from(found.values());
}
