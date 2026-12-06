import { describe, it, expect } from 'vitest';
import {
  parseBreweryAddress,
  buildBreweryWebConsoleUrl,
  buildEmbeddedBreweryConsoleUrl,
  extractHbproMac,
  isHbproHost
} from '../src/utils/breweryAddress';
import { parseHbproSocketFrames, extractHbproTelemetryFromObject } from '../src/services/hbproClient';
import {
  isValidHbproProxyHost,
  rewriteHbproHtml,
  rewriteHbproCss,
  buildSocketIoProxyShim,
  ensureSocketIoCookieHeader
} from '../server/routes/hbproWebProxy';

describe('breweryAddress & QR URL parsing', () => {
  it('parses full HBPro QR link and preserves /device/<MAC>/ path', () => {
    const res = parseBreweryAddress('http://01.hbpro.ru/device/F4CFA2F60274/');
    expect(res.valid).toBe(true);
    expect(res.isHbproCloud).toBe(true);
    expect(res.host).toBe('01.hbpro.ru');
    expect(res.port).toBe(80);
    expect(res.basePath).toBe('/device/F4CFA2F60274/');
    expect(res.fullUrl).toBe('http://01.hbpro.ru/device/F4CFA2F60274/');
    expect(res.hbproMac).toBe('F4CFA2F60274');
  });

  it('normalizes https://01.hbpro.ru/device/ or bare 01.hbpro.ru/device/ to http', () => {
    const res = parseBreweryAddress('https://01.hbpro.ru/device/');
    expect(res.valid).toBe(true);
    expect(res.isHbproCloud).toBe(true);
    expect(res.protocol).toBe('http');
    expect(res.fullUrl).toBe('http://01.hbpro.ru/device/');
    expect(res.hbproMac).toBeUndefined();
  });

  it('converts bare MAC address (with or without colons) to HBPro device URL', () => {
    const res1 = parseBreweryAddress('F4:CF:A2:F6:02:74');
    expect(res1.valid).toBe(true);
    expect(res1.isHbproCloud).toBe(true);
    expect(res1.hbproMac).toBe('F4CFA2F60274');
    expect(res1.fullUrl).toBe('http://01.hbpro.ru/device/F4CFA2F60274/');

    const res2 = parseBreweryAddress('5ccf7f01691d');
    expect(res2.hbproMac).toBe('5CCF7F01691D');
    expect(res2.fullUrl).toBe('http://01.hbpro.ru/device/5CCF7F01691D/');
  });

  it('parses local IP, custom port, and subpath without stripping', () => {
    const res = parseBreweryAddress('http://192.168.1.55:8080/panel');
    expect(res.valid).toBe(true);
    expect(res.isHbproCloud).toBe(false);
    expect(res.host).toBe('192.168.1.55');
    expect(res.port).toBe(8080);
    expect(res.fullUrl).toBe('http://192.168.1.55:8080/panel');
  });

  it('rejects dangerous URL schemes (javascript:, data:, file:)', () => {
    expect(parseBreweryAddress('javascript:alert(1)').valid).toBe(false);
    expect(parseBreweryAddress('data:text/html,<h1>x</h1>').valid).toBe(false);
    expect(parseBreweryAddress('file:///etc/passwd').valid).toBe(false);
  });

  it('buildBreweryWebConsoleUrl preserves HBPro QR path instead of truncating to host:80/', () => {
    expect(buildBreweryWebConsoleUrl('http://01.hbpro.ru/device/F4CFA2F60274/', 80)).toBe(
      'http://01.hbpro.ru/device/F4CFA2F60274/'
    );
    expect(buildBreweryWebConsoleUrl('192.168.4.1', 80)).toBe('http://192.168.4.1/');
    expect(extractHbproMac('01.hbpro.ru/device/F4CFA2F60274')).toBe('F4CFA2F60274');
    expect(isHbproHost('01.hbpro.ru')).toBe(true);
    expect(isHbproHost('evil-hbpro.ru')).toBe(false);
  });

  it('buildEmbeddedBreweryConsoleUrl routes HBPro via same-origin HTTPS proxy on web and direct URL on Android APK', () => {
    expect(
      buildEmbeddedBreweryConsoleUrl('http://01.hbpro.ru/device/F4CFA2F60274/', 80, undefined, {
        isNativeAndroid: false
      })
    ).toBe('/api/hbpro-web/01.hbpro.ru/device/F4CFA2F60274/');

    expect(
      buildEmbeddedBreweryConsoleUrl('http://01.hbpro.ru/device/F4CFA2F60274/', 80, undefined, {
        isNativeAndroid: true
      })
    ).toBe('http://01.hbpro.ru/device/F4CFA2F60274/');

    expect(
      buildEmbeddedBreweryConsoleUrl('192.168.4.1', 80, undefined, { isNativeAndroid: false })
    ).toBe('http://192.168.4.1/');
  });
});

