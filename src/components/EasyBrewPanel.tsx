/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Recipe } from '../types/brewing';
import { EasyBrewConnectionConfig, EasyBrewDpMap, UserBrewery } from '../types/breweryDevice';
import {
  DEFAULT_EASY_BREW_CONFIG,
  EasyBrewDiscoveredDevice,
  EasyBrewProgramStep,
  EasyBrewTelemetry,
  buildEasyBrewPowerDp,
  buildEasyBrewProgramSteps,
  buildEasyBrewTempDp,
  discoverEasyBrewOnLan,
  fetchEasyBrewStatus,
  parseEasyBrewDps,
  roundToEasyBrewWattStep,
  sendEasyBrewControl
} from '../services/easyBrewService';
import { playControllerBeep } from '../services/uniholicService';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Fan,
  Flame,
  Info,
  Pause,
  Play,
  Plus,
  Minus,
  Power,
  Radar,
  RefreshCw,
  Settings,
  SkipForward,
  Sliders,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  ListChecks,
  Thermometer
} from 'lucide-react';

interface EasyBrewPanelProps {
  brewery: UserBrewery;
  recipe: Recipe;
  onUpdateBrewery: (updated: UserBrewery) => void;
}

type EasyBrewUiMode = 'wifi_tuya' | 'assistant_5btn';

