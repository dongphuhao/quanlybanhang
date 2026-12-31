import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { Camera, CheckCircle2, RefreshCw, X } from 'lucide-react';

interface CameraScannerModalProps {
  open: boolean;
  onClose: () => void;
  onScanCode: (code: string) => void;
  continuous?: boolean;
  title?: string;
}

export function CameraScannerModal({
  open,
  onClose,
  onScanCode,
  continuous = true,
  title = 'Quét mã vạch bằng Camera',
}: CameraScannerModalProps) {
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastScanned, setLastScanned] = useState<string | null>(null);
  const [keepOpen, setKeepOpen] = useState(continuous);
  const [cameras, setCameras] = useState<{ id: string; label: string }[]>([]);
  const [selectedCameraIdx, setSelectedCameraIdx] = useState(0);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastCodeTimeRef = useRef<{ code: string; at: number }>({
    code: '',
    at: 0,
  });
  const onScanRef = useRef(onScanCode);
  const onCloseRef = useRef(onClose);
  const keepOpenRef = useRef(keepOpen);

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

    let mounted = true;
    const elementId = 'pos-camera-reader';
    setErrorMsg(null);
    setLastScanned(null);

    async function startScanner() {
      try {
        const deviceList = await Html5Qrcode.getCameras();
        if (!mounted) return;
        setCameras(deviceList);

        const scanner = new Html5Qrcode(elementId);
        scannerRef.current = scanner;

        const preferredBackIdx = deviceList.findIndex((d) =>
          /back|rear|environment|sau/i.test(d.label)
        );
        const chosenIdx =
          selectedCameraIdx < deviceList.length
            ? selectedCameraIdx
            : preferredBackIdx >= 0
            ? preferredBackIdx
            : 0;

        const cameraConfig =
          deviceList.length > 0 && deviceList[chosenIdx]
            ? deviceList[chosenIdx].id
            : { facingMode: 'environment' };

        await scanner.start(
          cameraConfig,
          {
            fps: 10,
            qrbox: { width: 260, height: 150 },
            aspectRatio: 1.333,
          },
          (decodedText) => {
            const clean = decodedText.trim();
            if (!clean) return;
            const now = Date.now();
            if (
              lastCodeTimeRef.current.code === clean &&
              now - lastCodeTimeRef.current.at < 1400
            ) {
              return;
            }
            lastCodeTimeRef.current = { code: clean, at: now };
            setLastScanned(clean);
            onScanRef.current(clean);

            if (!keepOpenRef.current) {
              onCloseRef.current();
            }
          },
          () => {
            // Ignore per-frame decode misses
          }
        );
      } catch (err) {
        if (!mounted) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/permission|notallowed|denied/i.test(msg)) {
          setErrorMsg(
            'Trình duyệt chưa được cấp quyền Camera. Vui lòng cho phép quyền Camera rồi thử lại.'
          );
        } else if (/notfound|no camera|requested device/i.test(msg)) {
          setErrorMsg(
            'Không tìm thấy Camera trên thiết bị này. Bạn vẫn có thể dùng máy quét USB hoặc gõ mã trực tiếp.'
          );
        } else {
          setErrorMsg(
            'Không thể khởi động Camera. Vui lòng kiểm tra kết nối HTTPS hoặc quyền trình duyệt.'
          );
        }
      }
    }

    const timer = setTimeout(startScanner, 60);

    return () => {
      mounted = false;
      clearTimeout(timer);
      const active = scannerRef.current;
      scannerRef.current = null;
      if (active) {
        active
          .stop()
          .then(() => active.clear())
          .catch(() => {});
      }
    };
  }, [open, selectedCameraIdx]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full overflow-hidden flex flex-col">
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-emerald-600" />
            <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          </div>
          <div className="flex items-center gap-1.5">
            {cameras.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setSelectedCameraIdx((idx) => (idx + 1) % cameras.length)
                }
                className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Đổi cam
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-slate-400 hover:text-slate-700"
              aria-label="Đóng camera"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-3 bg-slate-50">
          {errorMsg ? (
            <div className="bg-white border border-rose-200 rounded-xl p-5 text-center space-y-2">
              <p className="text-sm font-medium text-rose-700">{errorMsg}</p>
              <p className="text-xs text-slate-500">
                Trên điện thoại/tablet, hãy chọn Cho phép (Allow) khi trình duyệt hỏi quyền Camera.
              </p>
            </div>
          ) : (
            <div className="relative rounded-xl overflow-hidden bg-black border border-slate-300 min-h-[240px]">
              <div id="pos-camera-reader" className="w-full" />
            </div>
          )}

          {lastScanned && (
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="truncate">
                Đã quét: <strong className="font-mono">{lastScanned}</strong>
              </span>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={keepOpen}
                onChange={(e) => setKeepOpen(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-emerald-600"
              />
              <span>Quét liên tục nhiều món</span>
            </label>

            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap"
            >
              Xong
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