describe('hbproClient Socket.IO frame parsing', () => {
  it('parses /dvc/online offline & online frames', () => {
    const offline = parseHbproSocketFrames('57:42["/dvc/online",[{"mac":"5CCF7F01691D","online":false}]]');
    expect(offline.online).toBe(false);
    expect(offline.mac).toBe('5CCF7F01691D');

    const online = parseHbproSocketFrames('56:42["/dvc/online",[{"mac":"F4CFA2F60274","online":true}]]');
    expect(online.online).toBe(true);
    expect(online.mac).toBe('F4CFA2F60274');
  });

  it('parses live HBPro "m" frames with cfg pin map + st (empty temp[] = 0°C, po outputs, Stage)', () => {
    const raw =
      '56:42["/dvc/online",[{"mac":"F4CFA2F60274","online":true}]]' +
      '42["m",{"cfg":{"po":{"buzzer":{"number":0},"pump":{"number":1},"heat":{"number":3},"valve":{"number":2}}}}]' +
      '42["m",{"st":{"Stage":0,"StageString":"Stage_No","temp":[],"po":[{"isOn":0},{"isOn":0},{"isOn":0},{"isOn":0}],"brewbeer_paused":0,"bresenhamIsOn":0}}]';
    const parsed = parseHbproSocketFrames(raw);
    expect(parsed.online).toBe(true);
    expect(parsed.telemetry).toBeDefined();
    expect(parsed.telemetry?.currentTempC).toBe(0);
    expect(parsed.telemetry?.pumpActive).toBe(false);
    expect(parsed.telemetry?.heaterActive).toBe(false);
    expect(parsed.telemetry?.status).toBe('idle');
  });

  it('parses active mashing HBPro "m" frame with custom pin numbers and live sensor temperature', () => {
    const raw =
      '42["m",{"cfg":{"po":{"pump":{"number":2},"heat":{"number":4}}}}]' +
      '42["m",{"st":{"Stage":6,"temp":[66.5],"po":[{"isOn":0},{"isOn":0},{"isOn":1},{"isOn":0},{"isOn":1}],"brewbeer_paused":0,"bresenhamIsOn":1}}]';
    const parsed = parseHbproSocketFrames(raw);
    expect(parsed.telemetry?.currentTempC).toBe(66.5);
    expect(parsed.telemetry?.pumpActive).toBe(true);
    expect(parsed.telemetry?.heaterActive).toBe(true);
    expect(parsed.telemetry?.status).toBe('mashing');
  });

  it('parses po-only post-command "m" push frame using discovered pinout', () => {
    const raw =
      '42["m",{"cfg":{"po":{"buzzer":{"number":0},"pump":{"number":1},"valve":{"number":2},"heat":{"number":3}}}}]' +
      '42["m",{"po":[{"isOn":0},{"isOn":1},{"isOn":0},{"isOn":1}]}]';
    const parsed = parseHbproSocketFrames(raw);
    expect(parsed.telemetry).toBeDefined();
    expect(parsed.telemetry?.pumpActive).toBe(true);
    expect(parsed.telemetry?.heaterActive).toBe(true);
  });

  it('parses HBPro telemetry including exact 0°C without replacing with fallback', () => {
    const frame = '42["dvc",{"mac":"F4CFA2F60274","state":{"temp":0,"pump_on":false,"heat_on":false,"brew":{"stage":0,"pause":0}}}]';
    const parsed = parseHbproSocketFrames(frame);
    expect(parsed.telemetry).toBeDefined();
    expect(parsed.telemetry?.currentTempC).toBe(0);
    expect(parsed.telemetry?.pumpActive).toBe(false);
    expect(parsed.telemetry?.heaterActive).toBe(false);
    expect(parsed.telemetry?.status).toBe('idle');
  });

  it('extracts compact Uniholic st telemetry payload and maps Stage 3 to heating_strike', () => {
    const t = extractHbproTelemetryFromObject({
      mac: 'F4CFA2F60274',
      st: { t: [65.4], p: 1, h: 75, s: 3 }
    });
    expect(t).not.toBeNull();
    expect(t?.currentTempC).toBe(65.4);
    expect(t?.pumpActive).toBe(true);
    expect(t?.heaterActive).toBe(true);
    expect(t?.heaterPwmPercent).toBe(75);
    expect(t?.status).toBe('heating_strike');
  });
});

