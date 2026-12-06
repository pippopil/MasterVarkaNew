/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

export interface HbproPinConfig {
  pumpPin: number;
  heatPin: number;
  valvePin: number;
}

export const DEFAULT_HBPRO_PINS: HbproPinConfig = {
  pumpPin: 1,
  heatPin: 3,
  valvePin: 2
};

export type AllowedHbproCommand =
  | 'start'
  | 'pause'
  | 'stop'
  | 'next_stage'
  | 'heater'
  | 'pump'
  | 'load_recipe';

export interface HbproCommandPayloadInput {
  active?: boolean;
  pwmPercent?: number;
  targetTempC?: number;
  recipeName?: string;
  recipeSlot?: number;
  pauses?: Array<{ targetTempC?: number; durationMin?: number; type?: string }>;
  hops?: Array<{ timeRemainingMin?: number; additionMinute?: number }>;
}

export interface HbproWireCommand {
  t: number;
  p?: unknown;
}

export type BuildHbproCommandResult =
  | { ok: true; commands: HbproWireCommand[] }
  | { ok: false; error: string };

const ALLOWED_COMMANDS = new Set<string>([
  'start',
  'pause',
  'stop',
  'next_stage',
  'heater',
  'pump',
  'load_recipe'
]);

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

/**
 * Кодирует строку в однобайтовый массив CP1251 (Windows-1251),
 * идентично функции `toByteSingle` в официальном веб-клиенте 01.hbpro.ru/js/dvc.min.js.
 */
export function encodeHbproCp1251Bytes(input: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code > 0x40f && code < 0x450) {
      code -= 0x350;
    } else if (code === 0x401) {
      code = 0xa8; // Ё
    } else if (code === 0x451) {
      code = 0xb8; // ё
    } else if (code === 0x2116) {
      code = 0xb9; // №
    } else if (code === 0x2013) {
      code = 0x96; // –
    }
    if (code < 0x100) {
      bytes.push(code);
    }
  }
  return bytes;
}

/**
 * Формирует валидированные управляющие команды протокола HBPro / Uniholic
 * (формат `42["dvc", {"mac": "<MAC>", "c": {"t": <cmd>, "p": <payload>}}]`).
 *
 * Коды команд (из официального веб-клиента 01.hbpro.ru/js/dvc.min.js):
 * - 0x10 (16): переключение выхода { po: pinNumber, state: 0 | 1 } (насос / ТЭН / клапан)
 * - 0x19 (25): мощность ТЭНа по Брезенхему (1..99% в режиме кипячения / Stage 10)
 * - 0x15 (21): запуск варки рецепта (числовой номер слота 0..9, parseInt!)
 * - 0x16 (22): пауза / продолжить / подтверждение этапа («Далее»)
 * - 0x17 (23): стоп варки
 * - 0x0e (14): загрузка рецепта { num, var: 0x10, val: { name, mashin_temp, pause[5], boil_time, hop_time[3] } }
 *              + { num, var: 0, val: CP1251 byte array } для корректной кириллицы
 */
export function buildHbproWireCommands(
  command: string,
  payload: HbproCommandPayloadInput = {},
  pins: HbproPinConfig = DEFAULT_HBPRO_PINS
): BuildHbproCommandResult {
  if (!ALLOWED_COMMANDS.has(command)) {
    return { ok: false, error: `Неподдерживаемая команда HBPro: ${command}` };
  }

  const pumpPin = clampInt(pins.pumpPin, 0, 15, DEFAULT_HBPRO_PINS.pumpPin);
  const heatPin = clampInt(pins.heatPin, 0, 15, DEFAULT_HBPRO_PINS.heatPin);

  switch (command as AllowedHbproCommand) {
    case 'pump': {
      const state = payload.active ? 1 : 0;
      return {
        ok: true,
        commands: [{ t: 0x10, p: { po: pumpPin, state } }]
      };
    }

    case 'heater': {
      const state = payload.active ? 1 : 0;
      const commands: HbproWireCommand[] = [{ t: 0x10, p: { po: heatPin, state } }];
      // В родном клиенте 01.hbpro.ru команда 0x19 (Брезенхем) отправляется только при явном выборе
      // промежуточной мощности (1..99%), а при обычном ВКЛ/ВЫКЛ ТЭНа отправляется только 0x10.
      if (state === 1 && payload.pwmPercent !== undefined) {
        const clampedPwm = clampInt(payload.pwmPercent, 0, 100, 100);
        if (clampedPwm > 0 && clampedPwm < 100) {
          commands.push({ t: 0x19, p: String(clampedPwm) });
        }
      }
      return { ok: true, commands };
    }

    case 'start': {
      const slot = clampInt(payload.recipeSlot, 0, 9, 0);
      return {
        ok: true,
        commands: [{ t: 0x15, p: slot }]
      };
    }

    case 'pause':
    case 'next_stage': {
      return {
        ok: true,
        commands: [{ t: 0x16 }]
      };
    }

    case 'stop': {
      return {
        ok: true,
        commands: [{ t: 0x17 }]
      };
    }

    case 'load_recipe': {
      const slot = clampInt(payload.recipeSlot, 0, 9, 0);
      const rawName = typeof payload.recipeName === 'string' ? payload.recipeName.trim() : 'MasterVark';
      const safeName = (rawName || 'MasterVark').slice(0, 10);

      const inputPauses = Array.isArray(payload.pauses) ? payload.pauses : [];
      const boilPause = inputPauses.find(p => p?.type === 'boil');
      const mashPauses = inputPauses.filter(
        p => p?.type !== 'boil' && p?.type !== 'cooling' && p?.type !== 'whirlpool'
      );

      const mashInTemp = clampInt(
        mashPauses[0]?.targetTempC ?? inputPauses[0]?.targetTempC ?? payload.targetTempC,
        20,
        100,
        55
      );

      const pause = Array.from({ length: 5 }, (_, idx) => {
        const item = mashPauses[idx];
        if (!item) return { temp: 0, time: 0 };
        return {
          temp: clampInt(item.targetTempC, 0, 100, 0),
          time: clampInt(item.durationMin, 0, 240, 0)
        };
      });

      const inputHops = Array.isArray(payload.hops) ? payload.hops : [];
      const hopTimes = inputHops
        .map(h => clampInt(h?.timeRemainingMin ?? h?.additionMinute, 0, 240, 0))
        .filter(t => t > 0)
        .sort((a, b) => b - a);
      const hop_time = [hopTimes[0] ?? 0, hopTimes[1] ?? 0, hopTimes[2] ?? 0];
      const boil_time = clampInt(boilPause?.durationMin ?? Math.max(60, hop_time[0] || 60), 10, 240, 60);

      const commands: HbproWireCommand[] = [
        {
          t: 0x0e,
          p: {
            num: slot,
            var: 0x10,
            val: {
              name: safeName,
              mashin_temp: mashInTemp,
              pause,
              boil_time,
              hop_time
            }
          }
        }
      ];

      // Если в названии есть кириллица, дополнительно обновляем имя в CP1251-формате прошивки Uniholic
      if (/[^\x20-\x7e]/.test(safeName)) {
        const cp1251Bytes = encodeHbproCp1251Bytes(safeName);
        if (cp1251Bytes.length > 0) {
          commands.push({
            t: 0x0e,
            p: {
              num: slot,
              var: 0,
              val: cp1251Bytes
            }
          });
        }
      }

      return { ok: true, commands };
    }
  }
}

export function encodeEngineIoTextPacket(packet: string): string {
  return `${packet.length}:${packet}`;
}
