import { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowLeft,
  ArrowLeftRight,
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
  PRODUCT_UNITS,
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
  getExpiryStatus,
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
import {
  CameraScannerModal,
  CameraScanResult,
  unlockScannerAudio,
} from './CameraScannerModal';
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
  const cartRef = useRef<CartItem[]>([]);
  cartRef.current = cart;
  const [discountInput, setDiscountInput] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [amountPaidInput, setAmountPaidInput] = useState<string>('');
  const [autoPrint, setAutoPrint] = useState<boolean>(store.autoPrint);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [scanFeedback, setScanFeedback] = useState<{
    ok: boolean;
    text: string;
    missingCode?: string;
  } | null>(null);

  // Mobile/Tablet view switcher so Cart is never pushed down off-screen
  const [mobilePane, setMobilePane] = useState<'catalog' | 'cart'>('catalog');

  useEffect(() => {
    setVisibleLimit(60);
  }, [searchQuery, selectedCategory]);

  // Camera scanner target ('pos' | 'quickAdd' | null)
  const [cameraTarget, setCameraTarget] = useState<'pos' | 'quickAdd' | null>(
    null
  );

  // Quick custom item modal (retail only; 0₫ promo items are configured in Inventory)
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customUnit, setCustomUnit] = useState('Cái');
  const [customPrice, setCustomPrice] = useState('');
  const [customQty, setCustomQty] = useState('1');

  // Quick add real product to Inventory directly from POS
  const [showQuickAddModal, setShowQuickAddModal] = useState(false);
  const [qaBarcode, setQaBarcode] = useState('');
  const [qaName, setQaName] = useState('');
  const [qaCategory, setQaCategory] = useState<string>(PRODUCT_CATEGORIES[0]);
  const [qaUnit, setQaUnit] = useState('Cái');
  const [qaCostPrice, setQaCostPrice] = useState('');
  const [qaSellPrice, setQaSellPrice] = useState('');
  const [qaStock, setQaStock] = useState('10');
  const [qaMinStock, setQaMinStock] = useState('5');
  const [qaAddToCart, setQaAddToCart] = useState(true);
  const [qaError, setQaError] = useState<string | null>(null);
  const [qaSaving, setQaSaving] = useState(false);

  // Quick restock modal for out-of-stock products in POS
  const [restockTarget, setRestockTarget] = useState<Product | null>(null);
  const [restockQty, setRestockQty] = useState('10');
  const [restockSaving, setRestockSaving] = useState(false);
  const [restockError, setRestockError] = useState<string | null>(null);

  // Cart item unit & conversion editor (e.g. switch Hộp <-> Thùng or 1 Thùng = 24 Hộp)
  const [unitEditLineKey, setUnitEditLineKey] = useState<string | null>(null);
  const [ueUnitName, setUeUnitName] = useState('');
  const [ueConversion, setUeConversion] = useState('1');
  const [ueSellPrice, setUeSellPrice] = useState('');
  const [ueError, setUeError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setAutoPrint(store.autoPrint);
  }, [store.autoPrint]);

  const categories = useMemo(() => {
    const seen = new Set<string>(['tất cả']);
    const merged: string[] = [];
    for (const raw of [
      ...PRODUCT_CATEGORIES,
      ...products.map((p) => p.category ?? ''),
    ]) {
      const label = raw.trim();
      if (!label) continue;
      const key = label.toLocaleLowerCase('vi');
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(label);
    }
    return ['Tất cả', ...merged];
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    const selectedCatKey = selectedCategory.trim().toLocaleLowerCase('vi');
    return products.filter((p) => {
      if (
        selectedCategory !== 'Tất cả' &&
        (p.category ?? '').trim().toLocaleLowerCase('vi') !== selectedCatKey
      ) {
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

  const buildStandardCartLine = (
    product: Product,
    unitOpt: NormalizedUnitOption,
    qty: number
  ): CartItem => {
    const effectiveMode: SellUnitMode = unitOpt.isBase ? 'base' : 'pack';
    const conversion = Math.max(1, unitOpt.conversion);
    const unitLabel = unitOpt.isBase
      ? unitOpt.unit
      : `${unitOpt.unit} (${conversion} ${product.unit})`;
    const promoType: PromoType = product.promoType ?? 'none';
    const isPromo = promoType === 'free';
    const clampedQty = Math.min(9999, Math.max(1, Math.round(qty)));

    return {
      lineKey: `${product.id}__${unitOpt.key}`,
      productId: product.id,
      isPromo,
      sellMode: effectiveMode,
      unitConversion: conversion,
      barcode: unitOpt.barcode || product.barcode,
      name: product.name,
      unit: unitLabel,
      baseUnitName: product.unit,
      costPrice: product.costPrice * conversion,
      originalPrice: unitOpt.originalPrice,
      sellPrice: isPromo ? 0 : unitOpt.sellPrice,
      qty: clampedQty,
      giftQty: computeGiftQty(
        clampedQty,
        promoType,
        product.promoBuyQty,
        product.promoGiftQty,
        effectiveMode
      ),
      promoType,
      promoBuyQty: product.promoBuyQty,
      promoGiftQty: product.promoGiftQty,
      promoLabel: product.promoLabel,
      availableStock: product.stock,
    };
  };

  const getAutoPackUnits = (product: Product): NormalizedUnitOption[] => {
    if ((product.promoType ?? 'none') === 'free') return [];
    const units = getProductUnits(product);
    const base = units.find((u) => u.isBase);
    if (!base) return [];
    const candidates = units.filter(
      (u) => !u.isBase && u.conversion > 1 && u.sellPrice > 0
    );
    if (candidates.length === 0) return [];
    const maxConv = Math.max(...candidates.map((u) => u.conversion));
    // Promote into the largest pack unit (e.g. Thùng) and any intermediate unit cheaper than retail sum
    return candidates
      .filter(
        (u) =>
          u.conversion === maxConv || u.sellPrice < base.sellPrice * u.conversion
      )
      .sort((a, b) => b.conversion - a.conversion);
  };

  const applyAutoPackForProduct = (
    prevCart: CartItem[],
    product: Product,
    totalBaseQty: number
  ): { nextCart: CartItem[]; note: string | null } => {
    const units = getProductUnits(product);
    const baseUnit = units.find((u) => u.isBase);
    const packUnits = getAutoPackUnits(product);
    const isStandardLine = (c: CartItem) =>
      c.productId === product.id &&
      !c.isCustom &&
      c.lineKey.startsWith(`${product.id}__`) &&
      !c.lineKey.startsWith(`${product.id}__custom_`);

    if (!baseUnit || packUnits.length === 0 || totalBaseQty <= 0) {
      return { nextCart: prevCart, note: null };
    }

    let remaining = Math.round(totalBaseQty);
    const newLines: CartItem[] = [];
    const parts: string[] = [];

    for (const pack of packUnits) {
      if (remaining >= pack.conversion) {
        const count = Math.floor(remaining / pack.conversion);
        remaining -= count * pack.conversion;
        newLines.push(buildStandardCartLine(product, pack, count));
        parts.push(`${count} ${pack.unit}`);
      }
    }

    if (remaining > 0) {
      newLines.push(buildStandardCartLine(product, baseUnit, remaining));
      parts.push(`${remaining} ${baseUnit.unit}`);
    }

    const firstIdx = prevCart.findIndex(isStandardLine);
    const withoutOld = prevCart.filter((c) => !isStandardLine(c));
    if (withoutOld.length + newLines.length > FIELD_LIMITS.INVOICE_ITEMS_MAX) {
      return { nextCart: prevCart, note: null };
    }

    const insertAt = firstIdx >= 0 ? Math.min(firstIdx, withoutOld.length) : withoutOld.length;
    const nextCart = [
      ...withoutOld.slice(0, insertAt),
      ...newLines,
      ...withoutOld.slice(insertAt),
    ];

    const hasPackLine = newLines.some((l) => l.sellMode === 'pack');
    const note = hasPackLine
      ? `Tự quy đổi ${formatNumber(totalBaseQty)} ${baseUnit.unit} → ${parts.join(' + ')}`
      : null;

    return { nextCart, note };
  };

  const addToCart = (
    product: Product,
    unitOption?: NormalizedUnitOption
  ) => {
    setCheckoutError(null);
    const units = getProductUnits(product);
    const chosen = unitOption ?? units[0];
    const isStandardLine = (c: CartItem) =>
      c.productId === product.id &&
      !c.isCustom &&
      c.lineKey.startsWith(`${product.id}__`) &&
      !c.lineKey.startsWith(`${product.id}__custom_`);

    const packUnits = getAutoPackUnits(product);

    if (packUnits.length > 0 && chosen.isBase) {
      const latestCart = cartRef.current;
      const currentTotalBase = latestCart
        .filter(isStandardLine)
        .reduce((sum, c) => sum + c.qty * c.unitConversion, 0);
      const nextTotalBase = currentTotalBase + chosen.conversion;
      const smallestPackConv = Math.min(
        ...packUnits.map((u) => u.conversion)
      );

      if (nextTotalBase >= smallestPackConv) {
        const { nextCart, note } = applyAutoPackForProduct(
          latestCart,
          product,
          nextTotalBase
        );
        if (nextCart !== latestCart) {
          cartRef.current = nextCart;
          setCart(nextCart);
          if (note) {
            setScanFeedback({ ok: true, text: note });
          }
          return;
        }
      }
    }

    const lineKey = `${product.id}__${chosen.key}`;
    setCart((prev) => {
      const existing = prev.find((c) => c.lineKey === lineKey);
      if (existing) {
        const nextQty = existing.qty + 1;
        return prev.map((c) =>
          c.lineKey === lineKey
            ? buildStandardCartLine(product, chosen, nextQty)
            : c
        );
      }
      if (prev.length >= FIELD_LIMITS.INVOICE_ITEMS_MAX) {
        setCheckoutError(
          `Mỗi hóa đơn tối đa ${FIELD_LIMITS.INVOICE_ITEMS_MAX} dòng hàng.`
        );
        return prev;
      }

      return [...prev, buildStandardCartLine(product, chosen, 1)];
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

  const openQuickAddProduct = (prefill?: string) => {
    const trimmed = (prefill ?? '').trim();
    const looksLikeBarcode =
      trimmed.length >= 4 && /^[a-zA-Z0-9-]+$/.test(trimmed) && /\d/.test(trimmed);
    setQaBarcode(looksLikeBarcode ? trimmed : '');
    setQaName(looksLikeBarcode ? '' : trimmed);
    setQaCategory(
      selectedCategory !== 'Tất cả' ? selectedCategory : PRODUCT_CATEGORIES[0]
    );
    setQaUnit('Cái');
    setQaCostPrice('');
    setQaSellPrice('');
    setQaStock('10');
    setQaMinStock('5');
    setQaAddToCart(true);
    setQaError(null);
    setShowQuickAddModal(true);
  };

  const handleSaveQuickProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (qaSaving) return;

    const barcode = clampText(
      qaBarcode.trim() || `SP${Date.now().toString().slice(-6)}`,
      FIELD_LIMITS.BARCODE_MAX
    );
    const name = clampText(qaName, FIELD_LIMITS.PRODUCT_NAME_MAX);
    const unit = clampText(qaUnit || 'Cái', FIELD_LIMITS.UNIT_MAX);
    const category = clampText(
      qaCategory || PRODUCT_CATEGORIES[0],
      FIELD_LIMITS.CATEGORY_MAX
    );
    const costPrice = clampNumber(Number(qaCostPrice) || 0, 0, 1_000_000_000);
    const sellPrice = clampNumber(Number(qaSellPrice) || 0, 0, 1_000_000_000);
    const stock = clampNumber(Number(qaStock) || 0, 0, 10_000_000);
    const minStock = clampNumber(Number(qaMinStock) || 5, 0, 10_000_000);

    if (!name) {
      setQaError('Vui lòng nhập tên sản phẩm.');
      return;
    }

    const dup = findProductAndUnitByBarcode(products, barcode);
    if (dup) {
      setQaError(
        `Mã vạch "${barcode}" đã tồn tại (${dup.product.name}).`
      );
      return;
    }

    setQaSaving(true);
    setQaError(null);

    try {
      const batch = writeBatch(db);
      const prodRef = doc(collection(db, 'stores', storeId, 'products'));
      const payload = {
        ownerId: storeId,
        barcode,
        extraBarcodes: [],
        extraUnits: [],
        name,
        category,
        unit,
        packUnit: '',
        unitsPerPack: 1,
        packSellPrice: 0,
        promoType: 'none' as PromoType,
        promoPrice: 0,
        promoBuyQty: 1,
        promoGiftQty: 0,
        promoLabel: '',
        costPrice,
        sellPrice,
        stock,
        minStock,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      batch.set(prodRef, payload);

      if (stock > 0) {
        const moveRef = doc(collection(db, 'stores', storeId, 'stockMovements'));
        batch.set(moveRef, {
          ownerId: storeId,
          productId: prodRef.id,
          productName: name,
          type: 'import',
          quantityDelta: stock,
          stockAfter: stock,
          note: 'Thêm nhanh từ quầy bán hàng',
          createdAt: serverTimestamp(),
        });
      }

      await batch.commit();

      if (qaAddToCart) {
        const newProd: Product = {
          id: prodRef.id,
          ownerId: storeId,
          barcode,
          extraBarcodes: [],
          extraUnits: [],
          name,
          category,
          unit,
          packUnit: '',
          unitsPerPack: 1,
          packSellPrice: 0,
          promoType: 'none',
          promoPrice: 0,
          promoBuyQty: 1,
          promoGiftQty: 0,
          promoLabel: '',
          costPrice,
          sellPrice,
          stock,
          minStock,
          createdAt: null,
          updatedAt: null,
        };
        const units = getProductUnits(newProd);
        addToCart(newProd, units[0]);
      }

      setShowQuickAddModal(false);
      setSearchQuery('');
      setScanFeedback({
        ok: true,
        text: qaAddToCart
          ? `Đã thêm "${name}" vào kho & đơn hàng`
          : `Đã thêm "${name}" vào kho`,
      });
    } catch (err) {
      console.error('Quick add product failed:', err);
      setQaError('Không thể lưu sản phẩm. Vui lòng thử lại.');
    } finally {
      setQaSaving(false);
    }
  };

  const handleQuickRestock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restockTarget || restockSaving) return;
    const delta = clampNumber(Number(restockQty) || 0, 1, 10_000_000);
    if (delta <= 0) {
      setRestockError('Số lượng nhập thêm phải lớn hơn 0.');
      return;
    }

    setRestockSaving(true);
    setRestockError(null);

    try {
      const nextStock = Math.min(10_000_000, restockTarget.stock + delta);
      const batch = writeBatch(db);
      const productRef = doc(db, 'stores', storeId, 'products', restockTarget.id);
      batch.update(productRef, {
        stock: nextStock,
        updatedAt: serverTimestamp(),
      });

      const moveRef = doc(collection(db, 'stores', storeId, 'stockMovements'));
      batch.set(moveRef, {
        ownerId: storeId,
        productId: restockTarget.id,
        productName: clampText(restockTarget.name, FIELD_LIMITS.PRODUCT_NAME_MAX),
        type: 'import',
        quantityDelta: delta,
        stockAfter: nextStock,
        note: clampText(
          `Nhập nhanh ${delta} ${restockTarget.unit} tại quầy bán`,
          FIELD_LIMITS.NOTE_MAX
        ),
        createdAt: serverTimestamp(),
      });

      await batch.commit();
      setScanFeedback({
        ok: true,
        text: `Đã nhập +${formatNumber(delta)} ${restockTarget.unit} cho ${restockTarget.name}`,
      });
      setRestockTarget(null);
      setRestockQty('10');
    } catch (err) {
      console.error('Quick restock failed:', err);
      setRestockError('Không thể cập nhật tồn kho. Vui lòng thử lại.');
    } finally {
      setRestockSaving(false);
    }
  };

  const handleCameraScan = (code: string): CameraScanResult | void => {
    if (cameraTarget === 'quickAdd') {
      setQaBarcode(code);
      setCameraTarget(null);
      return { ok: true, message: `Đã lấy mã: ${code}` };
    }

    const matched = findProductAndUnitByBarcode(products, code);
    if (matched) {
      addToCart(matched.product, matched.unitOption);
      const msg = `Đã thêm: ${matched.product.name} (${matched.unitOption.unit})`;
      setScanFeedback({ ok: true, text: msg });
      return { ok: true, message: msg };
    }

    setSearchQuery(code);
    const missMsg = `Không tìm thấy sản phẩm có mã "${code}"`;
    setScanFeedback({ ok: false, text: missMsg, missingCode: code });
    return { ok: false, message: missMsg };
  };

  useEffect(() => {
    if (!scanFeedback) return;
    const t = setTimeout(
      () => setScanFeedback(null),
      scanFeedback.ok ? 2500 : 5000
    );
    return () => clearTimeout(t);
  }, [scanFeedback]);

  const updateCartQty = (lineKey: string, nextQty: number) => {
    if (nextQty <= 0) {
      setCart((prev) => prev.filter((c) => c.lineKey !== lineKey));
      return;
    }
    const clampedQty = Math.min(9999, Math.round(nextQty));
    const latestCart = cartRef.current;
    const targetItem = latestCart.find((c) => c.lineKey === lineKey);
    if (
      targetItem &&
      !targetItem.isCustom &&
      targetItem.sellMode === 'base' &&
      targetItem.lineKey.startsWith(`${targetItem.productId}__`) &&
      !targetItem.lineKey.startsWith(`${targetItem.productId}__custom_`)
    ) {
      const catalogProduct = products.find(
        (p) => p.id === targetItem.productId
      );
      if (catalogProduct) {
        const packUnits = getAutoPackUnits(catalogProduct);
        if (packUnits.length > 0) {
          const otherStandardBase = latestCart
            .filter(
              (c) =>
                c.lineKey !== lineKey &&
                c.productId === catalogProduct.id &&
                !c.isCustom &&
                c.lineKey.startsWith(`${catalogProduct.id}__`) &&
                !c.lineKey.startsWith(`${catalogProduct.id}__custom_`)
            )
            .reduce((sum, c) => sum + c.qty * c.unitConversion, 0);
          const smallestPackConv = Math.min(
            ...packUnits.map((u) => u.conversion)
          );
          if (clampedQty >= smallestPackConv) {
            const totalBase = otherStandardBase + clampedQty;
            const { nextCart, note } = applyAutoPackForProduct(
              latestCart,
              catalogProduct,
              totalBase
            );
            if (nextCart !== latestCart) {
              cartRef.current = nextCart;
              setCart(nextCart);
              if (note) {
                setScanFeedback({ ok: true, text: note });
              }
              return;
            }
          }
        }
      }
    }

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

  const getCartItemBaseInfo = (item: CartItem) => {
    const catalogProduct = item.isCustom
      ? undefined
      : products.find((p) => p.id === item.productId);
    const prevConv = Math.max(1, item.unitConversion || 1);
    const baseUnitName =
      catalogProduct?.unit ||
      item.baseUnitName ||
      item.unit.replace(/\s*\(\d+.*?\)\s*$/, '').trim() ||
      'Cái';
    const baseCostPrice = catalogProduct
      ? catalogProduct.costPrice
      : item.costPrice / prevConv;
    const promoType: PromoType =
      catalogProduct?.promoType ?? item.promoType ?? 'none';
    const baseOriginalPrice = catalogProduct
      ? catalogProduct.sellPrice
      : item.originalPrice / prevConv;
    const baseSellPrice =
      promoType === 'free'
        ? 0
        : catalogProduct
        ? promoType === 'discount_price'
          ? catalogProduct.promoPrice ?? catalogProduct.sellPrice
          : catalogProduct.sellPrice
        : item.sellPrice / prevConv;

    return {
      catalogProduct,
      baseUnitName,
      baseCostPrice,
      baseOriginalPrice,
      baseSellPrice,
      promoType,
    };
  };

  const unitEditItem = useMemo(
    () =>
      unitEditLineKey
        ? cart.find((c) => c.lineKey === unitEditLineKey) ?? null
        : null,
    [cart, unitEditLineKey]
  );

  const openCartUnitEditor = (item: CartItem) => {
    const cleanName = item.unit.replace(/\s*\(\d+.*?\)\s*$/, '').trim();
    setUnitEditLineKey(item.lineKey);
    setUeUnitName(cleanName || item.baseUnitName || 'Hộp');
    setUeConversion(String(Math.max(1, item.unitConversion || 1)));
    setUeSellPrice(String(Math.max(0, Math.round(item.sellPrice))));
    setUeError(null);
  };

  const switchCartItemToUnit = (
    item: CartItem,
    unitOption: NormalizedUnitOption
  ) => {
    const { catalogProduct, baseUnitName, promoType } =
      getCartItemBaseInfo(item);
    const effectiveMode: SellUnitMode = unitOption.isBase ? 'base' : 'pack';
    const conversion = Math.max(1, unitOption.conversion);
    const unitLabel = unitOption.isBase
      ? unitOption.unit
      : `${unitOption.unit} (${conversion} ${baseUnitName})`;
    const unitSellPrice = promoType === 'free' ? 0 : unitOption.sellPrice;
    const targetLineKey = `${item.productId}__${unitOption.key}`;
    const baseCostPrice = catalogProduct
      ? catalogProduct.costPrice
      : item.costPrice / Math.max(1, item.unitConversion || 1);

    setCart((prev) => {
      const hasMergeTarget =
        targetLineKey !== item.lineKey &&
        prev.some((c) => c.lineKey === targetLineKey);

      if (hasMergeTarget) {
        return prev
          .filter((c) => c.lineKey !== item.lineKey)
          .map((c) => {
            if (c.lineKey !== targetLineKey) return c;
            const nextQty = Math.min(9999, c.qty + item.qty);
            return {
              ...c,
              qty: nextQty,
              giftQty: computeGiftQty(
                nextQty,
                c.promoType,
                c.promoBuyQty,
                c.promoGiftQty,
                effectiveMode
              ),
            };
          });
      }

      return prev.map((c) => {
        if (c.lineKey !== item.lineKey) return c;
        return {
          ...c,
          lineKey: targetLineKey,
          sellMode: effectiveMode,
          unitConversion: conversion,
          barcode: unitOption.barcode || c.barcode,
          unit: unitLabel,
          baseUnitName,
          costPrice: baseCostPrice * conversion,
          originalPrice: unitOption.originalPrice,
          sellPrice: unitSellPrice,
          giftQty: computeGiftQty(
            c.qty,
            c.promoType,
            c.promoBuyQty,
            c.promoGiftQty,
            effectiveMode
          ),
        };
      });
    });
  };

  const applyCartUnitEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!unitEditItem) return;

    const unitName = clampText(ueUnitName.trim(), FIELD_LIMITS.UNIT_MAX);
    if (!unitName) {
      setUeError('Vui lòng nhập tên đơn vị (ví dụ: Thùng, Hộp, Vỉ...).');
      return;
    }

    const conversion = clampNumber(
      Math.round(Number(ueConversion.replace(/[^\d]/g, '')) || 0),
      1,
      10000
    );
    if (conversion < 1) {
      setUeError('Số lượng quy đổi phải lớn hơn hoặc bằng 1.');
      return;
    }

    const rawPriceText = ueSellPrice.replace(/[^\d]/g, '');
    const sellPrice = clampNumber(Number(rawPriceText) || 0, 0, 1_000_000_000);
    if (!unitEditItem.isPromo && sellPrice <= 0) {
      setUeError('Vui lòng nhập đơn giá bán hợp lệ cho đơn vị này.');
      return;
    }

    const { baseUnitName, baseCostPrice, baseOriginalPrice, promoType } =
      getCartItemBaseInfo(unitEditItem);
    const effectiveMode: SellUnitMode = conversion > 1 ? 'pack' : 'base';
    const unitLabel =
      conversion > 1 ? `${unitName} (${conversion} ${baseUnitName})` : unitName;
    const effectivePrice = promoType === 'free' ? 0 : sellPrice;
    const origPrice =
      conversion > 1 ? Math.max(sellPrice, baseOriginalPrice * conversion) : Math.max(sellPrice, baseOriginalPrice);
    const newLineKey = `${unitEditItem.productId}__custom_${unitName.toLowerCase()}_${conversion}_${effectivePrice}`;

    setCart((prev) => {
      const hasMergeTarget =
        newLineKey !== unitEditItem.lineKey &&
        prev.some((c) => c.lineKey === newLineKey);

      if (hasMergeTarget) {
        return prev
          .filter((c) => c.lineKey !== unitEditItem.lineKey)
          .map((c) => {
            if (c.lineKey !== newLineKey) return c;
            const nextQty = Math.min(9999, c.qty + unitEditItem.qty);
            return {
              ...c,
              qty: nextQty,
              giftQty: computeGiftQty(
                nextQty,
                c.promoType,
                c.promoBuyQty,
                c.promoGiftQty,
                effectiveMode
              ),
            };
          });
      }

      return prev.map((c) => {
        if (c.lineKey !== unitEditItem.lineKey) return c;
        return {
          ...c,
          lineKey: newLineKey,
          sellMode: effectiveMode,
          unitConversion: conversion,
          unit: unitLabel,
          baseUnitName,
          costPrice: baseCostPrice * conversion,
          originalPrice: origPrice,
          sellPrice: effectivePrice,
          giftQty: computeGiftQty(
            c.qty,
            c.promoType,
            c.promoBuyQty,
            c.promoGiftQty,
            effectiveMode
          ),
        };
      });
    });

    setUnitEditLineKey(null);
    setUeError(null);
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
        if (cameraTarget) {
          setCameraTarget(null);
        } else if (unitEditLineKey) {
          setUnitEditLineKey(null);
        } else if (showQuickAddModal) {
          setShowQuickAddModal(false);
        } else if (restockTarget) {
          setRestockTarget(null);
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
    <div className="space-y-3 lg:space-y-0 lg:flex-1 lg:min-h-0 lg:flex lg:flex-col pb-16 lg:pb-0">
      {/* Mobile / Tablet Pane Switcher (keeps Cart immediately accessible without scrolling) */}
      <div className="lg:hidden grid grid-cols-2 gap-1.5 p-1 bg-indigo-100/80 border border-indigo-200/70 rounded-xl">
        <button
          type="button"
          onClick={() => setMobilePane('catalog')}
          className={`h-10 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all whitespace-nowrap ${
            mobilePane === 'catalog'
              ? 'bg-white text-indigo-900 shadow-sm'
              : 'text-indigo-700/80'
          }`}
        >
          <ShoppingBag className="w-3.5 h-3.5" />
          Chọn hàng ({filteredProducts.length})
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('cart')}
          className={`h-10 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all whitespace-nowrap tabular-nums ${
            mobilePane === 'cart'
              ? 'bg-gradient-to-r from-blue-600 via-indigo-600 to-fuchsia-600 text-white shadow-sm'
              : 'text-indigo-800'
          }`}
        >
          <ShoppingCart className="w-3.5 h-3.5" />
          Đơn hàng ({totalItemsCount}) · {formatVND(total)}
        </button>
      </div>

      {/* Desktop 1/3 Catalog + 2/3 Selling/Order Split */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3 lg:gap-4 lg:flex-1 lg:min-h-0 items-stretch">
        {/* LEFT 1/3: Search, Icon Camera, Quick Add & Product Details */}
        <div
          className={`flex-col gap-3 min-w-0 lg:h-full lg:min-h-0 ${
            mobilePane === 'cart' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="bg-white/95 backdrop-blur-xs border border-indigo-200/80 border-t-[3px] border-t-indigo-600 rounded-2xl p-3 space-y-2.5 shadow-sm shadow-indigo-950/5 shrink-0">
            <div className="flex gap-1.5">
              <form
                onSubmit={handleBarcodeOrSearchSubmit}
                autoComplete="off"
                className="relative flex-1 min-w-0"
              >
                <Search className="w-4 h-4 text-indigo-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="search"
                  name="pos_search_q"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Quét mã / tên hàng (F2)..."
                  className="w-full h-10 pl-9 pr-8 text-base sm:text-sm bg-indigo-50/40 border border-indigo-200 rounded-xl focus:outline-none focus:bg-white focus:ring-2 focus:ring-violet-500/20 focus:border-indigo-500 transition-colors"
                  autoFocus
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-rose-600"
                    aria-label="Xóa tìm kiếm"
                  >
                    <X className="w-4 h-4" />
                  </button>
                ) : (
                  <span className="hidden xl:inline-flex items-center absolute right-2.5 top-1/2 -translate-y-1/2 text-indigo-400 pointer-events-none">
                    <Barcode className="w-4 h-4" />
                  </span>
                )}
              </form>

              <button
                type="button"
                onClick={() => {
                  unlockScannerAudio();
                  setCameraTarget('pos');
                }}
                title="Quét mã vạch bằng Camera"
                aria-label="Quét mã vạch bằng Camera"
                className="w-10 h-10 inline-flex items-center justify-center text-white bg-gradient-to-br from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 rounded-xl transition-all shrink-0 shadow-sm shadow-indigo-500/30"
              >
                <Camera className="w-4 h-4" />
              </button>
            </div>

            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => openQuickAddProduct(searchQuery)}
                className="flex-1 h-9 px-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-bold text-white bg-gradient-to-r from-violet-600 to-fuchsia-600 hover:from-violet-500 hover:to-fuchsia-500 rounded-xl transition-all whitespace-nowrap shadow-sm shadow-fuchsia-500/25"
              >
                <Plus className="w-3.5 h-3.5" />
                Thêm SP
              </button>
              <button
                type="button"
                onClick={() => setShowCustomModal(true)}
                className="flex-1 h-9 px-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-xl transition-colors whitespace-nowrap"
              >
                <PackagePlus className="w-3.5 h-3.5 text-amber-600" />
                Hàng lẻ
              </button>
            </div>

            {scanFeedback && (
              <div
                className={`flex items-center justify-between gap-2 text-xs font-medium rounded-xl px-2.5 py-1.5 border ${
                  scanFeedback.ok
                    ? 'text-emerald-800 bg-emerald-50 border-emerald-300'
                    : 'text-amber-900 bg-amber-50 border-amber-300'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{scanFeedback.text}</span>
                </span>
                {!scanFeedback.ok && scanFeedback.missingCode && (
                  <button
                    type="button"
                    onClick={() =>
                      openQuickAddProduct(scanFeedback.missingCode)
                    }
                    className="px-2 py-0.5 text-[11px] font-semibold text-white bg-gradient-to-r from-violet-600 to-fuchsia-600 rounded shrink-0 whitespace-nowrap"
                  >
                    + Thêm
                  </button>
                )}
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
                    className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 border ${
                      active
                        ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white border-transparent shadow-sm shadow-indigo-500/25'
                        : 'bg-indigo-50/40 text-slate-700 border-indigo-200/70 hover:bg-indigo-50 hover:text-indigo-900'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Product List / Grid — 1 col in desktop 1/3 rail, 2 col on tablet */}
          {loadingProducts ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2.5 lg:flex-1 lg:min-h-0 lg:overflow-y-auto content-start">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="bg-white border border-slate-200 rounded-xl p-3.5 h-24 animate-pulse space-y-2.5"
                >
                  <div className="h-3 w-20 bg-slate-200 rounded" />
                  <div className="h-4 w-full bg-slate-200 rounded" />
                  <div className="h-7 w-full bg-slate-200 rounded" />
                </div>
              ))}
            </div>
          ) : products.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-center space-y-3">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                <ShoppingBag className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-900">
                  Kho hàng đang trống
                </h3>
                <p className="text-xs text-slate-500">
                  Thêm sản phẩm trực tiếp hoặc nạp nhanh dữ liệu mẫu.
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => openQuickAddProduct('')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Thêm sản phẩm mới
                </button>
                {!store.seeded && onSeedSample && (
                  <button
                    type="button"
                    onClick={onSeedSample}
                    disabled={seeding}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg"
                  >
                    {seeding ? 'Đang nạp...' : 'Nạp 10 mặt hàng mẫu'}
                  </button>
                )}
              </div>
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-center space-y-3">
              <p className="text-sm font-medium text-slate-900">
                Không tìm thấy mặt hàng phù hợp
              </p>
              <p className="text-xs text-slate-500">
                Thêm sản phẩm này vào kho để bán và theo dõi tồn ngay.
              </p>
              <button
                type="button"
                onClick={() => openQuickAddProduct(searchQuery)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
              >
                <Plus className="w-3.5 h-3.5" />
                Thêm vào kho ngay
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1 content-start">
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

                const expInfo = getExpiryStatus(product.expiryDate);
                const cardTone =
                  qtyInCartBase > 0
                    ? 'border-fuchsia-300 border-l-fuchsia-600 bg-gradient-to-r from-violet-50/80 to-fuchsia-50/50 shadow-sm shadow-fuchsia-900/5'
                    : expInfo.status === 'expired'
                    ? 'border-rose-300 border-l-rose-600 bg-rose-50/50'
                    : outOfStock
                    ? 'border-rose-200 border-l-rose-400 bg-rose-50/25'
                    : lowStock || expInfo.status === 'expiring_soon'
                    ? 'border-amber-200 border-l-amber-500 bg-amber-50/35'
                    : 'border-indigo-100 border-l-blue-600 bg-white/95 hover:border-indigo-300 hover:shadow-md hover:shadow-indigo-950/6';

                return (
                  <div
                    key={product.id}
                    className={`border border-l-4 rounded-xl p-2.5 sm:p-3 flex flex-col justify-between gap-2 transition-all ${cardTone}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-slate-900 leading-snug line-clamp-2">
                          {product.name}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono truncate mt-0.5">
                          {product.barcode}
                          {extraBarcodeCount > 0 ? ` (+${extraBarcodeCount} mã)` : ''} ·{' '}
                          <span
                            className={`font-sans font-semibold ${
                              outOfStock
                                ? 'text-rose-600'
                                : lowStock
                                ? 'text-amber-700'
                                : 'text-blue-700'
                            }`}
                          >
                            {outOfStock ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span>Hết hàng</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRestockTarget(product);
                                    setRestockQty('10');
                                    setRestockError(null);
                                  }}
                                  className="text-[10.5px] font-bold text-violet-700 hover:text-fuchsia-700 underline underline-offset-2"
                                >
                                  +Nhập
                                </button>
                              </span>
                            ) : (
                              `Tồn ${formatNumber(product.stock)} ${product.unit}`
                            )}
                          </span>
                        </div>
                        {promoType !== 'none' && (
                          <div className="text-[11px] font-semibold text-amber-900 bg-amber-100/90 rounded px-1.5 py-0.5 inline-block truncate max-w-full mt-1">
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
                        {(product.batchNumber || product.expiryDate) &&
                          (expInfo.status !== 'none' || product.batchNumber) && (
                            <div className="text-[10.5px] mt-0.5 flex flex-wrap items-center gap-x-1.5">
                              {product.batchNumber && (
                                <span className="font-mono text-slate-500">
                                  Lô {product.batchNumber}
                                </span>
                              )}
                              {expInfo.status !== 'none' && (
                                <span
                                  className={`font-semibold ${
                                    expInfo.status === 'expired'
                                      ? 'text-rose-700'
                                      : expInfo.status === 'expiring_soon'
                                      ? 'text-amber-700'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {expInfo.label}
                                </span>
                              )}
                            </div>
                          )}
                      </div>
                      {qtyInCartBase > 0 && (
                        <span className="font-mono text-[11px] font-bold text-white bg-gradient-to-r from-violet-600 to-fuchsia-600 px-2 py-0.5 rounded-full shrink-0 tabular-nums shadow-sm shadow-fuchsia-500/25">
                          +{qtyInCartBase}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-indigo-100/80">
                      {unitOptions.map((uo) => {
                        const showStrikethrough =
                          uo.isBase &&
                          (promoType === 'free' ||
                            (promoType === 'discount_price' &&
                              uo.originalPrice > uo.sellPrice)) &&
                          uo.originalPrice > 0;
                        const btnTone =
                          promoType === 'free'
                            ? 'bg-amber-50 hover:bg-amber-100 border-amber-300'
                            : !uo.isBase
                            ? 'bg-violet-50 hover:bg-violet-100 border-violet-200'
                            : 'bg-sky-50 hover:bg-sky-100 border-sky-200';
                        return (
                          <button
                            key={uo.key}
                            type="button"
                            onClick={() => addToCart(product, uo)}
                            className={`flex-1 min-w-[82px] min-h-[38px] px-2 py-1 border rounded-lg text-left transition-all active:scale-[0.98] ${btnTone}`}
                            title={
                              uo.barcode
                                ? `Mã: ${uo.barcode}`
                                : `Bán theo ${uo.unit}`
                            }
                          >
                            <div
                              className={`text-[10.5px] font-semibold truncate tabular-nums leading-tight ${
                                promoType === 'free'
                                  ? 'text-amber-800'
                                  : !uo.isBase
                                  ? 'text-violet-800'
                                  : 'text-sky-800'
                              }`}
                            >
                              {uo.isBase
                                ? uo.unit
                                : `${uo.unit} (×${uo.conversion})`}
                            </div>
                            <div className="flex items-baseline gap-1 flex-wrap leading-tight">
                              <span
                                className={`font-mono text-xs font-bold tabular-nums ${
                                  promoType === 'free'
                                    ? 'text-amber-800'
                                    : !uo.isBase || promoType === 'discount_price'
                                    ? 'text-violet-800'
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
                  className="sm:col-span-2 lg:col-span-1 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors tabular-nums"
                >
                  Xem thêm ({formatNumber(filteredProducts.length - visibleLimit)}{' '}
                  mặt hàng còn lại)
                </button>
              )}
            </div>
          )}
        </div>

        {/* RIGHT 2/3: Selling & Order Cart Panel with Luminous Sapphire → Berry Header */}
        <div
          className={`bg-white/95 backdrop-blur-xs border border-indigo-200/80 rounded-2xl overflow-hidden flex flex-col shadow-lg shadow-indigo-950/8 lg:h-full lg:min-h-0 ${
            mobilePane === 'catalog' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="px-4 sm:px-5 py-3 bg-gradient-to-r from-[#1D4ED8] via-[#4F46E5] to-[#A21CAF] text-white flex items-center justify-between gap-3 shrink-0 shadow-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobilePane('catalog')}
                className="lg:hidden p-1.5 -ml-1 text-white bg-white/15 hover:bg-white/25 rounded-lg"
                aria-label="Quay lại chọn hàng"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div className="w-8 h-8 rounded-xl bg-white/20 ring-1 ring-white/25 hidden sm:flex items-center justify-center shrink-0">
                <ShoppingCart className="w-4 h-4 text-white" />
              </div>
              <div>
                <h2 className="text-base font-extrabold text-white leading-tight tracking-tight">
                  Đơn hàng hiện tại
                </h2>
                <p className="text-xs text-blue-100 tabular-nums">
                  {cart.length} dòng · {totalItemsCount} sản phẩm
                  {promoItemsCount > 0 ? ` (${promoItemsCount} KM)` : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  unlockScannerAudio();
                  setCameraTarget('pos');
                }}
                title="Quét mã vạch bằng Camera"
                aria-label="Quét mã vạch bằng Camera"
                className="lg:hidden w-9 h-9 text-white bg-white/15 hover:bg-white/25 rounded-lg inline-flex items-center justify-center shrink-0"
              >
                <Camera className="w-4 h-4" />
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
                  className="text-xs font-bold text-white bg-rose-500/90 hover:bg-rose-500 px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0 shadow-xs"
                >
                  Xóa giỏ
                </button>
              )}
            </div>
          </div>

          {/* Spacious Tall Cart Items List (flex-1 takes maximum vertical room) */}
          <div className="flex-1 min-h-[220px] lg:min-h-0 overflow-y-auto divide-y divide-indigo-100/70">
            {cart.length === 0 ? (
              <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center space-y-2.5 py-8 px-4 bg-[radial-gradient(circle_at_center,_#eef2ff_0%,_#ffffff_70%)]">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-blue-100 via-indigo-100 to-fuchsia-100 border border-indigo-200/80 text-indigo-600 flex items-center justify-center shadow-sm">
                  <ShoppingCart className="w-7 h-7" />
                </div>
                <p className="text-sm font-bold text-indigo-950">
                  Chưa có sản phẩm nào trong đơn
                </p>
                <p className="text-xs text-slate-500 max-w-xs">
                  Chọn mặt hàng ở bên trái, quét mã vạch USB hoặc dùng Camera để thêm nhanh vào đơn.
                </p>
                <button
                  type="button"
                  onClick={() => setMobilePane('catalog')}
                  className="lg:hidden mt-2 px-4 py-2 text-xs font-bold text-white bg-gradient-to-r from-blue-600 to-fuchsia-600 rounded-xl shadow-sm"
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
                const catalogProduct = item.isCustom
                  ? undefined
                  : products.find((p) => p.id === item.productId);
                const configuredUnits = catalogProduct
                  ? getProductUnits(catalogProduct)
                  : [];
                const activeConfiguredKey = configuredUnits.find(
                  (u) =>
                    u.conversion === item.unitConversion &&
                    (u.isBase
                      ? item.unit.trim() === u.unit.trim()
                      : item.unit.startsWith(u.unit))
                )?.key;
                const baseUnitLabel =
                  catalogProduct?.unit || item.baseUnitName || item.unit;
                const isPackRow = item.unitConversion > 1;
                const rowTone = item.isPromo
                  ? 'bg-amber-50/60 hover:bg-amber-50'
                  : isPackRow
                  ? 'bg-violet-50/55 hover:bg-violet-50/90'
                  : idx % 2 === 1
                  ? 'bg-indigo-50/35 hover:bg-sky-50/60'
                  : 'bg-white hover:bg-sky-50/50';

                return (
                  <div
                    key={item.lineKey}
                    className={`px-4 sm:px-5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 transition-colors ${rowTone}`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-5 h-5 rounded-full font-mono text-[11px] font-bold inline-flex items-center justify-center shrink-0 tabular-nums ${
                            item.isPromo
                              ? 'bg-amber-300 text-amber-950'
                              : isPackRow
                              ? 'bg-gradient-to-br from-violet-600 to-fuchsia-600 text-white shadow-xs'
                              : 'bg-gradient-to-br from-blue-500 to-indigo-600 text-white'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <span className="text-sm font-semibold text-slate-900 leading-snug truncate">
                          {item.name}
                        </span>
                        {item.isPromo && (
                          <span className="text-[11px] font-semibold text-amber-700 shrink-0">
                            · KM 0₫
                          </span>
                        )}
                      </div>

                      <div className="pl-4 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums">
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

                        {configuredUnits.length > 1 ? (
                          <select
                            value={activeConfiguredKey ?? '__custom__'}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === '__custom__') {
                                openCartUnitEditor(item);
                                return;
                              }
                              const chosen = configuredUnits.find(
                                (u) => u.key === val
                              );
                              if (chosen) {
                                switchCartItemToUnit(item, chosen);
                              }
                            }}
                            title="Chọn đơn vị bán (Hộp / Vỉ / Thùng)"
                            aria-label="Chọn đơn vị bán"
                            className="font-sans h-6 px-1.5 text-[11px] font-semibold text-sky-900 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-md focus:outline-none focus:border-emerald-600 cursor-pointer"
                          >
                            {configuredUnits.map((u) => (
                              <option key={u.key} value={u.key}>
                                {u.isBase
                                  ? u.unit
                                  : `${u.unit} (x${u.conversion})`}
                              </option>
                            ))}
                            <option value="__custom__">
                              {activeConfiguredKey
                                ? 'Quy đổi khác...'
                                : `${item.unit} (Sửa...)`}
                            </option>
                          </select>
                        ) : null}

                        <button
                          type="button"
                          onClick={() => openCartUnitEditor(item)}
                          title="Đổi loại đơn vị (Thùng / Hộp) hoặc nhập số lượng quy đổi"
                          className="font-sans h-6 px-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition-colors whitespace-nowrap"
                        >
                          <ArrowLeftRight className="w-3 h-3" />
                          <span>Đổi ĐVT</span>
                        </button>

                        {item.unitConversion > 1 && (
                          <span className="font-sans text-[11px] font-semibold text-emerald-700">
                            · Xuất {formatNumber(totalBaseNeeded)} {baseUnitLabel}
                          </span>
                        )}
                        {item.promoLabel && (
                          <span className="font-sans text-[11px] text-amber-800 font-medium">
                            · {item.promoLabel}
                          </span>
                        )}
                        {giftQty > 0 && (
                          <span className="font-sans text-[11px] text-amber-800 font-semibold">
                            · + Tặng {giftQty} {baseUnitLabel} (0₫)
                          </span>
                        )}
                        {overStock && (
                          <span className="text-rose-600 font-sans font-semibold">
                            · Xuất {totalBaseNeeded} &gt; tồn ({item.availableStock})
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-2.5 pl-4 sm:pl-0 shrink-0">
                      <div className="inline-flex items-center border border-slate-300 rounded-lg bg-white overflow-hidden">
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQty(item.lineKey, item.qty - 1)
                          }
                          className="w-7 h-7 flex items-center justify-center text-slate-600 hover:text-rose-600 hover:bg-rose-50 transition-colors"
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
                          className="w-11 h-7 text-center text-xs font-mono font-bold text-slate-900 bg-white border-x border-slate-200 focus:outline-none focus:bg-sky-50 tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQty(item.lineKey, item.qty + 1)
                          }
                          className="w-7 h-7 flex items-center justify-center text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 transition-colors"
                          aria-label="Tăng số lượng"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>

                      <div
                        className={`w-24 text-right font-mono text-sm font-bold tabular-nums ${
                          item.isPromo
                            ? 'text-amber-700'
                            : isPackRow
                            ? 'text-emerald-800'
                            : 'text-slate-900'
                        }`}
                      >
                        {item.isPromo
                          ? '0 ₫'
                          : formatVND(item.sellPrice * item.qty)}
                      </div>

                      <button
                        type="button"
                        onClick={() => updateCartQty(item.lineKey, 0)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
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

          {/* Harmonized Sapphire & Berry 2-Column Payment Footer */}
          <div className="p-4 border-t-2 border-indigo-200/80 bg-gradient-to-b from-slate-50/90 to-indigo-50/70 space-y-3 shrink-0">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              {/* Left Payment Col: Totals & Method Toggle */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-700">
                  <span>Tạm tính ({totalItemsCount} SP)</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {formatVND(subtotal)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 text-xs text-slate-700">
                  <span>Giảm giá (₫)</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={discountInput}
                    onChange={(e) =>
                      setDiscountInput(e.target.value.replace(/[^\d]/g, ''))
                    }
                    placeholder="0"
                    className="w-28 h-8 px-2.5 text-right font-mono text-xs font-semibold text-amber-800 bg-white border border-amber-300 rounded-lg focus:outline-none focus:border-amber-500 tabular-nums"
                  />
                </div>

                <div className="bg-white border-2 border-indigo-500/70 rounded-xl px-3.5 py-2 flex items-baseline justify-between shadow-sm shadow-indigo-900/5">
                  <span className="text-sm font-bold text-indigo-950">
                    Khách phải trả
                  </span>
                  <span className="font-mono text-2xl font-extrabold bg-gradient-to-r from-blue-700 via-indigo-700 to-fuchsia-700 bg-clip-text text-transparent tabular-nums">
                    {formatVND(total)}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5 p-1 bg-indigo-100/80 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('cash')}
                    className={`h-8 inline-flex items-center justify-center gap-1.5 text-xs font-bold rounded-lg transition-all whitespace-nowrap ${
                      paymentMethod === 'cash'
                        ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm'
                        : 'text-indigo-900/75 hover:bg-white/70'
                    }`}
                  >
                    <Banknote className="w-3.5 h-3.5" />
                    Tiền mặt
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('transfer')}
                    className={`h-8 inline-flex items-center justify-center gap-1.5 text-xs font-bold rounded-lg transition-all whitespace-nowrap ${
                      paymentMethod === 'transfer'
                        ? 'bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 text-white shadow-sm'
                        : 'text-indigo-900/75 hover:bg-white/70'
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    Chuyển khoản
                  </button>
                </div>
              </div>

              {/* Right Payment Col: Cash Denominations OR VietQR */}
              <div>
                {paymentMethod === 'cash' ? (
                  <div className="bg-white border border-indigo-200/80 rounded-xl p-3 space-y-2 shadow-xs">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="customer-cash-input"
                        className="text-xs font-semibold text-slate-700 shrink-0"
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
                        className="w-32 h-8 px-2.5 text-right font-mono text-sm font-bold text-indigo-900 bg-indigo-50/70 border border-indigo-300 rounded-lg focus:outline-none focus:bg-white focus:border-violet-600 tabular-nums"
                      />
                    </div>

                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => setAmountPaidInput(String(total))}
                        className="px-2 py-1 text-[11px] font-bold text-violet-800 bg-violet-50 border border-violet-300 hover:bg-violet-100 rounded-md whitespace-nowrap"
                      >
                        Vừa đủ
                      </button>
                      {CASH_DENOMINATIONS.map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setAmountPaidInput(String(val))}
                          className="px-2 py-1 text-[11px] font-mono font-semibold text-slate-800 bg-white border border-indigo-200 hover:bg-indigo-50 hover:border-indigo-400 rounded-md tabular-nums whitespace-nowrap"
                        >
                          {val / 1000}k
                        </button>
                      ))}
                    </div>

                    <div
                      className={`flex items-center justify-between text-xs rounded-lg px-2.5 py-1.5 border ${
                        changeDue > 0
                          ? 'bg-amber-50 border-amber-300 text-amber-900'
                          : 'bg-slate-50 border-slate-200 text-slate-600'
                      }`}
                    >
                      <span className="font-medium">Tiền thừa trả khách</span>
                      <span
                        className={`font-mono text-sm font-bold tabular-nums ${
                          changeDue > 0 ? 'text-amber-800' : 'text-slate-900'
                        }`}
                      >
                        {formatVND(changeDue)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="bg-white border border-indigo-200/80 rounded-xl p-2.5 shadow-xs">
                    {transferQrPayload ? (
                      <div className="flex items-center gap-3">
                        <div className="border border-indigo-200 rounded-lg p-1 bg-white shrink-0">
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
                          <div className="font-mono font-bold text-indigo-700 tabular-nums">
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
                            className="text-indigo-700 font-semibold hover:underline"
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
                  className="w-4 h-4 rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Tự động in hóa đơn</span>
              </label>

              <button
                type="button"
                onClick={handleCheckout}
                disabled={cart.length === 0 || submitting}
                className="sm:min-w-[230px] h-11 inline-flex items-center justify-center gap-2 px-5 text-sm font-bold text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-fuchsia-600 hover:from-blue-500 hover:via-indigo-500 hover:to-fuchsia-500 disabled:from-slate-300 disabled:via-slate-300 disabled:to-slate-300 disabled:text-slate-500 rounded-xl transition-all whitespace-nowrap shadow-lg shadow-indigo-500/30 disabled:shadow-none"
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
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-gradient-to-r from-[#0A1D4D] via-[#312E81] to-[#6D28D9] text-white px-4 py-2.5 border-t border-fuchsia-400/30 flex items-center justify-between gap-3 shadow-lg">
          <div className="min-w-0">
            <div className="text-[11px] text-cyan-100/85 tabular-nums">
              {totalItemsCount} sản phẩm trong đơn
            </div>
            <div className="font-mono text-base font-extrabold text-amber-300 tabular-nums">
              {formatVND(total)}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobilePane('cart')}
            className="h-10 px-4 inline-flex items-center gap-1.5 text-xs font-bold text-white bg-gradient-to-r from-blue-500 via-violet-500 to-pink-500 rounded-xl whitespace-nowrap shrink-0 shadow-md ring-1 ring-white/25"
          >
            <ShoppingCart className="w-4 h-4" />
            Xem đơn &amp; Tính tiền
          </button>
        </div>
      )}

      {/* Camera Barcode Scanner Modal */}
      <CameraScannerModal
        open={cameraTarget !== null}
        onClose={() => setCameraTarget(null)}
        onScanCode={handleCameraScan}
        continuous={cameraTarget === 'pos'}
        title={
          cameraTarget === 'quickAdd'
            ? 'Quét mã vạch sản phẩm mới'
            : 'Quét mã vạch bán hàng'
        }
      />

      {/* Quick Add Product to Inventory Modal */}
      {showQuickAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Thêm sản phẩm nhanh vào kho
              </h3>
              <button
                type="button"
                onClick={() => setShowQuickAddModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveQuickProduct} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mã vạch / SKU (để trống sẽ tự tạo)
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    maxLength={FIELD_LIMITS.BARCODE_MAX}
                    value={qaBarcode}
                    onChange={(e) => setQaBarcode(e.target.value)}
                    placeholder="Quét hoặc nhập mã..."
                    className="flex-1 h-10 px-3 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      unlockScannerAudio();
                      setCameraTarget('quickAdd');
                    }}
                    title="Quét mã vạch bằng Camera"
                    aria-label="Quét mã vạch bằng Camera"
                    className="w-10 h-10 inline-flex items-center justify-center bg-slate-900 hover:bg-slate-800 text-white rounded-lg shrink-0"
                  >
                    <Camera className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Tên sản phẩm
                </label>
                <input
                  type="text"
                  required
                  maxLength={FIELD_LIMITS.PRODUCT_NAME_MAX}
                  value={qaName}
                  onChange={(e) => setQaName(e.target.value)}
                  placeholder="Ví dụ: Nước suối Aquafina 500ml"
                  className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Danh mục
                  </label>
                  <select
                    value={qaCategory}
                    onChange={(e) => setQaCategory(e.target.value)}
                    className="w-full h-10 px-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  >
                    {PRODUCT_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Đơn vị lẻ
                  </label>
                  <input
                    type="text"
                    required
                    list="pos-unit-options"
                    maxLength={FIELD_LIMITS.UNIT_MAX}
                    value={qaUnit}
                    onChange={(e) => setQaUnit(e.target.value)}
                    placeholder="Hộp, Vỉ, Viên, Gói..."
                    className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Giá nhập lẻ (₫)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={qaCostPrice}
                    onChange={(e) => setQaCostPrice(e.target.value)}
                    placeholder="0"
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Giá bán lẻ (₫)
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={qaSellPrice}
                    onChange={(e) => setQaSellPrice(e.target.value)}
                    placeholder="10000"
                    className="w-full h-10 px-3 text-sm font-mono font-semibold border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tồn kho ban đầu
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={qaStock}
                    onChange={(e) => setQaStock(e.target.value)}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Mức báo sắp hết
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={qaMinStock}
                    onChange={(e) => setQaMinStock(e.target.value)}
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={qaAddToCart}
                  onChange={(e) => setQaAddToCart(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-emerald-600"
                />
                <span>Thêm luôn 1 vào đơn hàng hiện tại sau khi lưu</span>
              </label>

              {qaError && (
                <div className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                  {qaError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowQuickAddModal(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={qaSaving}
                  className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg"
                >
                  {qaSaving ? 'Đang lưu...' : 'Lưu vào kho'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Restock Modal from POS */}
      {restockTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-sm w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Nhập nhanh tồn kho
              </h3>
              <button
                type="button"
                onClick={() => setRestockTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-0.5">
              <div className="font-semibold text-slate-900">
                {restockTarget.name}
              </div>
              <div className="text-slate-500 font-mono tabular-nums">
                Tồn hiện tại: {formatNumber(restockTarget.stock)}{' '}
                {restockTarget.unit}
              </div>
            </div>
            <form onSubmit={handleQuickRestock} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Số lượng nhập thêm ({restockTarget.unit})
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={restockQty}
                  onChange={(e) => setRestockQty(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono font-semibold border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  autoFocus
                />
              </div>
              {restockError && (
                <div className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                  {restockError}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRestockTarget(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={restockSaving}
                  className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg"
                >
                  {restockSaving ? 'Đang nhập...' : 'Xác nhận nhập'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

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
                    list="pos-unit-options"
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

      {/* Cart Item Unit & Conversion Editor Modal (Thùng / Hộp / 1 Thùng = 24 Hộp) */}
      {unitEditItem &&
        (() => {
          const { catalogProduct, baseUnitName, baseSellPrice, promoType } =
            getCartItemBaseInfo(unitEditItem);
          const configuredUnits = catalogProduct
            ? getProductUnits(catalogProduct)
            : [];
          const parsedConv = clampNumber(
            Math.round(Number(ueConversion.replace(/[^\d]/g, '')) || 1),
            1,
            10000
          );
          const parsedPrice = clampNumber(
            Number(ueSellPrice.replace(/[^\d]/g, '')) || 0,
            0,
            1_000_000_000
          );
          const previewBaseDeduct = unitEditItem.qty * parsedConv;
          const previewLineTotal =
            promoType === 'free' ? 0 : unitEditItem.qty * parsedPrice;

          return (
            <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
              <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-slate-900">
                      Đổi đơn vị &amp; quy đổi
                    </h3>
                    <p className="text-xs text-slate-500 truncate mt-0.5">
                      {unitEditItem.name} · SL hiện tại: {unitEditItem.qty}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUnitEditLineKey(null)}
                    className="p-1 text-slate-400 hover:text-slate-700 shrink-0"
                    aria-label="Đóng"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {configuredUnits.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                      Đơn vị có sẵn trong kho
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {configuredUnits.map((u) => (
                        <button
                          key={u.key}
                          type="button"
                          onClick={() => {
                            setUeUnitName(u.unit);
                            setUeConversion(String(u.conversion));
                            setUeSellPrice(
                              String(Math.round(u.sellPrice))
                            );
                            setUeError(null);
                          }}
                          className="px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 border border-slate-200 hover:border-emerald-300 rounded-lg transition-colors"
                        >
                          {u.isBase
                            ? `${u.unit} (1)`
                            : `${u.unit} (${u.conversion} ${baseUnitName})`}{' '}
                          · {formatVND(u.sellPrice)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <form onSubmit={applyCartUnitEdit} className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Loại đơn vị bán
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={FIELD_LIMITS.UNIT_MAX}
                      list="pos-unit-options"
                      value={ueUnitName}
                      onChange={(e) => {
                        setUeUnitName(e.target.value);
                        setUeError(null);
                      }}
                      placeholder="VD: Thùng, Hộp, Vỉ, Viên, Ống, Tuýp..."
                      className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      {[
                        'Thùng',
                        'Hộp',
                        'Vỉ',
                        'Viên',
                        'Ống',
                        'Tuýp',
                        'Lọ',
                        'Lốc',
                        'Gói',
                        'Chai',
                        'Cuộn',
                        'Miếng',
                        'Cái',
                      ].map(
                        (preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setUeUnitName(preset);
                              if (
                                preset === 'Thùng' &&
                                parsedConv === 1
                              ) {
                                const suggestedConv = 24;
                                setUeConversion(String(suggestedConv));
                                setUeSellPrice(
                                  String(
                                    Math.round(baseSellPrice * suggestedConv)
                                  )
                                );
                              } else if (
                                preset === 'Lốc' &&
                                parsedConv === 1
                              ) {
                                const suggestedConv = 6;
                                setUeConversion(String(suggestedConv));
                                setUeSellPrice(
                                  String(
                                    Math.round(baseSellPrice * suggestedConv)
                                  )
                                );
                              } else if (
                                preset === 'Vỉ' &&
                                parsedConv === 1
                              ) {
                                const suggestedConv = 4;
                                setUeConversion(String(suggestedConv));
                                setUeSellPrice(
                                  String(
                                    Math.round(baseSellPrice * suggestedConv)
                                  )
                                );
                              } else if (
                                preset === baseUnitName &&
                                parsedConv !== 1
                              ) {
                                setUeConversion('1');
                                setUeSellPrice(
                                  String(Math.round(baseSellPrice))
                                );
                              }
                              setUeError(null);
                            }}
                            className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                              ueUnitName.trim().toLowerCase() ===
                              preset.toLowerCase()
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {preset}
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Số lượng quy đổi (1 {ueUnitName.trim() || 'đơn vị'} = ?{' '}
                      {baseUnitName})
                    </label>
                    <input
                      type="number"
                      required
                      min={1}
                      max={10000}
                      value={ueConversion}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setUeConversion(raw);
                        const convNum = Math.round(Number(raw) || 0);
                        if (convNum >= 1 && promoType !== 'free') {
                          setUeSellPrice(
                            String(Math.round(baseSellPrice * convNum))
                          );
                        }
                        setUeError(null);
                      }}
                      className="w-full h-10 px-3 text-sm font-mono font-semibold border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 tabular-nums"
                    />
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      {[1, 4, 6, 12, 24, 30, 48].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => {
                            setUeConversion(String(n));
                            if (promoType !== 'free') {
                              setUeSellPrice(
                                String(Math.round(baseSellPrice * n))
                              );
                            }
                            setUeError(null);
                          }}
                          className={`px-2 py-1 text-[11px] font-mono font-semibold rounded-md border transition-colors ${
                            parsedConv === n
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {n === 1 ? '1 (lẻ)' : `x${n}`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Đơn giá bán cho 1 {ueUnitName.trim() || 'đơn vị'} (₫)
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      disabled={promoType === 'free'}
                      value={ueSellPrice}
                      onChange={(e) => {
                        setUeSellPrice(e.target.value.replace(/[^\d]/g, ''));
                        setUeError(null);
                      }}
                      placeholder="Nhập giá bán..."
                      className="w-full h-10 px-3 text-sm font-mono font-semibold border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                    />
                    {promoType !== 'free' && (
                      <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
                        Gợi ý theo giá lẻ ({formatVND(baseSellPrice)} ×{' '}
                        {parsedConv}):{' '}
                        <button
                          type="button"
                          onClick={() =>
                            setUeSellPrice(
                              String(Math.round(baseSellPrice * parsedConv))
                            )
                          }
                          className="font-semibold text-emerald-700 hover:underline"
                        >
                          {formatVND(Math.round(baseSellPrice * parsedConv))}
                        </button>
                      </p>
                    )}
                  </div>

                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1 text-xs">
                    <div className="flex justify-between text-slate-600">
                      <span>Quy đổi</span>
                      <span className="font-semibold text-slate-900">
                        1 {ueUnitName.trim() || 'đơn vị'} ={' '}
                        {formatNumber(parsedConv)} {baseUnitName}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>
                        Thành tiền ({unitEditItem.qty}{' '}
                        {ueUnitName.trim() || 'đơn vị'})
                      </span>
                      <span className="font-mono font-bold text-emerald-700 tabular-nums">
                        {formatVND(previewLineTotal)}
                      </span>
                    </div>
                    {!unitEditItem.isCustom && (
                      <div className="flex justify-between text-slate-600">
                        <span>Trừ tồn kho</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {formatNumber(previewBaseDeduct)} {baseUnitName}
                        </span>
                      </div>
                    )}
                  </div>

                  {ueError && (
                    <div className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                      {ueError}
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setUnitEditLineKey(null)}
                      className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Hủy
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
                    >
                      Áp dụng
                    </button>
                  </div>
                </form>
              </div>
            </div>
          );
        })()}

      <datalist id="pos-unit-options">
        {PRODUCT_UNITS.map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>
    </div>
  );
}