describe('hbproWebProxy allowlist & HTML/CSS/Socket.IO rewriting', () => {
  it('strictly allows only *.hbpro.ru hosts and rejects SSRF targets', () => {
    expect(isValidHbproProxyHost('01.hbpro.ru')).toBe(true);
    expect(isValidHbproProxyHost('hbpro.ru')).toBe(true);
    expect(isValidHbproProxyHost('169.254.169.254')).toBe(false);
    expect(isValidHbproProxyHost('localhost')).toBe(false);
    expect(isValidHbproProxyHost('evil-hbpro.ru')).toBe(false);
    expect(isValidHbproProxyHost('01.hbpro.ru.attacker.com')).toBe(false);
  });

  it('rewrites HBPro HTML & CSS root-relative and http://01.hbpro.ru links to same-origin proxy', () => {
    const html =
      '<link href="/css/main.css" rel="stylesheet">' +
      '<link href="http://01.hbpro.ru/g/getmdl-select.min.css" rel="stylesheet">' +
      '<script src="/socket.io/socket.io.js" defer></script>' +
      '<script src="/js/dvc.min.js" defer data-mac="F4CFA2F60274"></script>';
    const rewritten = rewriteHbproHtml(html, '01.hbpro.ru');
    expect(rewritten).toContain('href="/api/hbpro-web/01.hbpro.ru/css/main.css"');
    expect(rewritten).toContain('href="/api/hbpro-web/01.hbpro.ru/g/getmdl-select.min.css"');
    expect(rewritten).toContain('src="/api/hbpro-web/01.hbpro.ru/socket.io/socket.io.js"');
    expect(rewritten).toContain('src="/api/hbpro-web/01.hbpro.ru/js/dvc.min.js"');

    const css = 'body { background: url(/img/bg.svg); }';
    expect(rewriteHbproCss(css, '01.hbpro.ru')).toContain('url(/api/hbpro-web/01.hbpro.ru/img/bg.svg)');

    const shim = buildSocketIoProxyShim('01.hbpro.ru');
    expect(shim).toContain("path: '/api/hbpro-web/01.hbpro.ru/socket.io'");
    expect(shim).toContain("transports: ['polling']");
  });

  it('injects Socket.IO io=<sid> cookie fallback when third-party cookies are stripped', () => {
    const url = new URL('http://01.hbpro.ru/socket.io/?EIO=3&transport=polling&sid=AbCdEfGh12345678');
    expect(ensureSocketIoCookieHeader(undefined, url)).toBe('io=AbCdEfGh12345678');
    expect(ensureSocketIoCookieHeader('theme=dark', url)).toBe('theme=dark; io=AbCdEfGh12345678');
    expect(ensureSocketIoCookieHeader('io=ExistingSid1234', url)).toBe('io=ExistingSid1234');
    const badSidUrl = new URL('http://01.hbpro.ru/socket.io/?EIO=3&sid=bad;cookie');
    expect(ensureSocketIoCookieHeader(undefined, badSidUrl)).toBeUndefined();
  });
});

