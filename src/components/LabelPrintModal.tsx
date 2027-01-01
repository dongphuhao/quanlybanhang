import { useMemo, useState } from 'react';
import { Minus, Plus, Printer, Tag, Trash2, X } from 'lucide-react';
import { Product } from '../types';
import { formatVND } from '../utils/format';
import { getProductUnits } from '../utils/productUnits';
import { BarcodeSvg } from './BarcodeSvg';

export type LabelLayoutMode = 'thermal_2col' | 'thermal_3col' | 'a4_24';

export interface LabelPrintItem {
  product: Product;
  quantity: number;
}

export interface LabelPrintPayload {
  storeName: string;
  mode: LabelLayoutMode;
  showStoreName: boolean;
  showPackPrice: boolean;
  items: LabelPrintItem[];
}

interface LabelPrintModalProps {
  open: boolean;
  onClose: () => void;
  storeName: string;
  products: Product[];
  initialItems: LabelPrintItem[];
  onPrintLabels: (payload: LabelPrintPayload) => void;
}

export function LabelPrintModal({
  open,
  onClose,
  storeName,
  products,
  initialItems,
  onPrintLabels,
}: LabelPrintModalProps) {
  const [items, setItems] = useState<LabelPrintItem[]>(initialItems);
  const [mode, setMode] = useState<LabelLayoutMode>('thermal_2col');
  const [showStoreName, setShowStoreName] = useState(true);
  const [showPackPrice, setShowPackPrice] = useState(false);
  const [addProductId, setAddProductId] = useState('');

  // Sync initialItems whenever modal opens with new selection
  const totalLabels = useMemo(
    () => items.reduce((s, it) => s + it.quantity, 0),
    [items]
  );

  const availableToAdd = useMemo(() => {
    const selectedIds = new Set(items.map((i) => i.product.id));
    return products.filter((p) => !selectedIds.has(p.id));
  }, [products, items]);

  if (!open) return null;

  const updateQty = (productId: string, next: number) => {
    if (next <= 0) {
      setItems((prev) => prev.filter((i) => i.product.id !== productId));
      return;
    }
    setItems((prev) =>
      prev.map((i) =>
        i.product.id === productId
          ? { ...i, quantity: Math.min(200, next) }
          : i
      )
    );
  };

  const handleAddProduct = () => {
    if (!addProductId) return;
    const found = products.find((p) => p.id === addProductId);
    if (!found) return;
    setItems((prev) => [...prev, { product: found, quantity: 4 }]);
    setAddProductId('');
  };

  const payload: LabelPrintPayload = {
    storeName,
    mode,
    showStoreName,
    showPackPrice,
    items,
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-emerald-600" />
            <h3 className="text-base font-bold text-slate-900">
              In tem mã vạch &amp; Giá bán ({totalLabels} tem)
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Selected items & Configuration */}
          <div className="lg:col-span-5 space-y-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Khổ giấy &amp; Kiểu tem in
              </label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as LabelLayoutMode)}
                className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
              >
                <option value="thermal_2col">
                  Cuộn tem nhiệt 2 tem/hàng (35×22mm)
                </option>
                <option value="thermal_3col">
                  Cuộn tem nhiệt 3 tem/hàng (30×20mm)
                </option>
                <option value="a4_24">
                  Giấy decal A4 (Lưới 3×8 = 24 tem/trang)
                </option>
              </select>
            </div>

            <div className="flex flex-col gap-2 text-xs font-medium text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showStoreName}
                  onChange={(e) => setShowStoreName(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-emerald-600"
                />
                <span>In tên cửa hàng trên đầu tem</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showPackPrice}
                  onChange={(e) => setShowPackPrice(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-emerald-600"
                />
                <span>In thêm giá bán theo thùng (nếu có)</span>
              </label>
            </div>

            {availableToAdd.length > 0 && (
              <div className="flex gap-2">
                <select
                  value={addProductId}
                  onChange={(e) => setAddProductId(e.target.value)}
                  className="flex-1 h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                >
                  <option value="">+ Thêm mặt hàng khác vào danh sách in...</option>
                  {availableToAdd.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.barcode})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleAddProduct}
                  disabled={!addProductId}
                  className="px-3 h-9 text-xs font-semibold text-white bg-slate-900 disabled:bg-slate-300 rounded-lg whitespace-nowrap"
                >
                  Thêm
                </button>
              </div>
            )}

            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-[280px] overflow-y-auto">
              {items.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  Chưa chọn sản phẩm nào để in tem.
                </div>
              ) : (
                items.map(({ product, quantity }) => (
                  <div
                    key={product.id}
                    className="p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate">
                        {product.name}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {product.barcode} ·{' '}
                        {product.promoType === 'free'
                          ? '0 ₫ (KM)'
                          : product.promoType === 'discount_price'
                          ? `${formatVND(
                              product.promoPrice ?? product.sellPrice
                            )} (Gốc: ${formatVND(product.sellPrice)})`
                          : formatVND(product.sellPrice)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="inline-flex items-center border border-slate-200 rounded-lg">
                        <button
                          type="button"
                          onClick={() =>
                            updateQty(product.id, quantity - 1)
                          }
                          className="w-7 h-7 flex items-center justify-center text-slate-600 hover:bg-slate-100"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          value={quantity}
                          onChange={(e) =>
                            updateQty(
                              product.id,
                              Math.max(1, Number(e.target.value) || 1)
                            )
                          }
                          className="w-10 h-7 text-center text-xs font-mono font-bold border-x border-slate-200 tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateQty(product.id, quantity + 1)
                          }
                          className="w-7 h-7 flex items-center justify-center text-slate-600 hover:bg-slate-100"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => updateQty(product.id, 0)}
                        className="p-1 text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Right: Live Label Sheet Preview */}
          <div className="lg:col-span-7 bg-slate-100 border border-slate-200 rounded-xl p-4 overflow-y-auto max-h-[460px]">
            <div className="text-xs font-semibold text-slate-500 mb-3">
              Xem trước bố cục tem in
            </div>
            <div className="bg-white p-3 rounded-lg border border-slate-200">
              <PrintableLabelSheet payload={payload} preview />
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
          >
            Đóng
          </button>
          <button
            type="button"
            disabled={totalLabels === 0}
            onClick={() => onPrintLabels(payload)}
            className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg inline-flex items-center gap-2"
          >
            <Printer className="w-4 h-4" />
            In {totalLabels} tem ngay
          </button>
        </div>
      </div>
    </div>
  );
}

export function PrintableLabelSheet({
  payload,
  preview = false,
}: {
  payload: LabelPrintPayload;
  preview?: boolean;
}) {
  const expanded: Product[] = [];
  for (const entry of payload.items) {
    for (let i = 0; i < entry.quantity; i++) {
      expanded.push(entry.product);
    }
  }

  const gridCols =
    payload.mode === 'thermal_2col'
      ? 'grid-cols-2 gap-1.5'
      : 'grid-cols-3 gap-1.5';

  const displayList = preview ? expanded.slice(0, 24) : expanded;

  return (
    <div className="bg-white text-black">
      <div className={`grid ${gridCols}`}>
        {displayList.map((p, idx) => {
          const promoType = p.promoType ?? 'none';
          const effectiveRetail =
            promoType === 'free'
              ? 0
              : promoType === 'discount_price'
              ? p.promoPrice ?? p.sellPrice
              : p.sellPrice;
          const showOrig =
            (promoType === 'free' || promoType === 'discount_price') &&
            p.sellPrice > effectiveRetail &&
            p.sellPrice > 0;
          const unitList = getProductUnits(p);
          const extraUnits = unitList.slice(1);
          const largestExtra =
            extraUnits.length > 0
              ? [...extraUnits].sort((a, b) => b.conversion - a.conversion)[0]
              : null;
          const hasPack = payload.showPackPrice && Boolean(largestExtra);

          return (
            <div
              key={`${p.id}-${idx}`}
              className={`border border-dashed border-neutral-300 rounded px-2 py-1.5 text-center flex flex-col justify-between break-inside-avoid ${
                payload.mode === 'thermal_3col' ? 'min-h-[68px]' : 'min-h-[82px]'
              }`}
            >
              {payload.showStoreName && (
                <div className="text-[8px] font-bold uppercase tracking-wider text-neutral-600 truncate">
                  {payload.storeName}
                </div>
              )}

              <div
                className={`font-bold leading-tight text-black line-clamp-2 ${
                  payload.mode === 'thermal_3col' ? 'text-[9.5px]' : 'text-[10.5px]'
                }`}
              >
                {p.name}
              </div>

              <div className="my-0.5 flex flex-col items-center">
                <BarcodeSvg
                  value={p.barcode}
                  height={payload.mode === 'thermal_3col' ? 20 : 24}
                  className="w-full max-w-[130px] h-5"
                />
                <div className="font-mono text-[8.5px] tracking-wider text-neutral-800 leading-none mt-0.5">
                  {p.barcode}
                </div>
              </div>

              <div className="font-mono font-extrabold text-black leading-tight tabular-nums">
                <span
                  className={
                    payload.mode === 'thermal_3col' ? 'text-[11px]' : 'text-[12.5px]'
                  }
                >
                  {formatVND(effectiveRetail)}
                </span>
                <span className="text-[9px] font-normal text-neutral-700">
                  /{p.unit}
                </span>
                {showOrig && (
                  <span className="ml-1 text-[8px] font-normal text-neutral-500 line-through">
                    {formatVND(p.sellPrice)}
                  </span>
                )}
                {promoType === 'buy_x_get_y' && (
                  <div className="text-[8px] font-sans font-bold text-neutral-800">
                    Mua {p.promoBuyQty ?? 1} tặng {p.promoGiftQty ?? 0}
                  </div>
                )}
                {hasPack &&
                  extraUnits.slice(0, 2).map((eu) => (
                    <div
                      key={eu.key}
                      className="text-[8px] font-semibold text-neutral-700 leading-tight"
                    >
                      {eu.unit} (×{eu.conversion}): {formatVND(eu.sellPrice)}
                    </div>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      {preview && expanded.length > 24 && (
        <div className="text-center text-[11px] text-slate-500 mt-2">
          Đang hiển thị trước 24/{expanded.length} tem (khi in sẽ in đủ {expanded.length} tem).
        </div>
      )}
    </div>
  );
}
