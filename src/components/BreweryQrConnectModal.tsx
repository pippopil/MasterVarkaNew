/**
 * @license
 * Copyright (c) 2026 MasterVarka. All rights reserved.
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  QrCode,
  Camera,
  CameraOff,
  Globe,
  CheckCircle2,
  AlertTriangle,
  Link2,
  ClipboardPaste
} from 'lucide-react';
import { parseBreweryAddress } from '../utils/breweryAddress';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  initialAddress?: string;
  onConnectAddress: (addressUrl: string, openWebConsole: boolean) => void;
}

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

export const BreweryQrConnectModal: React.FC<Props> = ({
  isOpen,
  onClose,
  initialAddress = '',
  onConnectAddress
}) => {
  const [inputValue, setInputValue] = useState(initialAddress);
  const [openWebConsole, setOpenWebConsole] = useState(true);
  const [isScanning, setIsScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (isOpen) {
      setInputValue(initialAddress && !initialAddress.startsWith('192.168.4.1') ? initialAddress : '');
      setValidationError(null);
      setCameraError(null);
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [isOpen, initialAddress]);

  const stopCamera = () => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setIsScanning(false);
  };

  const startCameraScan = async () => {
    setCameraError(null);
    setValidationError(null);

    const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Камера недоступна в этом браузере. Отсканируйте QR-код штатной камерой телефона, скопируйте ссылку (например http://01.hbpro.ru/device/...) и вставьте её в поле ниже.'
      );
      return;
    }
    if (!Detector) {
      setCameraError(
        'Встроенный распознаватель QR (BarcodeDetector) не поддерживается этим браузером. Скопируйте ссылку из адресной строки браузера после сканирования QR-кода и вставьте её ниже.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      streamRef.current = stream;
      setIsScanning(true);

      // Ждём монтирования <video>
      window.setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play().catch(() => {});
        }
      }, 60);

      const detector = new Detector({ formats: ['qr_code'] });
      scanTimerRef.current = window.setInterval(async () => {
        const video = videoRef.current;
        if (!video || video.readyState < 2) return;
        try {
          const codes = await detector.detect(video);
          const raw = codes.find((c) => c.rawValue && c.rawValue.trim().length > 0)?.rawValue?.trim();
          if (raw) {
            setInputValue(raw);
            stopCamera();
            const parsed = parseBreweryAddress(raw, 80);
            if (parsed.valid) {
              onConnectAddress(parsed.fullUrl, true);
              onClose();
            } else {
              setValidationError('QR-код считан, но строка не похожа на ссылку автоматики или MAC-адрес.');
            }
          }
        } catch {
          // пропускаем одиночный кадр
        }
      }, 350);
    } catch (err: unknown) {
      stopCamera();
      setCameraError(
        err instanceof Error
          ? `Нет доступа к камере (${err.message}). Вы можете просто вставить ссылку из браузера ниже.`
          : 'Нет доступа к камере. Вставьте ссылку из браузера ниже.'
      );
    }
  };

  const handlePasteFromClipboard = async () => {
    setValidationError(null);
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        setInputValue(text.trim());
      }
    } catch {
      setValidationError('Не удалось прочитать буфер обмена автоматически — вставьте ссылку вручную в поле.');
    }
  };

  const parsedPreview = inputValue.trim() ? parseBreweryAddress(inputValue, 80) : null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseBreweryAddress(inputValue, 80);
    if (!parsed.valid) {
      setValidationError(
        'Введите корректную ссылку (например http://01.hbpro.ru/device/F4CFA2F60274/ или 192.168.1.50) либо 12-значный MAC-адрес контроллера.'
      );
      return;
    }
    stopCamera();
    onConnectAddress(parsed.fullUrl, openWebConsole);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-connect-modal-title"
      className="fixed inset-0 z-50 overflow-y-auto bg-stone-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
    >
      <div className="bg-white dark:bg-stone-900 rounded-3xl max-w-lg w-full border border-stone-200 dark:border-stone-800 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-5 py-4 border-b border-stone-200 dark:border-stone-800 flex items-center justify-between bg-stone-50 dark:bg-stone-800/60">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <QrCode className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="qr-connect-modal-title"
                className="text-base font-black text-stone-900 dark:text-white leading-tight"
              >
                Подключение по QR-коду / HBPro
              </h2>
              <p className="text-[11px] text-stone-500 dark:text-stone-400">
                Для Uniholic в домашней сети Wi-Fi (01.hbpro.ru/device/…)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label="Закрыть окно подключения по QR"
            className="p-2 rounded-xl text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-stone-200/60 dark:hover:bg-stone-700/60 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4">
          <div className="p-3.5 rounded-2xl bg-blue-50/90 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/70 text-xs text-blue-950 dark:text-blue-100 leading-relaxed space-y-1">
            <div className="font-black">Почему 192.168.4.1 не подключается, а QR-код работает?</div>
            <p className="opacity-90">
              Адрес <span className="font-mono font-bold">192.168.4.1</span> работает только при прямом
              подключении к собственной точке доступа блока. Когда ваш <b>Uniholic</b> подключён к домашнему
              роутеру, он работает через облако <span className="font-mono font-bold">01.hbpro.ru</span> —
              именно туда ведёт QR-код на автоматике.
            </p>
          </div>

          {/* Сканер камеры */}
          <div className="space-y-2">
            {!isScanning ? (
              <button
                type="button"
                onClick={startCameraScan}
                className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-all active:scale-98"
              >
                <Camera className="w-4 h-4" />
                <span>Сканировать QR-код с блока камерой</span>
              </button>
            ) : (
              <div className="space-y-2">
                <div className="relative rounded-2xl overflow-hidden bg-black aspect-video border-2 border-emerald-500">
                  <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
                  <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                    <div className="w-44 h-44 border-2 border-emerald-400 rounded-2xl shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="w-full py-2 px-3 rounded-xl bg-stone-200 dark:bg-stone-800 text-stone-800 dark:text-stone-200 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <CameraOff className="w-4 h-4" />
                  <span>Остановить камеру</span>
                </button>
              </div>
            )}

            {cameraError && (
              <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <span>{cameraError}</span>
              </div>
            )}
          </div>

          {/* Ввод / вставка ссылки или MAC */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="qr-url-input"
                className="text-xs font-bold text-stone-700 dark:text-stone-300 flex items-center gap-1.5"
              >
                <Link2 className="w-3.5 h-3.5 text-emerald-500" />
                <span>Ссылка из QR-кода или MAC-адрес устройства:</span>
              </label>
              <button
                type="button"
                onClick={handlePasteFromClipboard}
                className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <ClipboardPaste className="w-3 h-3" />
                <span>Вставить</span>
              </button>
            </div>
            <input
              id="qr-url-input"
              data-testid="qr-url-input"
              type="text"
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                setValidationError(null);
              }}
              placeholder="http://01.hbpro.ru/device/F4CFA2F60274/ или F4CFA2F60274"
              className="w-full bg-stone-50 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 rounded-xl px-3 py-2.5 text-xs font-mono font-bold text-stone-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          {/* Быстрые кнопки */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="hbpro-portal-preset-btn"
              onClick={() => {
                setInputValue('http://01.hbpro.ru/device/');
                setValidationError(null);
              }}
              className="px-3 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5 text-emerald-500" />
              <span>Портал HBPro (01.hbpro.ru/device/)</span>
            </button>
          </div>

          {/* Превью распознанного адреса */}
          {parsedPreview && parsedPreview.valid && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <div className="font-black">
                  {parsedPreview.isHbproCloud
                    ? parsedPreview.hbproMac
                      ? `Распознан блок Uniholic_${parsedPreview.hbproMac.slice(-6)} (HBPro)`
                      : 'Распознан портал HBPro (01.hbpro.ru)'
                    : `Локальный контроллер (${parsedPreview.host}:${parsedPreview.port})`}
                </div>
                <div className="font-mono text-[11px] break-all opacity-90">{parsedPreview.fullUrl}</div>
              </div>
            </div>
          )}

          {validationError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 font-semibold flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{validationError}</span>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={openWebConsole}
              onChange={(e) => setOpenWebConsole(e.target.checked)}
              className="w-4 h-4 rounded text-emerald-600 border-stone-300 focus:ring-emerald-500"
            />
            <span className="font-semibold">Сразу открыть встроенный веб-пульт автоматики</span>
          </label>

          <div className="pt-3 border-t border-stone-200 dark:border-stone-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onClose();
              }}
              className="px-4 py-2 rounded-xl text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 text-xs font-bold cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="submit"
              data-testid="qr-connect-submit-btn"
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm cursor-pointer active:scale-95"
            >
              Подключить автоматику
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