export const EasyBrewPanel: React.FC<EasyBrewPanelProps> = ({
  brewery,
  recipe,
  onUpdateBrewery
}) => {
  const initialConfig: EasyBrewConnectionConfig = brewery.easyBrewConfig ?? {
    ...DEFAULT_EASY_BREW_CONFIG,
    variant: brewery.connectionMode === 'simulator' ? 'standalone_5btn' : 'connect_wifi'
  };

  const [uiMode, setUiMode] = useState<EasyBrewUiMode>(
    initialConfig.variant === 'connect_wifi' ? 'wifi_tuya' : 'assistant_5btn'
  );
  const [config, setConfig] = useState<EasyBrewConnectionConfig>(initialConfig);
  const [ip, setIp] = useState(brewery.ip || '192.168.1.100');
  const [port, setPort] = useState(brewery.port || 6668);

  // Реальная телеметрия Tuya (null, пока не получена с физического контроллера)
  const [telemetry, setTelemetry] = useState<EasyBrewTelemetry | null>(null);
  const [lastPingMs, setLastPingMs] = useState<number | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isPollingEnabled, setIsPollingEnabled] = useState(false);
  const [wifiError, setWifiError] = useState<string | null>(null);
  const [commandBanner, setCommandBanner] = useState<{ type: 'ok' | 'warn'; text: string } | null>(null);
  const [isSendingCmd, setIsSendingCmd] = useState(false);

  // Сканирование сети UDP 6666/6667
  const [isScanning, setIsScanning] = useState(false);
  const [discovered, setDiscovered] = useState<EasyBrewDiscoveredDevice[]>([]);
  const [showDpEditor, setShowDpEditor] = useState(false);
  const [showSettingsDrawer, setShowSettingsDrawer] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Локальный ассистент варки для 5-кнопочной Easy Brew (работает 100% офлайн)
  const programSteps: EasyBrewProgramStep[] = useMemo(
    () => buildEasyBrewProgramSteps(recipe, brewery.heaterPowerWatt || 2500, brewery.boilPowerPercent || 85),
    [recipe, brewery.heaterPowerWatt, brewery.boilPowerPercent]
  );
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [assistantRunning, setAssistantRunning] = useState(false);
  const [assistantRemainingSec, setAssistantRemainingSec] = useState(0);
  const [checkedNotes, setCheckedNotes] = useState<Record<string, boolean>>({});
  const [alertedHops, setAlertedHops] = useState<Record<string, boolean>>({});
  const endTimestampRef = useRef<number | null>(null);

  const activeStep = programSteps[Math.min(activeStepIdx, programSteps.length - 1)];

  // Синхронизация конфигурации при смене пивоварни
  useEffect(() => {
    const nextCfg = brewery.easyBrewConfig ?? { ...DEFAULT_EASY_BREW_CONFIG };
    setConfig(nextCfg);
    setIp(brewery.ip || '192.168.1.100');
    setPort(brewery.port || 6668);
    setUiMode(nextCfg.variant === 'connect_wifi' ? 'wifi_tuya' : 'assistant_5btn');
    setTelemetry(null);
    setIsPollingEnabled(false);
    setWifiError(null);
    setCommandBanner(null);
  }, [brewery.id]);

  // Сброс индекса шага при смене рецепта
  useEffect(() => {
    setActiveStepIdx(0);
    setAssistantRunning(false);
    endTimestampRef.current = null;
    const firstDur = (programSteps[0]?.durationMin || 0) * 60;
    setAssistantRemainingSec(firstDur);
    setCheckedNotes({});
    setAlertedHops({});
  }, [recipe.id]);

  const persistEasyBrewConfig = (
    nextConfig: EasyBrewConnectionConfig,
    nextIp = ip,
    nextPort = port
  ) => {
    setConfig(nextConfig);
    onUpdateBrewery({
      ...brewery,
      ip: nextIp.trim(),
      port: Number(nextPort) || 6668,
      connectionMode: nextConfig.variant === 'connect_wifi' ? 'sta' : brewery.connectionMode,
      easyBrewConfig: nextConfig,
      updatedAt: new Date().toISOString()
    });
  };

  // Опрос реальной телеметрии Tuya
  const handleReadStatus = async (silent = false) => {
    if (!silent) {
      setIsConnecting(true);
      setWifiError(null);
    }
    const res = await fetchEasyBrewStatus(ip, port, config);
    if (!silent) setIsConnecting(false);

    if (!res.success || !res.data) {
      setIsPollingEnabled(false);
      setWifiError(res.error || 'Не удалось прочитать данные с Easy Brew Connect.');
      if (!silent) {
        setCommandBanner({ type: 'warn', text: res.error || 'Easy Brew Connect не ответила.' });
      }
      return;
    }

    const parsed = parseEasyBrewDps(res.data.dps || {}, config.dpMap, brewery.heaterPowerWatt || 2500);
    setTelemetry(parsed);
    setLastPingMs(res.pingMs ?? null);
    setLastUpdatedAt(new Date().toLocaleTimeString('ru-RU'));
    setWifiError(null);
    setIsPollingEnabled(true);
    if (!silent) {
      if (soundEnabled) playControllerBeep(1800, 0.08, 2);
      const tStr = parsed.currentTempC !== undefined ? ` Датчик: ${parsed.currentTempC.toFixed(1)}°C.` : '';
      setCommandBanner({
        type: 'ok',
        text: `Связь с Easy Brew Connect установлена (${res.pingMs ?? 0} мс).${tStr}`
      });
    }
  };

  // Автоматический опрос раз в 3 секунды, только когда соединение подтверждено
  useEffect(() => {
    if (!isPollingEnabled || uiMode !== 'wifi_tuya') return;
    const timer = setInterval(() => {
      void handleReadStatus(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [isPollingEnabled, uiMode, ip, port, config]);

  // Автопоиск Easy Brew Connect (Tuya UDP 6666/6667)
  const handleDiscover = async () => {
    setIsScanning(true);
    setWifiError(null);
    setDiscovered([]);
    const res = await discoverEasyBrewOnLan(3500);
    setIsScanning(false);

    if (!res.success || !res.data) {
      setWifiError(res.error || 'Ошибка сканирования локальной сети.');
      return;
    }

    setDiscovered(res.data.devices);
    if (res.data.devices.length === 0) {
      setWifiError(
        'Устройства Tuya / Easy Brew Connect в локальной сети не обнаружены. Убедитесь, что котёл подключен к той же сети Wi-Fi 2.4 ГГц и привязан в Smart Life / Tuya Smart. Если на пульте нет значка Wi-Fi, используйте вкладку «Пульт-ассистент (5 кнопок)».'
      );
    }
  };

  // Отправка реальной команды DPS — никогда не подменяем состояние при отказе!
  const dispatchEasyBrewDps = async (dps: Record<string, unknown>, actionLabel: string) => {
    setIsSendingCmd(true);
    const res = await sendEasyBrewControl(ip, port, config, dps);
    setIsSendingCmd(false);

    if (!res.success) {
      setCommandBanner({
        type: 'warn',
        text: `Команда «${actionLabel}» не выполнена: ${res.error || 'отказ контроллера'}`
      });
      return;
    }

    if (soundEnabled) playControllerBeep(1600, 0.07, 1);
    setCommandBanner({
      type: 'ok',
      text: `Команда «${actionLabel}» отправлена на Easy Brew.`
    });

    if (res.data?.dps && Object.keys(res.data.dps).length > 0) {
      setTelemetry(parseEasyBrewDps(res.data.dps, config.dpMap, brewery.heaterPowerWatt || 2500));
    } else {
      void handleReadStatus(true);
    }
  };

  const handleLoadStepToWifiController = async (step: EasyBrewProgramStep) => {
    const dps: Record<string, unknown> = {
      [config.dpMap.power]: true,
      ...buildEasyBrewTempDp(step.targetTempC, config.dpMap),
      ...buildEasyBrewPowerDp(step.powerWatt, config.dpMap, brewery.heaterPowerWatt || 2500),
      [config.dpMap.pump]: step.pumpOn,
      [config.dpMap.timer]: step.durationMin
    };
    await dispatchEasyBrewDps(dps, `Шаг ${step.stepCode}: ${step.targetTempC}°C / ${step.powerWatt} Вт / ${step.durationMin} мин`);
  };

  // Стабильный таймер ассистента на абсолютных метках времени (без дрейфа при сне экрана)
  useEffect(() => {
    if (!assistantRunning) return;
    const tick = () => {
      if (!endTimestampRef.current) return;
      const left = Math.max(0, Math.ceil((endTimestampRef.current - Date.now()) / 1000));
      setAssistantRemainingSec(left);

      // Звуковые напоминания внесения хмеля на шаге кипячения
      if (activeStep?.hopAlerts?.length) {
        const leftMin = Math.ceil(left / 60);
        for (const hop of activeStep.hopAlerts) {
          const hopKey = `${activeStep.stepCode}_${hop.name}_${hop.atRemainingMin}`;
          if (!alertedHops[hopKey] && leftMin <= hop.atRemainingMin && left > 0) {
            setAlertedHops((prev) => ({ ...prev, [hopKey]: true }));
            if (soundEnabled) playControllerBeep(2100, 0.22, 3);
            setCommandBanner({
              type: 'ok',
              text: `⏰ Внесите хмель: ${hop.name} (${hop.weightG} г) — осталось ${hop.atRemainingMin} мин!`
            });
          }
        }
      }

      if (left <= 0) {
        setAssistantRunning(false);
        endTimestampRef.current = null;
        if (soundEnabled) playControllerBeep(1900, 0.25, 4);
        setCommandBanner({
          type: 'ok',
          text: `Этап ${activeStep.stepCode} («${activeStep.name}») завершён! Переключите шаг на пульте Easy Brew.`
        });
      }
    };

    const interval = setInterval(tick, 500);
    const onVis = () => tick();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [assistantRunning, activeStep, alertedHops, soundEnabled]);

  const selectAssistantStep = (idx: number) => {
    const safeIdx = Math.max(0, Math.min(programSteps.length - 1, idx));
    setActiveStepIdx(safeIdx);
    setAssistantRunning(false);
    endTimestampRef.current = null;
    setAssistantRemainingSec((programSteps[safeIdx]?.durationMin || 0) * 60);
  };

  const toggleAssistantTimer = () => {
    if (assistantRunning) {
      setAssistantRunning(false);
      endTimestampRef.current = null;
      if (soundEnabled) playControllerBeep(1100, 0.1, 1);
      return;
    }
    const startSec = assistantRemainingSec > 0 ? assistantRemainingSec : (activeStep.durationMin || 1) * 60;
    setAssistantRemainingSec(startSec);
    endTimestampRef.current = Date.now() + startSec * 1000;
    setAssistantRunning(true);
    if (soundEnabled) playControllerBeep(1700, 0.1, 2);
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const updateDpField = (field: keyof EasyBrewDpMap, value: string | number) => {
    const nextMap: EasyBrewDpMap = { ...config.dpMap, [field]: value } as EasyBrewDpMap;
    persistEasyBrewConfig({ ...config, dpMap: nextMap });
  };

  // Отображаемые значения на реплике дисплея Easy Brew
  const isWifiMode = uiMode === 'wifi_tuya';
  const displayTemp = isWifiMode
    ? telemetry?.currentTempC !== undefined
      ? `${telemetry.currentTempC.toFixed(1)}°C`
      : '—.—'
    : `${activeStep.targetTempC}°C`;
  const displayTargetTemp = isWifiMode
    ? telemetry?.targetTempC !== undefined
      ? `${telemetry.targetTempC.toFixed(1)}°C`
      : '—'
    : `${activeStep.targetTempC}°C`;
  const displayWatt = isWifiMode
    ? telemetry?.heaterPowerWatt !== undefined
      ? `${telemetry.heaterPowerWatt} Вт`
      : '—'
    : `${activeStep.powerWatt} Вт`;
  const displayPumpOn = isWifiMode ? Boolean(telemetry?.pumpOn) : activeStep.pumpOn;
  const displayPowerOn = isWifiMode ? Boolean(telemetry?.powerOn) : assistantRunning;
  const displayTimer = isWifiMode
    ? telemetry?.timerMinutes !== undefined
      ? `${telemetry.timerMinutes} мин`
      : '—'
    : formatTimer(assistantRemainingSec);

  return (
    <div className="space-y-4 sm:space-y-5 w-full min-w-0">
      {/* Переключатель режима Easy Brew: Wi-Fi Connect vs 5-кнопочный офлайн ассистент */}
      <div className="bg-white dark:bg-stone-900 rounded-2xl p-3 sm:p-4 border border-stone-200 dark:border-stone-800 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => {
              setUiMode('wifi_tuya');
              persistEasyBrewConfig({ ...config, variant: 'connect_wifi' });
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition-all cursor-pointer ${
              uiMode === 'wifi_tuya'
                ? 'bg-stone-900 dark:bg-amber-500 text-white dark:text-stone-950 shadow-xs'
                : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
            }`}
          >
            <Wifi className="w-3.5 h-3.5" />
            <span>Wi-Fi Connect (Tuya)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setUiMode('assistant_5btn');
              setIsPollingEnabled(false);
              persistEasyBrewConfig({ ...config, variant: 'standalone_5btn' });
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition-all cursor-pointer ${
              uiMode === 'assistant_5btn'
                ? 'bg-amber-500 text-white shadow-xs'
                : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
            }`}
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>Пульт-ассистент (5 кнопок)</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className="px-2.5 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 text-xs font-bold flex items-center gap-1 cursor-pointer"
            title="Звуковой сигнал шагов и хмеля"
          >
            {soundEnabled ? <Volume2 className="w-3.5 h-3.5 text-emerald-500" /> : <VolumeX className="w-3.5 h-3.5 text-stone-400" />}
            <span>{soundEnabled ? 'Звук ВКЛ' : 'Звук ВЫКЛ'}</span>
          </button>

          {uiMode === 'wifi_tuya' && (
            <button
              type="button"
              onClick={() => setShowDpEditor((v) => !v)}
              className="px-2.5 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Sliders className="w-3.5 h-3.5 text-amber-500" />
              <span>Калибровка DP</span>
            </button>
          )}
        </div>
      </div>

      {/* Информационная плашка про реальное железо Easy Brew */}
      {uiMode === 'assistant_5btn' && (
        <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-xs text-amber-950 dark:text-amber-200 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-black">Режим полного сопровождения 5-кнопочной панели Easy Brew (работает 100% офлайн)</div>
            <p className="text-[11px] leading-relaxed text-amber-900/90 dark:text-amber-200/80">
              МастерВарка пересчитала рецепт «{recipe.name}» в точные шаги <b>S1–S{programSteps.length}</b> с мощностью шагом <b>100 Вт</b> и защитой от пригорания на затирании. Если на вашей чёрной панели есть значок Wi-Fi (версия Connect), переключитесь выше на <b>«Wi-Fi Connect (Tuya)»</b>.
            </p>
          </div>
        </div>
      )}

      {/* Уведомления о командах / ошибках */}
      {commandBanner && (
        <div
          className={`p-3 rounded-2xl border text-xs font-bold flex items-center justify-between gap-2 ${
            commandBanner.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-200'
              : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {commandBanner.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            )}
            <span className="leading-snug">{commandBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setCommandBanner(null)}
            className="px-2 py-0.5 rounded-lg hover:bg-black/10 cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>
      )}

      {/* Секция настройки и автопоиска Tuya Wi-Fi для Easy Brew Connect */}
      {uiMode === 'wifi_tuya' && (
        <div className="bg-white dark:bg-stone-900 rounded-2xl p-4 border border-stone-200 dark:border-stone-800 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {telemetry ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 text-xs font-bold border border-emerald-300 dark:border-emerald-700">
                  <Wifi className="w-3.5 h-3.5" />
                  <span>Телеметрия Tuya активна ({lastPingMs ?? 0} мс)</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300 text-xs font-bold border border-rose-300 dark:border-rose-700">
                  <WifiOff className="w-3.5 h-3.5" />
                  <span>Нет данных от Easy Brew Connect</span>
                </span>
              )}
              {lastUpdatedAt && (
                <span className="text-[11px] text-stone-500 font-mono">обн. {lastUpdatedAt}</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDiscover}
                disabled={isScanning}
                className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Radar className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                <span>{isScanning ? 'Поиск (UDP 6666/6667)...' : 'Найти Easy Brew в сети'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleReadStatus(false)}
                disabled={isConnecting}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Activity className={`w-3.5 h-3.5 ${isConnecting ? 'animate-spin' : ''}`} />
                <span>{isConnecting ? 'Опрос...' : 'Подключиться и прочитать'}</span>
              </button>
            </div>
          </div>

          {discovered.length > 0 && (
            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-1.5">
              <div className="text-[11px] font-bold text-emerald-900 dark:text-emerald-200">
                Найденные устройства Tuya в локальной сети ({discovered.length}):
              </div>
              <div className="flex flex-wrap gap-2">
                {discovered.map((d) => (
                  <button
                    key={d.gwId}
                    type="button"
                    onClick={() => {
                      const nextVer = d.version === '3.4' || d.version === '3.5' ? d.version : '3.3';
                      setIp(d.ip);
                      setPort(d.port || 6668);
                      persistEasyBrewConfig({ ...config, deviceId: d.gwId, protocolVersion: nextVer }, d.ip, d.port || 6668);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-stone-800 border border-emerald-300 dark:border-emerald-700 text-xs font-mono text-stone-900 dark:text-stone-100 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 cursor-pointer"
                  >
                    {d.ip} • ID: {d.gwId} • v{d.version}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-stone-600 dark:text-stone-400">IP-адрес в Wi-Fi</span>
              <input
                type="text"
                value={ip}
                onChange={(e) => setIp(e.target.value)}
                onBlur={() => persistEasyBrewConfig(config, ip, port)}
                placeholder="192.168.1.100"
                className="w-full px-2.5 py-1.5 rounded-xl bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 text-xs font-mono font-bold text-stone-900 dark:text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-stone-600 dark:text-stone-400">Порт TCP</span>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                onBlur={() => persistEasyBrewConfig(config, ip, port)}
                className="w-full px-2.5 py-1.5 rounded-xl bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 text-xs font-mono font-bold text-stone-900 dark:text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-stone-600 dark:text-stone-400">Device ID (Tuya)</span>
              <input
                type="text"
                value={config.deviceId || ''}
                onChange={(e) => setConfig({ ...config, deviceId: e.target.value })}
                onBlur={() => persistEasyBrewConfig(config)}
                placeholder="bf..."
                className="w-full px-2.5 py-1.5 rounded-xl bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 text-xs font-mono font-bold text-stone-900 dark:text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-stone-600 dark:text-stone-400">Local Key (16 симв.)</span>
              <input
                type="password"
                value={config.localKey || ''}
                onChange={(e) => setConfig({ ...config, localKey: e.target.value })}
                onBlur={() => persistEasyBrewConfig(config)}
                placeholder="16 символов"
                className="w-full px-2.5 py-1.5 rounded-xl bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 text-xs font-mono font-bold text-stone-900 dark:text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-stone-600 dark:text-stone-400">Протокол</span>
              <select
                value={config.protocolVersion}
                onChange={(e) => {
                  const v = (e.target.value === '3.4' || e.target.value === '3.5' ? e.target.value : '3.3');
                  persistEasyBrewConfig({ ...config, protocolVersion: v });
                }}
                className="w-full px-2.5 py-1.5 rounded-xl bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 text-xs font-bold text-stone-900 dark:text-white"
              >
                <option value="3.3">Tuya v3.3 (TCP локально)</option>
                <option value="3.4">Tuya v3.4</option>
                <option value="3.5">Tuya v3.5</option>
              </select>
            </label>
          </div>

          {wifiError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="leading-snug">{wifiError}</span>
            </div>
          )}

          {/* Калибровка карты DP-точек для точного соответствия прошивке 30/40/50/70л */}
          {showDpEditor && (
            <div className="pt-3 border-t border-stone-200 dark:border-stone-800 space-y-2.5">
              <div className="text-xs font-black text-stone-800 dark:text-stone-200">
                Карта DP-точек Tuya (настройка под конкретную ревизию 30/40/50/70 л)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                {(
                  [
                    ['power', 'Питание (bool)'],
                    ['mode', 'Режим'],
                    ['targetTemp', 'Цел. темп.'],
                    ['currentTemp', 'Тек. темп.'],
                    ['heaterPower', 'Мощность'],
                    ['pump', 'Насос (bool)'],
                    ['timer', 'Таймер'],
                    ['status', 'Статус']
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="space-y-0.5">
                    <span className="text-stone-500 font-bold">{label}</span>
                    <input
                      type="text"
                      value={config.dpMap[key]}
                      onChange={(e) => updateDpField(key, e.target.value)}
                      className="w-full px-2 py-1 rounded-lg bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 font-mono text-xs"
                    />
                  </label>
                ))}
                <label className="space-y-0.5">
                  <span className="text-stone-500 font-bold">Множитель темп.</span>
                  <select
                    value={config.dpMap.tempScale}
                    onChange={(e) => updateDpField('tempScale', Number(e.target.value) === 1 ? 1 : 10)}
                    className="w-full px-2 py-1 rounded-lg bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 text-xs"
                  >
                    <option value={10}>×10 (650 = 65.0°C)</option>
                    <option value={1}>×1 (65 = 65°C)</option>
                  </select>
                </label>
                <label className="space-y-0.5">
                  <span className="text-stone-500 font-bold">Ед. мощности</span>
                  <select
                    value={config.dpMap.powerUnit}
                    onChange={(e) => updateDpField('powerUnit', e.target.value === 'percent' ? 'percent' : 'watt')}
                    className="w-full px-2 py-1 rounded-lg bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 text-xs"
                  >
                    <option value="watt">Ватты (Вт)</option>
                    <option value="percent">Проценты (%)</option>
                  </select>
                </label>
              </div>
              {telemetry?.rawDps && Object.keys(telemetry.rawDps).length > 0 && (
                <div className="p-2.5 rounded-xl bg-stone-100 dark:bg-stone-950 font-mono text-[11px] text-stone-700 dark:text-stone-300 break-all">
                  <b>Сырой ответ DPS:</b> {JSON.stringify(telemetry.rawDps)}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ТОЧНАЯ ВИЗУАЛЬНАЯ РЕПЛИКА 5-КНОПОЧНОГО ЧЁРНОГО СЕНСОРНОГО ПУЛЬТА EASY BREW */}
      <div className="bg-neutral-950 rounded-[28px] p-5 sm:p-8 border-2 border-neutral-800 shadow-2xl max-w-2xl mx-auto text-white select-none">
        {/* Верхний цифровой LED-дисплей */}
        <div className="rounded-2xl bg-black/90 border border-neutral-800 p-4 sm:p-5 grid grid-cols-2 sm:grid-cols-4 gap-4 items-center">
          <div className="space-y-0.5">
            <div className="text-[10px] uppercase tracking-wider text-neutral-500 font-bold flex items-center gap-1">
              <Thermometer className="w-3 h-3 text-cyan-400" />
              <span>{isWifiMode ? 'Факт' : 'Цель шага'}</span>
            </div>
            <div className="font-mono text-2xl sm:text-3xl font-black text-cyan-300 tracking-tight">
              {displayTemp}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[10px] uppercase tracking-wider text-neutral-500 font-bold">
              {isWifiMode ? 'Уставка' : `Шаг (${activeStep.stepCode})`}
            </div>
            <div className="font-mono text-2xl sm:text-3xl font-black text-amber-300">
              {isWifiMode ? displayTargetTemp : `${activeStep.stepCode}`}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[10px] uppercase tracking-wider text-neutral-500 font-bold flex items-center gap-1">
              <Flame className="w-3 h-3 text-orange-400" />
              <span>ТЭН</span>
            </div>
            <div className="font-mono text-xl sm:text-2xl font-black text-orange-300">
              {displayWatt}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[10px] uppercase tracking-wider text-neutral-500 font-bold flex items-center gap-1">
              <Clock className="w-3 h-3 text-emerald-400" />
              <span>Таймер</span>
            </div>
            <div className="font-mono text-xl sm:text-2xl font-black text-emerald-300">
              {displayTimer}
            </div>
          </div>
        </div>

        {/* Статусная строка */}
        <div className="mt-3 flex items-center justify-between text-[11px] font-bold text-neutral-400 px-1 gap-2 flex-wrap">
          <span className="truncate">
            {isWifiMode
              ? telemetry
                ? `Онлайн • ${telemetry.statusRaw || (displayPowerOn ? 'Работа' : 'Ожидание')}`
                : 'Ожидание реальной телеметрии Tuya...'
              : `${activeStep.stepCode}: ${activeStep.name}`}
          </span>
          <span className="flex items-center gap-2 shrink-0">
            <span className={displayPumpOn ? 'text-cyan-300' : 'text-neutral-600'}>
              ● НАСОС {displayPumpOn ? 'ВКЛ' : 'ВЫКЛ'}
            </span>
            <span className={displayPowerOn ? 'text-emerald-300' : 'text-neutral-600'}>
              ● {displayPowerOn ? 'АКТИВНО' : 'СТОП'}
            </span>
          </span>
        </div>

        {/* 5 сенсорных кнопок в точном порядке с фото: (+)  (−)  (Насос)  (⚙)  (⏻ / ⏯) */}
        <div className="mt-7 mb-5 flex items-center justify-center gap-3 sm:gap-7">
          <button
            type="button"
            disabled={isWifiMode && (isSendingCmd || !telemetry)}
            onClick={() => {
              if (isWifiMode) {
                const nextT = Math.min(100, Math.round((telemetry?.targetTempC ?? 65) + 1));
                void dispatchEasyBrewDps(buildEasyBrewTempDp(nextT, config.dpMap), `Температура ${nextT}°C`);
              } else {
                selectAssistantStep(activeStepIdx + 1);
              }
            }}
            className="w-12 h-12 sm:w-14 sm:h-14 rounded-full border-2 border-neutral-400/80 hover:border-white hover:bg-white/10 active:scale-95 transition-all flex items-center justify-center disabled:opacity-35 cursor-pointer"
            title={isWifiMode ? 'Увеличить температуру на +1°C' : 'Следующий шаг S1–S9'}
          >
            <Plus className="w-6 h-6 text-neutral-100" />
          </button>

          <button
            type="button"
            disabled={isWifiMode && (isSendingCmd || !telemetry)}
            onClick={() => {
              if (isWifiMode) {
                const nextT = Math.max(0, Math.round((telemetry?.targetTempC ?? 65) - 1));
                void dispatchEasyBrewDps(buildEasyBrewTempDp(nextT, config.dpMap), `Температура ${nextT}°C`);
              } else {
                selectAssistantStep(activeStepIdx - 1);
              }
            }}
            className="w-12 h-12 sm:w-14 sm:h-14 rounded-full border-2 border-neutral-400/80 hover:border-white hover:bg-white/10 active:scale-95 transition-all flex items-center justify-center disabled:opacity-35 cursor-pointer"
            title={isWifiMode ? 'Уменьшить температуру на −1°C' : 'Предыдущий шаг S1–S9'}
          >
            <Minus className="w-6 h-6 text-neutral-100" />
          </button>

          <button
            type="button"
            disabled={isWifiMode && (isSendingCmd || !telemetry)}
            onClick={() => {
              if (isWifiMode) {
                const nextPump = !telemetry?.pumpOn;
                void dispatchEasyBrewDps({ [config.dpMap.pump]: nextPump }, nextPump ? 'Насос ВКЛ' : 'Насос ВЫКЛ');
              } else {
                setCommandBanner({
                  type: 'ok',
                  text: activeStep.pumpOn
                    ? `На шаге ${activeStep.stepCode} нажмите «Насос» на панели Easy Brew (ВКЛ).`
                    : `На шаге ${activeStep.stepCode} насос должен быть ВЫКЛ.`
                });
              }
            }}
            className={`w-12 h-12 sm:w-14 sm:h-14 rounded-full border-2 transition-all active:scale-95 flex items-center justify-center disabled:opacity-35 cursor-pointer ${
              displayPumpOn
                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200 shadow-[0_0_16px_rgba(34,211,238,0.35)]'
                : 'border-neutral-400/80 text-neutral-100 hover:border-white hover:bg-white/10'
            }`}
            title="Циркуляционный насос"
          >
            <Fan className={`w-6 h-6 ${displayPumpOn ? 'animate-spin' : ''}`} style={{ animationDuration: '3s' }} />
          </button>

          <button
            type="button"
            onClick={() => setShowSettingsDrawer((v) => !v)}
            className={`w-12 h-12 sm:w-14 sm:h-14 rounded-full border-2 transition-all active:scale-95 flex items-center justify-center cursor-pointer ${
              showSettingsDrawer
                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                : 'border-neutral-400/80 text-neutral-100 hover:border-white hover:bg-white/10'
            }`}
            title="Настройки мощности (шаг 100 Вт) и параметров"
          >
            <Settings className="w-6 h-6" />
          </button>

          <button
            type="button"
            disabled={isWifiMode && (isSendingCmd || !telemetry)}
            onClick={() => {
              if (isWifiMode) {
                const nextPower = !telemetry?.powerOn;
                void dispatchEasyBrewDps({ [config.dpMap.power]: nextPower }, nextPower ? 'Старт / Питание ВКЛ' : 'Пауза / Стоп');
              } else {
                toggleAssistantTimer();
              }
            }}
            className={`w-12 h-12 sm:w-14 sm:h-14 rounded-full border-2 transition-all active:scale-95 flex items-center justify-center disabled:opacity-35 cursor-pointer ${
              displayPowerOn
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.35)]'
                : 'border-neutral-400/80 text-neutral-100 hover:border-white hover:bg-white/10'
            }`}
            title={isWifiMode ? 'Питание / Старт / Пауза' : 'Запустить / поставить на паузу таймер текущего шага'}
          >
            {isWifiMode ? (
              <Power className="w-6 h-6" />
            ) : assistantRunning ? (
              <Pause className="w-6 h-6" />
            ) : (
              <Play className="w-6 h-6 ml-0.5" />
            )}
          </button>
        </div>

        {/* Выдвижная панель быстрой регулировки мощности (шаг 100 Вт) */}
        {showSettingsDrawer && isWifiMode && (
          <div className="mb-4 p-3 rounded-xl bg-neutral-900 border border-neutral-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-neutral-300">Мощность ТЭНа (шаг 100 Вт):</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!telemetry || isSendingCmd}
                onClick={() => {
                  const nextW = roundToEasyBrewWattStep((telemetry?.heaterPowerWatt ?? 1500) - 100, brewery.heaterPowerWatt || 2500);
                  void dispatchEasyBrewDps(buildEasyBrewPowerDp(nextW, config.dpMap, brewery.heaterPowerWatt || 2500), `Мощность ${nextW} Вт`);
                }}
                className="px-2.5 py-1 rounded-lg bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40 font-mono font-bold cursor-pointer"
              >
                −100 Вт
              </button>
              <span className="font-mono font-black text-amber-300 min-w-[72px] text-center">
                {telemetry?.heaterPowerWatt ?? '—'} Вт
              </span>
              <button
                type="button"
                disabled={!telemetry || isSendingCmd}
                onClick={() => {
                  const nextW = roundToEasyBrewWattStep((telemetry?.heaterPowerWatt ?? 1500) + 100, brewery.heaterPowerWatt || 2500);
                  void dispatchEasyBrewDps(buildEasyBrewPowerDp(nextW, config.dpMap, brewery.heaterPowerWatt || 2500), `Мощность ${nextW} Вт`);
                }}
                className="px-2.5 py-1 rounded-lg bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40 font-mono font-bold cursor-pointer"
              >
                +100 Вт
              </button>
            </div>
          </div>
        )}

        {/* Фирменный логотип как на стекле панели пользователя */}
        <div className="text-center tracking-[0.28em] font-black text-xl sm:text-2xl text-neutral-200/95">
          EASY BREW
        </div>
      </div>

      {/* ПРОГРАММА РЕЦЕПТА S1..S9 (для отправки на Easy Brew Connect ИЛИ ручного ввода по шагам) */}
      <div className="bg-white dark:bg-stone-900 rounded-2xl p-4 sm:p-5 border border-stone-200 dark:border-stone-800 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm sm:text-base font-black text-stone-900 dark:text-white">
              Программа варки Easy Brew (S1–S{programSteps.length}) — «{recipe.name}»
            </h3>
            <p className="text-[11px] text-stone-500">
              Мощность подобрана шагом 100 Вт (затирание снижено до ~60%, чтобы солод не пригорал на дне).
            </p>
          </div>
          {!isWifiMode && activeStepIdx < programSteps.length - 1 && (
            <button
              type="button"
              onClick={() => selectAssistantStep(activeStepIdx + 1)}
              className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
            >
              <span>Следующий шаг ({programSteps[activeStepIdx + 1].stepCode})</span>
              <SkipForward className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {programSteps.map((step, idx) => {
            const isActive = idx === activeStepIdx;
            return (
              <div
                key={step.stepCode}
                onClick={() => selectAssistantStep(idx)}
                className={`p-3 rounded-2xl border transition-all cursor-pointer space-y-2 ${
                  isActive
                    ? 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-500 ring-2 ring-amber-500/20'
                    : 'bg-stone-50 dark:bg-stone-800/50 border-stone-200 dark:border-stone-700 hover:border-stone-400'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2 py-0.5 rounded-md bg-stone-900 dark:bg-amber-500 text-white dark:text-stone-950 font-mono text-[11px] font-black">
                    {step.stepCode}
                  </span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${step.pumpOn ? 'bg-cyan-100 dark:bg-cyan-950 text-cyan-800 dark:text-cyan-300' : 'bg-stone-200 dark:bg-stone-700 text-stone-600 dark:text-stone-300'}`}>
                    {step.pumpOn ? 'Насос ВКЛ' : 'Насос ВЫКЛ'}
                  </span>
                </div>

                <div className="font-extrabold text-xs text-stone-900 dark:text-white leading-snug">
                  {step.name}
                </div>

                <div className="grid grid-cols-3 gap-1 text-center font-mono text-[11px] bg-white/80 dark:bg-stone-900/70 p-1.5 rounded-xl border border-stone-200/70 dark:border-stone-700/70">
                  <div>
                    <div className="text-[9px] text-stone-400 font-sans">TEMP</div>
                    <div className="font-black text-stone-900 dark:text-white">{step.targetTempC}°C</div>
                  </div>
                  <div>
                    <div className="text-[9px] text-stone-400 font-sans">TIMER</div>
                    <div className="font-black text-stone-900 dark:text-white">{step.durationMin} м</div>
                  </div>
                  <div>
                    <div className="text-[9px] text-stone-400 font-sans">POWER</div>
                    <div className="font-black text-orange-600 dark:text-orange-400">{step.powerWatt} Вт</div>
                  </div>
                </div>

                <div className="text-[10px] text-stone-500 dark:text-stone-400 font-medium leading-snug">
                  {step.buttonHint}
                </div>

                {step.hopAlerts.length > 0 && (
                  <div className="pt-1 border-t border-stone-200/60 dark:border-stone-700/60 space-y-0.5">
                    {step.hopAlerts.map((h, hIdx) => (
                      <div key={hIdx} className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                        • {h.atRemainingMin} мин: {h.name} ({h.weightG} г)
                      </div>
                    ))}
                  </div>
                )}

                {isWifiMode && (
                  <button
                    type="button"
                    disabled={!telemetry || isSendingCmd}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleLoadStepToWifiController(step);
                    }}
                    className="w-full py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-[11px] font-black flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Отправить {step.stepCode} на котёл</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Чек-лист активного шага */}
        {activeStep.operatorNotes.length > 0 && (
          <div className="p-3.5 rounded-2xl bg-stone-50 dark:bg-stone-800/60 border border-stone-200 dark:border-stone-700 space-y-2">
            <div className="text-xs font-black text-stone-900 dark:text-white">
              Действия пивовара на шаге {activeStep.stepCode} («{activeStep.name}»):
            </div>
            {activeStep.operatorNotes.map((note, idx) => {
              const key = `${activeStep.stepCode}_${idx}`;
              const done = Boolean(checkedNotes[key]);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setCheckedNotes((prev) => ({ ...prev, [key]: !prev[key] }))}
                  className={`w-full text-left flex items-start gap-2.5 text-xs p-2 rounded-xl transition-colors cursor-pointer ${
                    done ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 line-through' : 'hover:bg-stone-200/50 dark:hover:bg-stone-700/50 text-stone-700 dark:text-stone-300'
                  }`}
                >
                  <span className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 mt-0.5 ${done ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-stone-400'}`}>
                    {done && <Check className="w-3 h-3 stroke-[3]" />}
                  </span>
                  <span className="leading-snug">{note}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
