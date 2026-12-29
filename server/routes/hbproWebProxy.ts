/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express, { Router, Request, Response } from 'express';

const HBPRO_ALLOWED_HOST_RE = /^(?:[a-z0-9-]+\.)?hbpro\.ru$/i;
const MAX_PROXY_BODY_BYTES = 64 * 1024;
const MAX_UPSTREAM_RESPONSE_BYTES = 2 * 1024 * 1024;

export function isValidHbproProxyHost(host: string): boolean {
  return HBPRO_ALLOWED_HOST_RE.test(host.trim().toLowerCase());
}

export function rewriteHbproHtml(html: string, host: string): string {
  const safeHost = host.trim().toLowerCase();
  const proxyPrefix = `/api/hbpro-web/${safeHost}`;
  const escapedHost = safeHost.replace(/\./g, '\\.');

  let out = html;

  // Удаляем Yandex.Metrika counter из встроенного фрейма (избегаем лишних сторонних запросов)
  out = out.replace(/<!--\s*Yandex\.Metrika counter\s*-->[\s\S]*?<!--\s*\/Yandex\.Metrika counter\s*-->/gi, '');

  // Сначала переписываем корневые атрибуты href="/...", src="/...", action="/..." (не трогая "//..." и уже переписанные)
  out = out.replace(
    /(\b(?:href|src|action)\s*=\s*["'])\/(?!\/|api\/hbpro-web\/)/gi,
    `$1${proxyPrefix}/`
  );

  // Переписываем CSS url(/...) в inline-стилях
  out = out.replace(/url\(\s*(['"]?)\/(?!\/|api\/hbpro-web\/)/gi, `url($1${proxyPrefix}/`);

  // Затем переписываем прямые http(s)://01.hbpro.ru/... ссылки на same-origin прокси
  out = out.replace(new RegExp(`https?:\\/\\/${escapedHost}\\/`, 'gi'), `${proxyPrefix}/`);

  return out;
}

export function rewriteHbproCss(css: string, host: string): string {
  const safeHost = host.trim().toLowerCase();
  const proxyPrefix = `/api/hbpro-web/${safeHost}`;
  const escapedHost = safeHost.replace(/\./g, '\\.');

  return css
    .replace(/url\(\s*(['"]?)\/(?!\/|api\/hbpro-web\/)/gi, `url($1${proxyPrefix}/`)
    .replace(new RegExp(`https?:\\/\\/${escapedHost}\\/`, 'gi'), `${proxyPrefix}/`);
}

export function buildSocketIoProxyShim(host: string): string {
  const safeHost = host.trim().toLowerCase();
  const proxyPath = `/api/hbpro-web/${safeHost}/socket.io`;
  return `\n;(function(){
  if (typeof window !== 'undefined' && typeof window.io === 'function' && !window.__mvHbproIoWrapped) {
    var _origIo = window.io;
    var _wrapped = function(uri, opts) {
      var isObj = uri && typeof uri === 'object';
      var baseOpts = isObj ? uri : (opts || {});
      var merged = Object.assign({}, baseOpts, {
        path: '${proxyPath}',
        transports: ['polling'],
        upgrade: false
      });
      return _origIo(window.location.origin, merged);
    };
    for (var k in _origIo) {
      if (Object.prototype.hasOwnProperty.call(_origIo, k)) {
        _wrapped[k] = _origIo[k];
      }
    }
    window.io = _wrapped;
    window.__mvHbproIoWrapped = true;
  }
})();\n`;
}

function rewriteSetCookieHeader(rawCookie: string, proxyPrefix: string, isHttps: boolean): string {
  let cleaned = rawCookie
    .replace(/;\s*Domain=[^;]*/gi, '')
    .replace(/;\s*Path=[^;]*/gi, '')
    .replace(/;\s*SameSite=[^;]*/gi, '')
    .replace(/;\s*Secure\b/gi, '')
    .replace(/;\s*Partitioned\b/gi, '');
  cleaned += isHttps
    ? `; Path=${proxyPrefix}; SameSite=None; Secure; Partitioned`
    : `; Path=${proxyPrefix}; SameSite=Lax`;
  return cleaned;
}

export function ensureSocketIoCookieHeader(
  existingCookie: string | undefined,
  upstreamUrl: URL
): string | undefined {
  const sid = upstreamUrl.searchParams.get('sid');
  if (!sid || !/^[A-Za-z0-9_-]{8,64}$/.test(sid)) {
    return existingCookie;
  }
  if (existingCookie && /(?:^|;\s*)io=/.test(existingCookie)) {
    return existingCookie;
  }
  return existingCookie ? `${existingCookie}; io=${sid}` : `io=${sid}`;
}

export const hbproWebProxyRouter = Router();

// Для Socket.IO Engine.IO polling POST (text/plain) читаем сырое тело до 64 KB
hbproWebProxyRouter.use(
  express.raw({
    type: '*/*',
    limit: MAX_PROXY_BODY_BYTES
  })
);

hbproWebProxyRouter.get('/:host', (req: Request, res: Response) => {
  const host = String(req.params.host || '').trim().toLowerCase();
  if (!isValidHbproProxyHost(host)) {
    return res.status(400).json({ error: 'Разрешены только официальные серверы HBPro (*.hbpro.ru)' });
  }
  return res.redirect(302, `/api/hbpro-web/${host}/device/`);
});

hbproWebProxyRouter.all('/:host/*', async (req: Request, res: Response) => {
  const method = req.method.toUpperCase();
  if (method !== 'GET' && method !== 'POST' && method !== 'HEAD') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const host = String(req.params.host || '').trim().toLowerCase();
  if (!isValidHbproProxyHost(host)) {
    return res.status(400).json({ error: 'Разрешены только официальные серверы HBPro (*.hbpro.ru)' });
  }

  // Извлекаем путь и query-строку после /:host
  const prefixMatch = req.url.match(/^\/[^/]+(\/[\s\S]*)?$/);
  const rawSubPathAndQuery = prefixMatch?.[1] || '/';

  // Защита от path traversal и инъекций URL
  const pathOnly = rawSubPathAndQuery.split('?')[0];
  if (
    pathOnly.includes('..') ||
    pathOnly.includes('\\') ||
    pathOnly.includes('@') ||
    /[\r\n]/.test(rawSubPathAndQuery)
  ) {
    return res.status(400).json({ error: 'Некорректный путь запроса' });
  }

  let upstreamUrl: URL;
  try {
    upstreamUrl = new URL(rawSubPathAndQuery, `http://${host}`);
  } catch {
    return res.status(400).json({ error: 'Некорректный URL' });
  }

  if (
    upstreamUrl.protocol !== 'http:' ||
    upstreamUrl.hostname !== host ||
    (upstreamUrl.port !== '' && upstreamUrl.port !== '80') ||
    upstreamUrl.username !== '' ||
    upstreamUrl.password !== ''
  ) {
    return res.status(400).json({ error: 'Недопустимый целевой хост или порт' });
  }

  const isSocketIo = upstreamUrl.pathname.startsWith('/socket.io/');
  const isSocketIoClientJs = upstreamUrl.pathname === '/socket.io/socket.io.js';
  const timeoutMs = isSocketIo ? 25000 : 8000;
  const proxyPrefix = `/api/hbpro-web/${host}`;
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https');

  const upstreamHeaders: Record<string, string> = {
    Accept: String(req.headers.accept || '*/*'),
    'Accept-Language': String(req.headers['accept-language'] || 'ru,en;q=0.9'),
    'User-Agent': 'MasterVarka-HBPro-Proxy/1.0'
  };

  const resolvedCookie = isSocketIo
    ? ensureSocketIoCookieHeader(
        req.headers.cookie ? String(req.headers.cookie) : undefined,
        upstreamUrl
      )
    : req.headers.cookie
    ? String(req.headers.cookie)
    : undefined;
  if (resolvedCookie) {
    upstreamHeaders.Cookie = resolvedCookie;
  }
  if (method === 'POST' && req.headers['content-type']) {
    upstreamHeaders['Content-Type'] = String(req.headers['content-type']);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let bodyToSend: string | Uint8Array<ArrayBuffer> | undefined;
    if (method === 'POST' && req.body) {
      if (Buffer.isBuffer(req.body)) {
        const copy = new Uint8Array(new ArrayBuffer(req.body.byteLength));
        copy.set(req.body);
        bodyToSend = copy;
      } else if (typeof req.body === 'string') {
        bodyToSend = req.body;
      }
    }

    const upstreamRes = await fetch(upstreamUrl.toString(), {
      method,
      headers: upstreamHeaders,
      body: bodyToSend,
      redirect: 'manual',
      signal: controller.signal
    });
    clearTimeout(timer);

    // Безопасная обработка редиректов (только в пределах того же разрешённого *.hbpro.ru)
    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      const location = upstreamRes.headers.get('location');
      if (location) {
        try {
          const resolved = new URL(location, upstreamUrl);
          if (
            resolved.hostname === host &&
            (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
            (resolved.port === '' || resolved.port === '80' || resolved.port === '443') &&
            resolved.username === '' &&
            resolved.password === ''
          ) {
            res.setHeader('Location', `${proxyPrefix}${resolved.pathname}${resolved.search}`);
            return res.status(upstreamRes.status).end();
          }
        } catch {
          // fall through to 502
        }
      }
      return res.status(502).json({ error: 'Внешний редирект заблокирован политикой безопасности' });
    }

    // Прокидываем Set-Cookie с корректными флагами для встроенного iframe (HTTPS -> SameSite=None; Secure; Partitioned)
    const setCookies =
      typeof upstreamRes.headers.getSetCookie === 'function'
        ? upstreamRes.headers.getSetCookie()
        : upstreamRes.headers.get('set-cookie')
        ? [upstreamRes.headers.get('set-cookie') as string]
        : [];
    if (setCookies.length > 0) {
      res.setHeader(
        'Set-Cookie',
        setCookies.map(c => rewriteSetCookieHeader(c, proxyPrefix, isHttps))
      );
    }

    const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (isSocketIo || contentType.includes('text/html')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=300');
    }

    if (method === 'HEAD') {
      return res.status(upstreamRes.status).end();
    }

    const arrayBuf = await upstreamRes.arrayBuffer();
    if (arrayBuf.byteLength > MAX_UPSTREAM_RESPONSE_BYTES) {
      return res.status(502).json({ error: 'Ответ сервера HBPro превышает допустимый размер' });
    }

    if (contentType.includes('text/html')) {
      const htmlText = new TextDecoder('utf-8').decode(arrayBuf);
      const rewritten = rewriteHbproHtml(htmlText, host);
      return res.status(upstreamRes.status).send(rewritten);
    }

    if (contentType.includes('text/css')) {
      const cssText = new TextDecoder('utf-8').decode(arrayBuf);
      const rewritten = rewriteHbproCss(cssText, host);
      return res.status(upstreamRes.status).send(rewritten);
    }

    if (isSocketIoClientJs) {
      const jsText = new TextDecoder('utf-8').decode(arrayBuf);
      const patchedJs = jsText + buildSocketIoProxyShim(host);
      return res.status(upstreamRes.status).send(patchedJs);
    }

    return res.status(upstreamRes.status).send(Buffer.from(arrayBuf));
  } catch (err: unknown) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === 'AbortError') {
      return res.status(504).json({ error: 'Таймаут ответа от сервера HBPro' });
    }
    return res.status(502).json({
      error: err instanceof Error ? err.message : 'Ошибка соединения с сервером HBPro'
    });
  }
});
