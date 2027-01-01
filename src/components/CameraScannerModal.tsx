import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Flashlight,
  FlashlightOff,
  RefreshCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

export interface CameraScanResult {
  ok: boolean;
  message?: string;
}

interface CameraScannerModalProps {
  open: boolean;
  onClose: () => void;
  onScanCode: (code: string) => CameraScanResult | void;
  continuous?: boolean;
  title?: string;
}

const SOUND_STORAGE_KEY = 'taphoa_scanner_sound';

const GROCERY_BARCODE_FORMATS = [
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.ITF,
  Html5QrcodeSupportedFormats.CODABAR,
  Html5QrcodeSupportedFormats.QR_CODE,
];

let sharedAudioCtx: AudioContext | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  try {
    if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
      return sharedAudioCtx;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    sharedAudioCtx = new AudioCtx();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function unlockScannerAudio() {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {
      // ignore autoplay rejection until next user gesture
    });
  }
  try {
    // Emit an inaudible 1-sample buffer to unlock iOS Safari Web Audio
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    // ignore
  }
}

function scheduleTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  volume: number,
  type: OscillatorType
) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(volume, now + 0.008);
  gain.gain.setValueAtTime(volume, now + Math.max(0.015, duration - 0.025));
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.01);
}

function playScanBeep(ok: boolean) {
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(ok ? 70 : [80, 40, 80]);
    }
  } catch {
    // ignore vibration unsupported
  }

  const ctx = getOrCreateAudioContext();
  if (!ctx) return;

  const fire = () => {
    try {
      if (ok) {
        // Crisp grocery scanner "TÍT!" beep (~1950 Hz)
        scheduleTone(ctx, 1950, 0, 0.13, 0.3, 'sine');
        scheduleTone(ctx, 2600, 0, 0.09, 0.08, 'triangle');
      } else {
        // Distinct double low alert tone when barcode not found
        scheduleTone(ctx, 320, 0, 0.11, 0.22, 'triangle');
        scheduleTone(ctx, 240, 0.13, 0.15, 0.22, 'triangle');
      }
    } catch {
      // ignore
    }
  };

  if (ctx.state === 'suspended') {
    ctx
      .resume()
      .then(fire)
      .catch(() => {
        // ignore
      });
  } else {
    fire();
  }
}

