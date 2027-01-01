import { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Banknote,
  Barcode,
  Camera,
  Check,
  Minus,
  PackagePlus,
  Plus,
  Printer,
  QrCode,
  Search,
  ShoppingBag,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  CartItem,
  FIELD_LIMITS,
  Invoice,
  InvoiceItem,
  PaymentMethod,
  Product,
  PRODUCT_CATEGORIES,
  PromoType,
  SellUnitMode,
  StoreSettings,
} from '../types';
import {
  clampNumber,
  clampText,
  formatNumber,
  formatVND,
  generateInvoiceCode,
  normalizeSearchText,
} from '../utils/format';
import { buildTransferQrPayload } from '../utils/vietqr';
import {
  findProductAndUnitByBarcode,
  getAllProductBarcodes,
  getProductUnits,
  matchesProductSearch,
  NormalizedUnitOption,
} from '../utils/productUnits';
import { CameraScannerModal } from './CameraScannerModal';
import { QrCodeSvg } from './QrCodeSvg';

interface PosTerminalProps {
  storeId: string;
  cashierName: string;
  store: StoreSettings;
  products: Product[];
  loadingProducts: boolean;
  onCheckoutSuccess: (invoice: Invoice, shouldAutoPrint: boolean) => void;
  onSeedSample?: () => Promise<void>;
  onOpenSettings?: () => void;
  seeding?: boolean;
}

const CASH_DENOMINATIONS = [20000, 50000, 100000, 200000, 500000];

function computeGiftQty(
  qty: number,
  promoType?: PromoType,
  promoBuyQty?: number,
  promoGiftQty?: number,
  sellMode: SellUnitMode = 'base'
): number {
  if (
    promoType === 'buy_x_get_y' &&
    sellMode === 'base' &&
    (promoBuyQty ?? 0) > 0 &&
    (promoGiftQty ?? 0) > 0
  ) {
    return Math.floor(qty / (promoBuyQty as number)) * (promoGiftQty as number);
  }
  return 0;
}