describe('hbproProtocol validated wire command builder', () => {
  it('builds exact HBPro pump, heater (100% toggle vs partial PWM), start (int slot), pause, and stop commands', async () => {
    const { buildHbproWireCommands, encodeHbproCp1251Bytes } = await import('../src/utils/hbproProtocol');

    const pumpOn = buildHbproWireCommands('pump', { active: true }, { pumpPin: 2, heatPin: 4, valvePin: 5 });
    expect(pumpOn).toEqual({ ok: true, commands: [{ t: 16, p: { po: 2, state: 1 } }] });

    const heaterFullOn = buildHbproWireCommands(
      'heater',
      { active: true, pwmPercent: 100 },
      { pumpPin: 1, heatPin: 3, valvePin: 2 }
    );
    expect(heaterFullOn).toEqual({
      ok: true,
      commands: [{ t: 16, p: { po: 3, state: 1 } }]
    });

    const heaterPartialOn = buildHbproWireCommands(
      'heater',
      { active: true, pwmPercent: 65 },
      { pumpPin: 1, heatPin: 3, valvePin: 2 }
    );
    expect(heaterPartialOn).toEqual({
      ok: true,
      commands: [
        { t: 16, p: { po: 3, state: 1 } },
        { t: 25, p: '65' }
      ]
    });

    const heaterOff = buildHbproWireCommands('heater', { active: false, pwmPercent: 85 });
    expect(heaterOff).toEqual({ ok: true, commands: [{ t: 16, p: { po: 3, state: 0 } }] });

    expect(buildHbproWireCommands('start')).toEqual({ ok: true, commands: [{ t: 21, p: 0 }] });
    expect(buildHbproWireCommands('start', { recipeSlot: 3 })).toEqual({ ok: true, commands: [{ t: 21, p: 3 }] });
    expect(buildHbproWireCommands('pause')).toEqual({ ok: true, commands: [{ t: 22 }] });
    expect(buildHbproWireCommands('stop')).toEqual({ ok: true, commands: [{ t: 23 }] });

    // Verified against live Uniholic_F60274 name_arr for "Новый"
    expect(encodeHbproCp1251Bytes('Новый')).toEqual([205, 238, 226, 251, 233]);
  });

  it('builds 5-pause / 3-hop recipe upload payload with CP1251 name follow-up and rejects unsupported commands', async () => {
    const { buildHbproWireCommands } = await import('../src/utils/hbproProtocol');

    const recipeRes = buildHbproWireCommands('load_recipe', {
      recipeName: 'ОченьДлинноеНазваниеРецепта',
      pauses: [
        { targetTempC: 55, durationMin: 15 },
        { targetTempC: 66, durationMin: 60 },
        { targetTempC: 78, durationMin: 10 }
      ],
      hops: [{ additionMinute: 60 }, { additionMinute: 15 }, { additionMinute: 5 }]
    });

    expect(recipeRes.ok).toBe(true);
    if (recipeRes.ok) {
      expect(recipeRes.commands).toHaveLength(2);
      expect(recipeRes.commands[0].t).toBe(14);
      const p = recipeRes.commands[0].p as {
        num: number;
        var: number;
        val: { name: string; mashin_temp: number; pause: Array<{ temp: number; time: number }>; boil_time: number; hop_time: number[] };
      };
      expect(p.num).toBe(0);
      expect(p.var).toBe(16);
      expect(p.val.name.length).toBeLessThanOrEqual(10);
      expect(p.val.mashin_temp).toBe(55);
      expect(p.val.pause).toHaveLength(5);
      expect(p.val.pause[1]).toEqual({ temp: 66, time: 60 });
      expect(p.val.pause[4]).toEqual({ temp: 0, time: 0 });
      expect(p.val.hop_time).toEqual([60, 15, 5]);

      expect(recipeRes.commands[1].t).toBe(14);
      const nameCmd = recipeRes.commands[1].p as { num: number; var: number; val: number[] };
      expect(nameCmd.num).toBe(0);
      expect(nameCmd.var).toBe(0);
      expect(Array.isArray(nameCmd.val)).toBe(true);
      expect(nameCmd.val.length).toBe(10);
    }

    const bad = buildHbproWireCommands('arbitrary_shell_exec', {});
    expect(bad.ok).toBe(false);
  });
});


