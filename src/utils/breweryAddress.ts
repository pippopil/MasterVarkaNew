/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

export interface ParsedBreweryAddress {
  valid: boolean;
  protocol: 'http' | 'https';
  host: string;
  port: number;
  basePath: string;
  origin: string;
  fullUrl: string;
  displayLabel: string;
  isHbproCloud: boolean;
  hbproMac?: string;
}

const HBPRO_HOST_RE = /^(?:[a-z0-9-]+\.)?hbpro\.ru$/i;
const MAC_12_HEX_RE = /^[0-9A-F]{12}$/i;
const MAC_COLON_RE = /^([0-9A-F]{2}[:-]){5}[0-9A-F]{2}$/i;

export function isHbproHost(host: string): boolean {
  return HBPRO_HOST_RE.test(host.trim().toLowerCase());
}

/**
 * Извлекает 12-значный MAC-адрес Uniholic/HBPro из URL, строки MAC или текста QR-кода.
 * Примеры:
 *  - "http://01.hbpro.ru/device/F4CFA2F60274/" -> "F4CFA2F60274"
 *  - "F4:CF:A2:F6:02:74" -> "F4CFA2F60274"
 *  - "F4CFA2F60274" -> "F4CFA2F60274"
 */
export function extractHbproMac(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;

  if (MAC_12_HEX_RE.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  if (MAC_COLON_RE.test(trimmed)) {
    return trimmed.replace(/[:-]/g, '').toUpperCase();
  }

  const devicePathMatch = trimmed.match(/\/device\/([0-9a-fA-F]{12})(?:\/|\?|#|$)/);
  if (devicePathMatch) {
    return devicePathMatch[1].toUpperCase();
  }

  const queryMacMatch = trimmed.match(/[?&]mac=([0-9a-fA-F:_-]{12,17})/i);
  if (queryMacMatch) {
    const cleaned = queryMacMatch[1].replace(/[:_-]/g, '').toUpperCase();
    if (MAC_12_HEX_RE.test(cleaned)) {
      return cleaned;
    }
  }

  return undefined;
}

/**
 * Безопасно разбирает адрес автоматики:
 * - Полную QR-ссылку HBPro (http://01.hbpro.ru/device/F4CFA2F60274/ или http://01.hbpro.ru/device/)
 * - Сокращённую ссылку без схемы (01.hbpro.ru/device/F4CFA2F60274)
 * - MAC-адрес устройства Uniholic (F4:CF:A2:F6:02:74 или F4CFA2F60274)
 * - Локальный IP/хост и порт (192.168.4.1, 192.168.1.50:8080, http://uniholic.local/status)
 *
 * Отклоняет небезопасные схемы (javascript:, data:, file:, vbscript:).
 */
export function parseBreweryAddress(rawInput: string, fallbackPort = 80): ParsedBreweryAddress {
  const raw = (rawInput || '').trim();
  const invalidFallback: ParsedBreweryAddress = {
    valid: false,
    protocol: 'http',
    host: '',
    port: fallbackPort || 80,
    basePath: '/',
    origin: '',
    fullUrl: '',
    displayLabel: '',
    isHbproCloud: false
  };

  if (!raw) return invalidFallback;

  // Защита от опасных схем
  if (/^(?:javascript|data|vbscript|file|blob):/i.test(raw)) {
    return invalidFallback;
  }

  // Если пользователь вставил чистый MAC-адрес (12 hex или с двоеточиями) — собираем HBPro URL
  const bareMac =
    MAC_12_HEX_RE.test(raw) || MAC_COLON_RE.test(raw) ? extractHbproMac(raw) : undefined;
  if (bareMac) {
    const basePath = `/device/${bareMac}/`;
    return {
      valid: true,
      protocol: 'http',
      host: '01.hbpro.ru',
      port: 80,
      basePath,
      origin: 'http://01.hbpro.ru',
      fullUrl: `http://01.hbpro.ru${basePath}`,
      displayLabel: `01.hbpro.ru/device/${bareMac}`,
      isHbproCloud: true,
      hbproMac: bareMac
    };
  }

  const hasExplicitScheme = /^https?:\/\//i.test(raw);
  const candidate = hasExplicitScheme ? raw : `http://${raw}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return invalidFallback;
  }

  const protocolLower = parsed.protocol.toLowerCase();
  if (protocolLower !== 'http:' && protocolLower !== 'https:') {
    return invalidFallback;
  }

  const host = parsed.hostname.trim().toLowerCase();
  if (!host || host.includes('..') || parsed.username || parsed.password) {
    return invalidFallback;
  }

  const hbpro = isHbproHost(host);
  // Для 01.hbpro.ru принудительно используем http (у 01.hbpro.ru просрочен TLS-сертификат на 443)
  const protocol: 'http' | 'https' = hbpro
    ? 'http'
    : protocolLower === 'https:'
    ? 'https'
    : 'http';

  const explicitPort = parsed.port ? Number(parsed.port) : undefined;
  const port =
    explicitPort && Number.isFinite(explicitPort) && explicitPort > 0 && explicitPort <= 65535
      ? explicitPort
      : hbpro
      ? 80
      : fallbackPort && fallbackPort > 0 && fallbackPort <= 65535
      ? fallbackPort
      : protocol === 'https'
      ? 443
      : 80;

  let basePath = parsed.pathname || '/';
  if (hbpro && (basePath === '/' || basePath === '')) {
    basePath = '/device/';
  }

  const hbproMac = hbpro ? extractHbproMac(`${basePath}${parsed.search}`) : undefined;
  if (hbpro && hbproMac && !basePath.endsWith('/')) {
    basePath = `${basePath}/`;
  }

  const defaultPortForProto = protocol === 'https' ? 443 : 80;
  const portSuffix = port === defaultPortForProto ? '' : `:${port}`;
  const origin = `${protocol}://${host}${portSuffix}`;
  const fullUrl = `${origin}${basePath}${parsed.search || ''}`;

  const displayLabel = hbpro
    ? hbproMac
      ? `${host}/device/${hbproMac}`
      : `${host}${basePath}`
    : port === 80 && basePath === '/'
    ? host
    : `${host}${portSuffix}${basePath === '/' ? '' : basePath}`;

  return {
    valid: true,
    protocol,
    host,
    port,
    basePath,
    origin,
    fullUrl,
    displayLabel,
    isHbproCloud: hbpro,
    hbproMac
  };
}

/**
 * Возвращает полный URL для открытия родного веб-интерфейса (кнопка «В браузере» или прямой Android WebView)
 * без обрезания пути (например сохраняет http://01.hbpro.ru/device/F4CFA2F60274/).
 */
export function buildBreweryWebConsoleUrl(
  ipOrUrl: string,
  port = 80,
  explicitWebUrl?: string
): string {
  const preferred = explicitWebUrl?.trim() || ipOrUrl?.trim() || '192.168.4.1';
  const parsed = parseBreweryAddress(preferred, port);
  if (parsed.valid) {
    return parsed.fullUrl;
  }
  const cleanHost = (ipOrUrl || '192.168.4.1').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return `http://${cleanHost}:${port || 80}/`;
}

/**
 * Возвращает URL для встроенного <iframe> «Веб-пульт автоматики».
 * В веб-браузере (HTTPS / PWA) адреса *.hbpro.ru проксируются через same-origin `/api/hbpro-web/:host/...`,
 * чтобы браузер не блокировал HTTP-фрейм по политике Mixed Content (у 01.hbpro.ru просрочен TLS-сертификат).
 * В Android APK (Capacitor WebView с MIXED_CONTENT_ALWAYS_ALLOW) используется прямой URL.
 */
export function buildEmbeddedBreweryConsoleUrl(
  ipOrUrl: string,
  port = 80,
  explicitWebUrl?: string,
  options?: { isNativeAndroid?: boolean }
): string {
  const preferred = explicitWebUrl?.trim() || ipOrUrl?.trim() || '192.168.4.1';
  const parsed = parseBreweryAddress(preferred, port);
  if (parsed.valid && parsed.isHbproCloud && !options?.isNativeAndroid) {
    let search = '';
    try {
      search = new URL(parsed.fullUrl).search || '';
    } catch {
      search = '';
    }
    return `/api/hbpro-web/${parsed.host}${parsed.basePath}${search}`;
  }
  return buildBreweryWebConsoleUrl(ipOrUrl, port, explicitWebUrl);
}