export function PosTerminal({
  storeId,
  cashierName,
  store,
  products,
  loadingProducts,
  onCheckoutSuccess,
  onSeedSample,
  onOpenSettings,
  seeding,
}: PosTerminalProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('Tất cả');
  const [visibleLimit, setVisibleLimit] = useState(60);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [discountInput, setDiscountInput] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [amountPaidInput, setAmountPaidInput] = useState<string>('');
  const [autoPrint, setAutoPrint] = useState<boolean>(store.autoPrint);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [scanFeedback, setScanFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  // Mobile/Tablet view switcher so Cart is never pushed down off-screen
  const [mobilePane, setMobilePane] = useState<'catalog' | 'cart'>('catalog');

  useEffect(() => {
    setVisibleLimit(60);
  }, [searchQuery, selectedCategory]);
  const [showCameraScanner, setShowCameraScanner] = useState(false);

  // Quick custom item modal (retail only; 0₫ promo items are configured in Inventory)
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customUnit, setCustomUnit] = useState('Cái');
  const [customPrice, setCustomPrice] = useState('');
  const [customQty, setCustomQty] = useState('1');

  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setAutoPrint(store.autoPrint);
  }, [store.autoPrint]);

  const categories = useMemo(() => {
    const dynamic = Array.from(new Set(products.map((p) => p.category))).filter(
      Boolean
    );
    const merged = Array.from(new Set([...PRODUCT_CATEGORIES, ...dynamic]));
    return ['Tất cả', ...merged];
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    return products.filter((p) => {
      if (selectedCategory !== 'Tất cả' && p.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return matchesProductSearch(p, q);
    });
  }, [products, searchQuery, selectedCategory]);

  const subtotal = useMemo(
    () =>
      cart.reduce(
        (sum, item) => sum + (item.isPromo ? 0 : item.sellPrice * item.qty),
        0
      ),
    [cart]
  );

  const discount = useMemo(() => {
    const parsed = Number(discountInput.replace(/[^\d]/g, '')) || 0;
    return Math.min(subtotal, Math.max(0, parsed));
  }, [discountInput, subtotal]);

  const total = Math.max(0, subtotal - discount);

  const amountPaid = useMemo(() => {
    if (paymentMethod === 'transfer') return total;
    if (!amountPaidInput.trim()) return total;
    const parsed = Number(amountPaidInput.replace(/[^\d]/g, '')) || 0;
    return Math.max(0, parsed);
  }, [amountPaidInput, paymentMethod, total]);

  const changeDue = Math.max(0, amountPaid - total);
  const totalItemsCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.qty, 0),
    [cart]
  );
  const promoItemsCount = useMemo(
    () =>
      cart.reduce(
        (sum, item) => sum + (item.isPromo ? item.qty : 0) + (item.giftQty ?? 0),
        0
      ),
    [cart]
  );

  const transferQrPayload = useMemo(() => {
    if (paymentMethod !== 'transfer') return null;
    return buildTransferQrPayload({
      bankBin: store.bankBin,
      bankAccount: store.bankAccount,
      amount: total,
      purpose: store.storeName,
      customQrText: store.customQrText,
    });
  }, [
    paymentMethod,
    store.bankBin,
    store.bankAccount,
    store.storeName,
    store.customQrText,
    total,
  ]);

  const addToCart = (
    product: Product,
    unitOption?: NormalizedUnitOption
  ) => {
    setCheckoutError(null);
    const units = getProductUnits(product);
    const chosen = unitOption ?? units[0];
    const effectiveMode: SellUnitMode = chosen.isBase ? 'base' : 'pack';
    const conversion = chosen.conversion;
    const unitLabel = chosen.isBase
      ? chosen.unit
      : `${chosen.unit} (${conversion} ${product.unit})`;

    const promoType: PromoType = product.promoType ?? 'none';
    const isPromo = promoType === 'free';
    const originalPrice = chosen.originalPrice;
    const unitSellPrice = isPromo ? 0 : chosen.sellPrice;
    const lineKey = `${product.id}__${chosen.key}`;

    setCart((prev) => {
      const existing = prev.find((c) => c.lineKey === lineKey);
      if (existing) {
        const nextQty = existing.qty + 1;
        const nextGiftQty = computeGiftQty(
          nextQty,
          promoType,
          product.promoBuyQty,
          product.promoGiftQty,
          effectiveMode
        );
        return prev.map((c) =>
          c.lineKey === lineKey
            ? { ...c, qty: nextQty, giftQty: nextGiftQty }
            : c
        );
      }
      if (prev.length >= FIELD_LIMITS.INVOICE_ITEMS_MAX) {
        setCheckoutError(
          `Mỗi hóa đơn tối đa ${FIELD_LIMITS.INVOICE_ITEMS_MAX} dòng hàng.`
        );
        return prev;
      }

      const initialGiftQty = computeGiftQty(
        1,
        promoType,
        product.promoBuyQty,
        product.promoGiftQty,
        effectiveMode
      );

      return [
        ...prev,
        {
          lineKey,
          productId: product.id,
          isPromo,
          sellMode: effectiveMode,
          unitConversion: conversion,
          barcode: chosen.barcode || product.barcode,
          name: product.name,
          unit: unitLabel,
          baseUnitName: product.unit,
          costPrice: product.costPrice * conversion,
          originalPrice,
          sellPrice: unitSellPrice,
          qty: 1,
          giftQty: initialGiftQty,
          promoType,
          promoBuyQty: product.promoBuyQty,
          promoGiftQty: product.promoGiftQty,
          promoLabel: product.promoLabel,
          availableStock: product.stock,
        },
      ];
    });
  };

  const handleBarcodeOrSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = searchQuery.trim();
    if (!raw) return;

    const matched = findProductAndUnitByBarcode(products, raw);
    if (matched) {
      addToCart(matched.product, matched.unitOption);
      setScanFeedback({
        ok: true,
        text: `Đã thêm: ${matched.product.name} (${matched.unitOption.unit})`,
      });
      setSearchQuery('');
      return;
    }

    if (filteredProducts.length === 1) {
      const units = getProductUnits(filteredProducts[0]);
      addToCart(filteredProducts[0], units[0]);
      setScanFeedback({
        ok: true,
        text: `Đã thêm: ${filteredProducts[0].name} (${units[0].unit})`,
      });
      setSearchQuery('');
    }
  };

  const handleCameraScan = (code: string) => {
    const matched = findProductAndUnitByBarcode(products, code);
    if (matched) {
      addToCart(matched.product, matched.unitOption);
      setScanFeedback({
        ok: true,
        text: `Camera đã thêm: ${matched.product.name} (${matched.unitOption.unit})`,
      });
    } else {
      setSearchQuery(code);
      setScanFeedback({
        ok: false,
        text: `Không thấy mã "${code}" trong kho`,
      });
    }
  };

  useEffect(() => {
    if (!scanFeedback) return;
    const t = setTimeout(() => setScanFeedback(null), 2200);
    return () => clearTimeout(t);
  }, [scanFeedback]);

  const updateCartQty = (lineKey: string, nextQty: number) => {
    if (nextQty <= 0) {
      setCart((prev) => prev.filter((c) => c.lineKey !== lineKey));
      return;
    }
    const clampedQty = Math.min(9999, Math.round(nextQty));
    setCart((prev) =>
      prev.map((c) =>
        c.lineKey === lineKey
          ? {
              ...c,
              qty: clampedQty,
              giftQty: computeGiftQty(
                clampedQty,
                c.promoType,
                c.promoBuyQty,
                c.promoGiftQty,
                c.sellMode
              ),
            }
          : c
      )
    );
  };

  const handleAddCustomItem = (e: React.FormEvent) => {
    e.preventDefault();
    const name = clampText(customName, FIELD_LIMITS.PRODUCT_NAME_MAX);
    const unit = clampText(customUnit || 'Cái', FIELD_LIMITS.UNIT_MAX);
    const sellPrice = clampNumber(Number(customPrice) || 0, 0, 1_000_000_000);
    const qty = clampNumber(Number(customQty) || 1, 1, 9999);
    if (!name || sellPrice <= 0) return;

    const customId = `custom_${Date.now()}`;
    setCart((prev) => [
      ...prev,
      {
        lineKey: customId,
        productId: customId,
        isCustom: true,
        isPromo: false,
        sellMode: 'base',
        unitConversion: 1,
        barcode: 'LE',
        name,
        unit,
        baseUnitName: unit,
        costPrice: 0,
        originalPrice: sellPrice,
        sellPrice,
        qty,
        giftQty: 0,
        availableStock: 9999,
      },
    ]);
    setCustomName('');
    setCustomPrice('');
    setCustomQty('1');
    setShowCustomModal(false);
  };

  const handleCheckout = async () => {
    if (cart.length === 0 || submitting) return;
    if (
      paymentMethod === 'cash' &&
      amountPaidInput.trim() &&
      amountPaid < total
    ) {
      setCheckoutError(
        'Số tiền khách đưa đang nhỏ hơn tổng tiền cần thanh toán.'
      );
      return;
    }

    setSubmitting(true);
    setCheckoutError(null);

    const invoiceCode = generateInvoiceCode();
    const invoiceItems: InvoiceItem[] = cart
      .slice(0, FIELD_LIMITS.INVOICE_ITEMS_MAX)
      .map((item) => {
        const effectivePrice = item.isPromo ? 0 : item.sellPrice;
        const giftQty = item.giftQty ?? 0;
        const promoText = item.promoLabel
          ? clampText(item.promoLabel, FIELD_LIMITS.PROMO_LABEL_MAX)
          : item.isPromo
          ? 'Hàng KM 0₫'
          : item.promoType === 'buy_x_get_y' && giftQty > 0
          ? `Mua ${item.promoBuyQty ?? 1} tặng ${item.promoGiftQty ?? 0}`
          : '';

        return {
          productId: item.productId,
          barcode: clampText(item.barcode, FIELD_LIMITS.BARCODE_MAX),
          name: clampText(item.name, FIELD_LIMITS.PRODUCT_NAME_MAX),
          unit: clampText(item.unit, FIELD_LIMITS.UNIT_MAX),
          qty: item.qty,
          giftQty,
          unitConversion: item.unitConversion,
          baseQtyDeducted: item.qty * item.unitConversion + giftQty,
          isPromo: Boolean(item.isPromo),
          promoLabel: promoText,
          originalPrice: item.originalPrice,
          costPrice: item.costPrice,
          sellPrice: effectivePrice,
          subtotal: effectivePrice * item.qty,
        };
      });

    const costTotal = cart
      .slice(0, FIELD_LIMITS.INVOICE_ITEMS_MAX)
      .reduce(
        (sum, item) =>
          sum +
          item.costPrice * item.qty +
          (item.giftQty ?? 0) *
            (item.costPrice / Math.max(1, item.unitConversion)),
        0
      );
    const profit = total - costTotal;
    const finalPaid = paymentMethod === 'transfer' ? total : amountPaid;
    const finalChange =
      paymentMethod === 'transfer' ? 0 : Math.max(0, finalPaid - total);

    const invoicesPath = `stores/${storeId}/invoices`;
    const invoiceRef = doc(collection(db, 'stores', storeId, 'invoices'));

    try {
      const batch = writeBatch(db);

      const invoicePayload = {
        ownerId: storeId,
        invoiceCode: clampText(invoiceCode, FIELD_LIMITS.INVOICE_CODE_MAX),
        cashierName: clampText(
          cashierName || 'Thu ngân',
          FIELD_LIMITS.CASHIER_NAME_MAX
        ),
        paymentMethod,
        subtotal,
        discount,
        total,
        profit,
        amountPaid: finalPaid,
        changeDue: finalChange,
        itemCount: totalItemsCount,
        promoCount: promoItemsCount,
        items: invoiceItems,
        createdAt: serverTimestamp(),
      };

      batch.set(invoiceRef, invoicePayload);

      const deductedByProduct = new Map<
        string,
        { product: Product; baseQty: number; promoQty: number }
      >();
      for (const item of cart) {
        if (item.isCustom) continue;
        const catalogProduct = products.find((p) => p.id === item.productId);
        if (!catalogProduct) continue;

        const giftQty = item.giftQty ?? 0;
        const baseQty = item.qty * item.unitConversion + giftQty;
        const promoUnits = item.isPromo ? baseQty : giftQty;
        const prevEntry = deductedByProduct.get(item.productId);
        if (prevEntry) {
          prevEntry.baseQty += baseQty;
          prevEntry.promoQty += promoUnits;
        } else {
          deductedByProduct.set(item.productId, {
            product: catalogProduct,
            baseQty,
            promoQty: promoUnits,
          });
        }
      }

      for (const [productId, info] of deductedByProduct.entries()) {
        const nextStock = Math.max(0, info.product.stock - info.baseQty);
        const productRef = doc(db, 'stores', storeId, 'products', productId);
        batch.update(productRef, {
          stock: nextStock,
          updatedAt: serverTimestamp(),
        });

        const promoSuffix =
          info.promoQty > 0
            ? ` (gồm ${info.promoQty} ${info.product.unit} KM)`
            : '';
        const movementRef = doc(
          collection(db, 'stores', storeId, 'stockMovements')
        );
        batch.set(movementRef, {
          ownerId: storeId,
          productId,
          productName: clampText(
            info.product.name,
            FIELD_LIMITS.PRODUCT_NAME_MAX
          ),
          type: 'sale',
          quantityDelta: -info.baseQty,
          stockAfter: nextStock,
          note: clampText(
            `Hóa đơn ${invoiceCode}${promoSuffix}`,
            FIELD_LIMITS.NOTE_MAX
          ),
          createdAt: serverTimestamp(),
        });
      }

      await batch.commit();

      const completedInvoice: Invoice = {
        id: invoiceRef.id,
        ...invoicePayload,
        createdAt: null,
        createdAtLocal: new Date(),
      };

      setCart([]);
      setDiscountInput('');
      setAmountPaidInput('');
      setMobilePane('catalog');
      onCheckoutSuccess(completedInvoice, autoPrint);
      searchInputRef.current?.focus();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, invoicesPath);
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F9') {
        e.preventDefault();
        void handleCheckout();
      } else if (e.key === 'Escape') {
        if (showCameraScanner) {
          setShowCameraScanner(false);
        } else if (showCustomModal) {
          setShowCustomModal(false);
        } else if (searchQuery) {
          setSearchQuery('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div className="space-y-3 lg:space-y-0 pb-16 lg:pb-0">
      {/* Mobile / Tablet Pane Switcher (keeps Cart immediately accessible without scrolling) */}
      <div className="lg:hidden grid grid-cols-2 gap-1.5 p-1 bg-slate-200/80 rounded-xl">
        <button
          type="button"
          onClick={() => setMobilePane('catalog')}
          className={`h-10 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
            mobilePane === 'catalog'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600'
          }`}
        >
          <ShoppingBag className="w-3.5 h-3.5" />
          Chọn hàng ({filteredProducts.length})
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('cart')}
          className={`h-10 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap tabular-nums ${
            mobilePane === 'cart'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'text-slate-700'
          }`}
        >
          <ShoppingCart className="w-3.5 h-3.5" />
          Đơn hàng ({totalItemsCount}) · {formatVND(total)}
        </button>
      </div>

      {/* Desktop 50 / 50 Split (lg:grid-cols-2 -> Order panel takes exact 1/2 screen) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* LEFT HALF (1/2 Desktop): Search, Camera Scan, Categories & Catalog */}
        <div
          className={`space-y-3.5 ${
            mobilePane === 'cart' ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <form
                onSubmit={handleBarcodeOrSearchSubmit}
                className="relative flex-1 min-w-[180px]"
              >
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Quét mã vạch / tên hàng (F2)..."
                  className="w-full h-10 pl-9 pr-16 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-emerald-600 transition-colors"
                  autoFocus
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
                    aria-label="Xóa tìm kiếm"
                  >
                    <X className="w-4 h-4" />
                  </button>
                ) : (
                  <span className="hidden sm:inline-flex items-center gap-1 absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-mono text-slate-400 pointer-events-none">
                    <Barcode className="w-3.5 h-3.5" />
                    Enter
                  </span>
                )}
              </form>

              <button
                type="button"
                onClick={() => setShowCameraScanner(true)}
                className="h-10 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Camera className="w-4 h-4" />
                Quét Camera
              </button>

              <button
                type="button"
                onClick={() => setShowCustomModal(true)}
                className="h-10 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <PackagePlus className="w-4 h-4 text-emerald-600" />
                Hàng lẻ
              </button>
            </div>

            {scanFeedback && (
              <div
                className={`flex items-center gap-2 text-xs font-medium rounded-lg px-3 py-1.5 border ${
                  scanFeedback.ok
                    ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                    : 'text-amber-800 bg-amber-50 border-amber-200'
                }`}
              >
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{scanFeedback.text}</span>
              </div>
            )}

            {/* Category segmented filter bar */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {categories.map((cat) => {
                const active = selectedCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:text-slate-900 hover:bg-slate-200/70'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Product List / Grid — Compact on mobile, crisp 2-col cards on desktop */}
          {loadingProducts ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="bg-white border border-slate-200 rounded-xl p-3.5 h-28 animate-pulse space-y-2.5"
                >
                  <div className="h-3 w-20 bg-slate-200 rounded" />
                  <div className="h-4 w-full bg-slate-200 rounded" />
                  <div className="h-8 w-full bg-slate-200 rounded" />
                </div>
              ))}
            </div>
          ) : products.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
              <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                <ShoppingBag className="w-5 h-5" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h3 className="text-base font-semibold text-slate-900">
                  Kho hàng đang trống
                </h3>
                <p className="text-sm text-slate-500">
                  Thêm sản phẩm trong Quản lý kho, nhập từ Excel hoặc nạp nhanh 10 mặt hàng mẫu.
                </p>
              </div>
              {!store.seeded && onSeedSample && (
                <button
                  type="button"
                  onClick={onSeedSample}
                  disabled={seeding}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  {seeding ? 'Đang nạp dữ liệu...' : 'Nạp 10 mặt hàng mẫu'}
                </button>
              )}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900">
                Không tìm thấy mặt hàng phù hợp
              </p>
              <p className="text-xs text-slate-500">
                Thử từ khóa khác, quét lại bằng Camera hoặc thêm mặt hàng lẻ.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 lg:max-h-[calc(100vh-14.5rem)] lg:overflow-y-auto lg:pr-1">
              {filteredProducts.slice(0, visibleLimit).map((product) => {
                const outOfStock = product.stock <= 0;
                const lowStock = !outOfStock && product.stock <= product.minStock;
                const unitOptions = getProductUnits(product);
                const promoType: PromoType = product.promoType ?? 'none';
                const extraBarcodeCount = Math.max(
                  0,
                  getAllProductBarcodes(product).length - 1
                );
                const qtyInCartBase = cart
                  .filter((c) => c.productId === product.id)
                  .reduce(
                    (s, c) =>
                      s + c.qty * c.unitConversion + (c.giftQty ?? 0),
                    0
                  );

                return (
                  <div
                    key={product.id}
                    className={`bg-white border rounded-xl p-2.5 sm:p-3 flex flex-col justify-between gap-2 transition-colors ${
                      qtyInCartBase > 0
                        ? 'border-emerald-600 bg-emerald-50/20'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-semibold text-slate-900 leading-snug line-clamp-2">
                          {product.name}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono truncate mt-0.5">
                          {product.barcode}
                          {extraBarcodeCount > 0 ? ` (+${extraBarcodeCount} mã)` : ''} ·{' '}
                          <span
                            className={`font-sans font-medium ${
                              outOfStock
                                ? 'text-rose-600'
                                : lowStock
                                ? 'text-amber-600'
                                : 'text-slate-500'
                            }`}
                          >
                            {outOfStock
                              ? 'Hết hàng'
                              : `Tồn ${formatNumber(product.stock)} ${
                                  product.unit
                                }`}
                          </span>
                        </div>
                        {promoType !== 'none' && (
                          <div className="text-[11px] font-semibold text-amber-700 truncate mt-0.5">
                            {promoType === 'free'
                              ? product.promoLabel || 'Hàng KM 0₫'
                              : promoType === 'buy_x_get_y'
                              ? product.promoLabel ||
                                `Mua ${product.promoBuyQty ?? 1} tặng ${
                                  product.promoGiftQty ?? 0
                                } (0₫)`
                              : product.promoLabel || 'Đang giảm giá'}
                          </div>
                        )}
                      </div>
                      {qtyInCartBase > 0 && (
                        <span className="font-mono text-[11px] font-bold text-emerald-700 shrink-0 tabular-nums">
                          +{qtyInCartBase}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-slate-100">
                      {unitOptions.map((uo) => {
                        const showStrikethrough =
                          uo.isBase &&
                          (promoType === 'free' ||
                            (promoType === 'discount_price' &&
                              uo.originalPrice > uo.sellPrice)) &&
                          uo.originalPrice > 0;
                        return (
                          <button
                            key={uo.key}
                            type="button"
                            onClick={() => addToCart(product, uo)}
                            className="flex-1 min-w-[82px] min-h-[38px] px-2 py-1 bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-600 rounded-lg text-left transition-colors active:scale-[0.98]"
                            title={
                              uo.barcode
                                ? `Mã: ${uo.barcode}`
                                : `Bán theo ${uo.unit}`
                            }
                          >
                            <div className="text-[10.5px] text-slate-500 truncate tabular-nums leading-tight">
                              {uo.isBase
                                ? uo.unit
                                : `${uo.unit} (×${uo.conversion})`}
                            </div>
                            <div className="flex items-baseline gap-1 flex-wrap leading-tight">
                              <span
                                className={`font-mono text-xs font-bold tabular-nums ${
                                  promoType === 'free'
                                    ? 'text-amber-700'
                                    : !uo.isBase || promoType === 'discount_price'
                                    ? 'text-emerald-700'
                                    : 'text-slate-900'
                                }`}
                              >
                                {formatVND(uo.sellPrice)}
                              </span>
                              {showStrikethrough && (
                                <span className="font-mono text-[10px] text-slate-400 line-through tabular-nums">
                                  {formatVND(uo.originalPrice)}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {filteredProducts.length > visibleLimit && (
                <button
                  type="button"
                  onClick={() => setVisibleLimit((prev) => prev + 60)}
                  className="sm:col-span-2 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors tabular-nums"
                >
                  Xem thêm ({formatNumber(filteredProducts.length - visibleLimit)}{' '}
                  mặt hàng còn lại)
                </button>
              )}
            </div>
          )}
        </div>

        {/* RIGHT HALF (1/2 Desktop Screen Width, Tall Scrollable Order List) */}
        <div
          className={`bg-white border border-slate-200 rounded-xl flex flex-col lg:h-[calc(100vh-6.25rem)] lg:sticky lg:top-4 ${
            mobilePane === 'catalog' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="px-4 sm:px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobilePane('catalog')}
                className="lg:hidden p-1.5 -ml-1 text-slate-600 hover:text-slate-900 bg-slate-100 rounded-lg"
                aria-label="Quay lại chọn hàng"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Đơn hàng hiện tại
                </h2>
                <p className="text-xs text-slate-500 tabular-nums">
                  {cart.length} dòng · {totalItemsCount} sản phẩm
                  {promoItemsCount > 0 ? ` (${promoItemsCount} KM)` : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowCameraScanner(true)}
                className="lg:hidden px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg inline-flex items-center gap-1"
              >
                <Camera className="w-3.5 h-3.5" />
                Quét
              </button>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setCart([]);
                    setDiscountInput('');
                    setAmountPaidInput('');
                    setCheckoutError(null);
                  }}
                  className="text-xs font-medium text-rose-600 hover:text-rose-700 px-2.5 py-1.5 rounded-lg hover:bg-rose-50 transition-colors whitespace-nowrap shrink-0"
                >
                  Xóa giỏ
                </button>
              )}
            </div>
          </div>

          {/* Spacious Tall Cart Items List (flex-1 takes maximum vertical room) */}
          <div className="flex-1 min-h-[220px] overflow-y-auto divide-y divide-slate-100 px-4 sm:px-5">
            {cart.length === 0 ? (
              <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center space-y-2 py-8">
                <p className="text-sm font-medium text-slate-700">
                  Chưa có sản phẩm nào trong đơn
                </p>
                <p className="text-xs text-slate-400 max-w-xs">
                  Chọn mặt hàng ở bên trái, quét mã vạch USB hoặc dùng Camera để thêm nhanh vào đơn.
                </p>
                <button
                  type="button"
                  onClick={() => setMobilePane('catalog')}
                  className="lg:hidden mt-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-lg"
                >
                  + Chọn mặt hàng ngay
                </button>
              </div>
            ) : (
              cart.map((item, idx) => {
                const giftQty = item.giftQty ?? 0;
                const totalBaseNeeded = item.qty * item.unitConversion + giftQty;
                const overStock =
                  !item.isCustom && totalBaseNeeded > item.availableStock;
                const hasDiscount =
                  !item.isPromo && item.originalPrice > item.sellPrice;

                return (
                  <div
                    key={item.lineKey}
                    className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                          {idx + 1}.
                        </span>
                        <span className="text-sm font-medium text-slate-900 leading-snug truncate">
                          {item.name}
                        </span>
                        {item.isPromo && (
                          <span className="text-[11px] font-semibold text-amber-700 shrink-0">
                            · KM 0₫
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 font-mono tabular-nums pl-4 flex flex-wrap items-baseline gap-x-1.5">
                        {item.isPromo ? (
                          <span>
                            0 ₫ / {item.unit}
                            {item.originalPrice > 0 && (
                              <span className="ml-1.5 text-slate-400 line-through">
                                Gốc: {formatVND(item.originalPrice)}
                              </span>
                            )}
                          </span>
                        ) : (
                          <>
                            <span
                              className={
                                hasDiscount ? 'text-emerald-700 font-semibold' : ''
                              }
                            >
                              {formatVND(item.sellPrice)} / {item.unit}
                            </span>
                            {hasDiscount && (
                              <span className="text-[11px] text-slate-400 line-through">
                                Gốc: {formatVND(item.originalPrice)}
                              </span>
                            )}
                          </>
                        )}
                        {item.promoLabel && (
                          <span className="font-sans text-[11px] text-amber-700 font-medium">
                            · {item.promoLabel}
                          </span>
                        )}
                        {giftQty > 0 && (
                          <span className="font-sans text-[11px] text-amber-700 font-semibold">
                            · + Tặng {giftQty} {item.baseUnitName || item.unit} (0₫)
                          </span>
                        )}
                        {overStock && (
                          <span className="text-amber-600 font-sans">
                            · Xuất {totalBaseNeeded} &gt; tồn ({item.availableStock})
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-2.5 pl-4 sm:pl-0 shrink-0">
                      <div className="inline-flex items-center border border-slate-200 rounded-lg bg-slate-50">
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQty(item.lineKey, item.qty - 1)
                          }
                          className="w-7 h-7 flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-l-lg"
                          aria-label="Giảm số lượng"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={9999}
                          value={item.qty}
                          onChange={(e) =>
                            updateCartQty(
                              item.lineKey,
                              Math.max(1, Number(e.target.value) || 1)
                            )
                          }
                          className="w-11 h-7 text-center text-xs font-mono font-semibold text-slate-900 bg-white border-x border-slate-200 focus:outline-none tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQty(item.lineKey, item.qty + 1)
                          }
                          className="w-7 h-7 flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-r-lg"
                          aria-label="Tăng số lượng"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>

                      <div className="w-24 text-right font-mono text-sm font-bold text-slate-900 tabular-nums">
                        {item.isPromo
                          ? '0 ₫'
                          : formatVND(item.sellPrice * item.qty)}
                      </div>

                      <button
                        type="button"
                        onClick={() => updateCartQty(item.lineKey, 0)}
                        className="p-1 text-slate-400 hover:text-rose-600 transition-colors"
                        aria-label={`Xóa ${item.name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Compact 2-Column Payment Footer so Cart List stays spacious */}
          <div className="p-4 border-t border-slate-200 bg-slate-50/70 rounded-b-xl space-y-3 shrink-0">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              {/* Left Payment Col: Totals & Method Toggle */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>Tạm tính ({totalItemsCount} SP)</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {formatVND(subtotal)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
                  <span>Giảm giá (₫)</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={discountInput}
                    onChange={(e) =>
                      setDiscountInput(e.target.value.replace(/[^\d]/g, ''))
                    }
                    placeholder="0"
                    className="w-28 h-8 px-2.5 text-right font-mono text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 tabular-nums"
                  />
                </div>

                <div className="pt-1.5 border-t border-slate-200 flex items-baseline justify-between">
                  <span className="text-sm font-semibold text-slate-900">
                    Khách phải trả
                  </span>
                  <span className="font-mono text-2xl font-bold text-emerald-700 tabular-nums">
                    {formatVND(total)}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-200/70 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('cash')}
                    className={`h-8 inline-flex items-center justify-center gap-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                      paymentMethod === 'cash'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Banknote className="w-3.5 h-3.5 text-emerald-600" />
                    Tiền mặt
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('transfer')}
                    className={`h-8 inline-flex items-center justify-center gap-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                      paymentMethod === 'transfer'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5 text-emerald-600" />
                    Chuyển khoản
                  </button>
                </div>
              </div>

              {/* Right Payment Col: Cash Denominations OR VietQR */}
              <div>
                {paymentMethod === 'cash' ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="customer-cash-input"
                        className="text-xs font-medium text-slate-600 shrink-0"
                      >
                        Khách đưa
                      </label>
                      <input
                        id="customer-cash-input"
                        type="text"
                        inputMode="numeric"
                        value={amountPaidInput}
                        onChange={(e) =>
                          setAmountPaidInput(
                            e.target.value.replace(/[^\d]/g, '')
                          )
                        }
                        placeholder={String(total)}
                        className="w-32 h-8 px-2.5 text-right font-mono text-sm font-semibold bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 tabular-nums"
                      />
                    </div>

                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => setAmountPaidInput(String(total))}
                        className="px-2 py-1 text-[11px] font-medium bg-white border border-slate-200 hover:border-emerald-600 hover:text-emerald-700 rounded-md whitespace-nowrap"
                      >
                        Vừa đủ
                      </button>
                      {CASH_DENOMINATIONS.map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setAmountPaidInput(String(val))}
                          className="px-2 py-1 text-[11px] font-mono font-medium bg-white border border-slate-200 hover:border-emerald-600 hover:text-emerald-700 rounded-md tabular-nums whitespace-nowrap"
                        >
                          {val / 1000}k
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center justify-between text-xs pt-1">
                      <span className="text-slate-600">Tiền thừa trả khách</span>
                      <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                        {formatVND(changeDue)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="bg-white border border-slate-200 rounded-xl p-2.5">
                    {transferQrPayload ? (
                      <div className="flex items-center gap-3">
                        <div className="border border-slate-200 rounded-lg p-1 bg-white shrink-0">
                          <QrCodeSvg value={transferQrPayload} size={88} />
                        </div>
                        <div className="min-w-0 space-y-0.5 text-[11px]">
                          <div className="font-semibold text-slate-900 truncate">
                            {store.bankName || 'Ngân hàng'}
                          </div>
                          {store.bankAccount && (
                            <div className="font-mono font-semibold text-slate-800 truncate">
                              {store.bankAccount}
                            </div>
                          )}
                          {store.bankAccountName && (
                            <div className="text-slate-500 uppercase truncate">
                              {store.bankAccountName}
                            </div>
                          )}
                          <div className="font-mono font-bold text-emerald-700 tabular-nums">
                            {formatVND(total)}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5 text-xs text-slate-600 py-1">
                        <p>Chưa cấu hình tài khoản ngân hàng / QR.</p>
                        {onOpenSettings && (
                          <button
                            type="button"
                            onClick={onOpenSettings}
                            className="text-emerald-700 font-semibold hover:underline"
                          >
                            Cài đặt ngân hàng ngay →
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {checkoutError && (
              <div className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {checkoutError}
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoPrint}
                  onChange={(e) => setAutoPrint(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                />
                <span>Tự động in hóa đơn</span>
              </label>

              <button
                type="button"
                onClick={handleCheckout}
                disabled={cart.length === 0 || submitting}
                className="sm:min-w-[230px] h-11 inline-flex items-center justify-center gap-2 px-5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-500 rounded-xl transition-colors whitespace-nowrap"
              >
                <Printer className="w-4 h-4" />
                {submitting
                  ? 'Đang xử lý...'
                  : autoPrint
                  ? 'Thanh toán & In (F9)'
                  : 'Thanh toán (F9)'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile Sticky Bottom Checkout Summary Bar (visible only on mobile when browsing catalog with items in cart) */}
      {mobilePane === 'catalog' && cart.length > 0 && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-slate-900 text-white px-4 py-2.5 border-t border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] text-slate-300 tabular-nums">
              {totalItemsCount} sản phẩm trong đơn
            </div>
            <div className="font-mono text-base font-bold text-emerald-400 tabular-nums">
              {formatVND(total)}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobilePane('cart')}
            className="h-10 px-4 inline-flex items-center gap-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg whitespace-nowrap shrink-0"
          >
            <ShoppingCart className="w-4 h-4" />
            Xem đơn &amp; Tính tiền
          </button>
        </div>
      )}

      {/* Camera Barcode Scanner Modal */}
      <CameraScannerModal
        open={showCameraScanner}
        onClose={() => setShowCameraScanner(false)}
        onScanCode={handleCameraScan}
        continuous={true}
        title="Quét mã vạch sản phẩm bằng Camera"
      />

      {/* Custom Quick Retail Item Modal */}
      {showCustomModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Bán nhanh mặt hàng lẻ
              </h3>
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddCustomItem} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Tên mặt hàng
                </label>
                <input
                  type="text"
                  required
                  maxLength={FIELD_LIMITS.PRODUCT_NAME_MAX}
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="Ví dụ: Túi đá viên, Bịch nilon..."
                  className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Đơn giá (₫)
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={customPrice}
                    onChange={(e) => setCustomPrice(e.target.value)}
                    placeholder="10000"
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Số lượng
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={customQty}
                    onChange={(e) => setCustomQty(e.target.value)}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Đơn vị
                  </label>
                  <input
                    type="text"
                    maxLength={FIELD_LIMITS.UNIT_MAX}
                    value={customUnit}
                    onChange={(e) => setCustomUnit(e.target.value)}
                    className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCustomModal(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
                >
                  Thêm vào đơn
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