export function CameraScannerModal({
  open,
  onClose,
  onScanCode,
  continuous = true,
  title = 'Quét mã vạch',
}: CameraScannerModalProps) {
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [scanFeedback, setScanFeedback] = useState<{
    code: string;
    ok: boolean;
    message: string;
  } | null>(null);
  const [keepOpen, setKeepOpen] = useState(continuous);
  const [cameras, setCameras] = useState<{ id: string; label: string }[]>([]);
  const [selectedCameraIdx, setSelectedCameraIdx] = useState<number | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SOUND_STORAGE_KEY) !== 'off';
    } catch {
      return true;
    }
  });

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  const lastCodeTimeRef = useRef<{ code: string; at: number }>({
    code: '',
    at: 0,
  });
  const onScanRef = useRef(onScanCode);
  const onCloseRef = useRef(onClose);
  const keepOpenRef = useRef(keepOpen);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    onScanRef.current = onScanCode;
    onCloseRef.current = onClose;
    keepOpenRef.current = keepOpen;
  }, [onScanCode, onClose, keepOpen]);

  useEffect(() => {
    setKeepOpen(continuous);
  }, [continuous, open]);

  useEffect(() => {
    if (!open) return;

    unlockScannerAudio();
    let mounted = true;
    const elementId = 'pos-camera-reader';
    setErrorMsg(null);
    setScanFeedback(null);
    setTorchOn(false);
    setTorchSupported(false);
    lastCodeTimeRef.current = { code: '', at: 0 };

    const cleanupScanner = async (instance: Html5Qrcode | null) => {
      if (!instance) return;
      try {
        if (instance.isScanning) {
          await instance.stop();
        }
      } catch {
        // ignore stop errors
      }
      try {
        instance.clear();
      } catch {
        // ignore clear errors
      }
    };

    const handleDecoded = (decodedText: string) => {
      const clean = decodedText.trim();
      if (!clean) return;
      const now = Date.now();
      if (
        lastCodeTimeRef.current.code === clean &&
        now - lastCodeTimeRef.current.at < 1500
      ) {
        return;
      }
      lastCodeTimeRef.current = { code: clean, at: now };

      const result = onScanRef.current(clean);
      const ok = result ? result.ok : true;
      const message = result?.message ?? `Đã quét: ${clean}`;

      if (soundEnabledRef.current) {
        playScanBeep(ok);
      }
      setScanFeedback({ code: clean, ok, message });

      if (!keepOpenRef.current) {
        onCloseRef.current();
      }
    };

    const qrboxFn = (viewfinderWidth: number, viewfinderHeight: number) => {
      const width = Math.max(
        180,
        Math.min(Math.round(viewfinderWidth * 0.88), 360)
      );
      const height = Math.max(
        96,
        Math.min(Math.round(viewfinderHeight * 0.45), 175)
      );
      return { width, height };
    };

    async function startWithConfig(
      cameraConfig: string | MediaTrackConstraints,
      useNativeDetector: boolean,
      withConstraints: boolean
    ) {
      const scanner = new Html5Qrcode(elementId, {
        formatsToSupport: GROCERY_BARCODE_FORMATS,
        useBarCodeDetectorIfSupported: useNativeDetector,
        verbose: false,
      });
      scannerRef.current = scanner;

      await scanner.start(
        cameraConfig,
        {
          fps: 20,
          disableFlip: false,
          qrbox: qrboxFn,
          ...(withConstraints && typeof cameraConfig !== 'string'
            ? {
                videoConstraints: {
                  ...cameraConfig,
                  width: { ideal: 1280 },
                  height: { ideal: 720 },
                },
              }
            : {}),
        },
        handleDecoded,
        () => {
          // Ignore per-frame decode misses
        }
      );

      return scanner;
    }

    async function startScanner() {
      const isLocal =
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1';
      if (!window.isSecureContext && !isLocal) {
        if (!mounted) return;
        setErrorMsg(
          'Trang web đang mở không bảo mật nên trình duyệt chặn Camera. Vui lòng mở bằng đường dẫn bảo mật để quét mã.'
        );
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (!mounted) return;
        setErrorMsg(
          'Trình duyệt hiện tại không hỗ trợ truy cập Camera. Vui lòng dùng Chrome/Safari bản mới hoặc gõ mã trực tiếp.'
        );
        return;
      }

      const chosenDevice =
        selectedCameraIdx !== null && cameras[selectedCameraIdx]
          ? cameras[selectedCameraIdx]
          : null;

      const primaryConfig: string | MediaTrackConstraints =
        chosenDevice && chosenDevice.id
          ? chosenDevice.id
          : { facingMode: 'environment' };

      try {
        let activeScanner: Html5Qrcode;
        try {
          activeScanner = await startWithConfig(primaryConfig, true, true);
        } catch (firstErr) {
          const firstMsg =
            firstErr instanceof Error ? firstErr.message : String(firstErr);
          if (/permission|notallowed|denied/i.test(firstMsg)) {
            throw firstErr;
          }
          // Cleanup & fallback retry for mobile Chrome OverconstrainedError / BarcodeDetector issues
          const old = scannerRef.current;
          scannerRef.current = null;
          await cleanupScanner(old);
          if (!mounted) return;
          activeScanner = await startWithConfig(
            { facingMode: 'environment' },
            false,
            false
          );
        }

        if (!mounted) {
          await cleanupScanner(activeScanner);
          return;
        }

        // Enumerate cameras AFTER stream starts so labels & IDs are populated on mobile Chrome
        try {
          const deviceList = await Html5Qrcode.getCameras();
          if (mounted && deviceList.length > 0) {
            setCameras(deviceList);
          }
        } catch {
          // ignore
        }

        // Try enabling continuous autofocus & detect torch capability
        try {
          const caps = activeScanner.getRunningTrackCapabilities() as Record<
            string,
            unknown
          >;
          if (caps && caps.torch === true) {
            setTorchSupported(true);
          }
          if (
            caps &&
            Array.isArray(caps.focusMode) &&
            caps.focusMode.includes('continuous')
          ) {
            await activeScanner.applyVideoConstraints({
              advanced: [
                { focusMode: 'continuous' } as unknown as MediaTrackConstraintSet,
              ],
            });
          }
        } catch {
          // Optional camera constraints unsupported on this browser
        }
      } catch (err) {
        if (!mounted) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/permission|notallowed|denied/i.test(msg)) {
          setErrorMsg(
            'Trình duyệt chưa được cấp quyền Camera. Vui lòng bấm Cho phép (Allow) trong cài đặt trang web rồi nhấn Thử lại.'
          );
        } else if (/notfound|no camera|requested device/i.test(msg)) {
          setErrorMsg(
            'Không tìm thấy Camera trên thiết bị này. Bạn vẫn có thể dùng máy quét USB hoặc gõ mã trực tiếp.'
          );
        } else if (/notreadable|in use|could not start video/i.test(msg)) {
          setErrorMsg(
            'Camera đang bận hoặc được ứng dụng khác sử dụng. Vui lòng đóng ứng dụng khác rồi nhấn Thử lại.'
          );
        } else {
          setErrorMsg(
            'Không thể mở Camera trên trình duyệt này. Vui lòng nhấn Thử lại hoặc gõ mã trực tiếp.'
          );
        }
      }
    }

    const timer = setTimeout(startScanner, 80);

    return () => {
      mounted = false;
      clearTimeout(timer);
      const active = scannerRef.current;
      scannerRef.current = null;
      void cleanupScanner(active);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedCameraIdx, retryCount]);

  const handleToggleTorch = async () => {
    const active = scannerRef.current;
    if (!active || !torchSupported) return;
    const next = !torchOn;
    try {
      await active.applyVideoConstraints({
        advanced: [{ torch: next } as unknown as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleToggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundEnabledRef.current = next;
    try {
      localStorage.setItem(SOUND_STORAGE_KEY, next ? 'on' : 'off');
    } catch {
      // ignore storage errors
    }
    if (next) {
      unlockScannerAudio();
      playScanBeep(true);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center p-2.5 sm:p-4"
      onPointerDown={() => unlockScannerAudio()}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] overflow-hidden flex flex-col">
        {/* Sticky Header */}
        <div className="px-3.5 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0 bg-white">
          <div className="flex items-center gap-2 min-w-0">
            <Camera className="w-4 h-4 text-emerald-600 shrink-0" />
            <h3 className="text-sm font-bold text-slate-900 truncate">
              {title}
            </h3>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleToggleSound}
              title={soundEnabled ? 'Tắt âm báo quét' : 'Bật âm báo quét'}
              aria-label={soundEnabled ? 'Tắt âm báo quét' : 'Bật âm báo quét'}
              className={`w-8 h-8 inline-flex items-center justify-center rounded-lg transition-colors ${
                soundEnabled
                  ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                  : 'bg-slate-100 text-slate-400 hover:bg-slate-200 hover:text-slate-700'
              }`}
            >
              {soundEnabled ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
            </button>
            {torchSupported && (
              <button
                type="button"
                onClick={handleToggleTorch}
                title={torchOn ? 'Tắt đèn flash' : 'Bật đèn flash'}
                aria-label={torchOn ? 'Tắt đèn flash' : 'Bật đèn flash'}
                className={`w-8 h-8 inline-flex items-center justify-center rounded-lg transition-colors ${
                  torchOn
                    ? 'bg-amber-100 text-amber-700'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {torchOn ? (
                  <FlashlightOff className="w-4 h-4" />
                ) : (
                  <Flashlight className="w-4 h-4" />
                )}
              </button>
            )}
            {cameras.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setSelectedCameraIdx((idx) => {
                    const preferredBackIdx = cameras.findIndex((d) =>
                      /back|rear|environment|sau|macro/i.test(d.label)
                    );
                    const current =
                      idx !== null && idx < cameras.length
                        ? idx
                        : preferredBackIdx >= 0
                        ? preferredBackIdx
                        : 0;
                    return (current + 1) % cameras.length;
                  })
                }
                title="Đổi camera"
                aria-label="Đổi camera"
                className="w-8 h-8 inline-flex items-center justify-center text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 inline-flex items-center justify-center bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg transition-colors"
              title="Thoát camera"
              aria-label="Thoát camera"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body with Height-Constrained Video Preview */}
        <div className="p-3 sm:p-4 space-y-2.5 bg-slate-50 overflow-y-auto flex-1 min-h-0">
          {errorMsg ? (
            <div className="bg-white border border-rose-200 rounded-xl p-4 text-center space-y-3">
              <p className="text-sm font-medium text-rose-700">{errorMsg}</p>
              <p className="text-xs text-slate-500">
                Trên điện thoại, hãy chọn Cho phép (Allow) khi trình duyệt hỏi quyền Camera.
              </p>
              <button
                type="button"
                onClick={() => {
                  unlockScannerAudio();
                  setRetryCount((c) => c + 1);
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
              >
                Thử lại
              </button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div
                className={`relative rounded-xl overflow-hidden bg-black border-2 h-[230px] sm:h-[290px] max-h-[45dvh] transition-colors flex items-center justify-center ${
                  scanFeedback
                    ? scanFeedback.ok
                      ? 'border-emerald-500'
                      : 'border-amber-500'
                    : 'border-slate-300'
                }`}
              >
                <div
                  id="pos-camera-reader"
                  className="w-full h-full flex items-center justify-center"
                />
              </div>
              <p className="text-[11px] text-slate-500 text-center">
                Đưa mã vạch nằm ngang vào khung giữa, cách ống kính khoảng 10–18 cm.
              </p>
            </div>
          )}

          {scanFeedback && (
            <div
              className={`flex items-start gap-2 text-xs font-medium rounded-lg px-3 py-2 border ${
                scanFeedback.ok
                  ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
                  : 'text-amber-900 bg-amber-50 border-amber-300'
              }`}
            >
              {scanFeedback.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="font-semibold">{scanFeedback.message}</div>
                <div className="font-mono text-[11px] opacity-75">
                  Mã: {scanFeedback.code}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer Always Visible on Mobile */}
        <div className="px-3.5 py-2.5 border-t border-slate-200 bg-white flex items-center justify-between gap-3 shrink-0">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none min-w-0">
            <input
              type="checkbox"
              checked={keepOpen}
              onChange={(e) => setKeepOpen(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-emerald-600 shrink-0"
            />
            <span className="truncate">Quét liên tục nhiều món</span>
          </label>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0"
          >
            Thoát
          </button>
        </div>
      </div>
    </div>
  );
}
