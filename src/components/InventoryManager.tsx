import { useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowDownToLine,
  Camera,
  Download,
  Edit3,
  FileSpreadsheet,
  History,
  Package,
  Plus,
  Search,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  FIELD_LIMITS,
  Product,
  PRODUCT_CATEGORIES,
  PRODUCT_UNITS,
  ProductUnitOption,
  PromoType,
  StockMovement,
} from '../types';
import {
  downloadProductTemplateExcel,
  exportProductsToExcel,
  ImportedProductRow,
  parseProductsExcelFile,
} from '../utils/excel';
import {
  clampNumber,
  clampText,
  formatDateTime,
  formatNumber,
  formatVND,
  getExpiryStatus,
  normalizeSearchText,
} from '../utils/format';
import {
  deriveLegacyPackFields,
  getAllProductBarcodes,
  getInitialExtraUnitsForForm,
  getProductUnits,
  matchesProductSearch,
  sanitizeExtraBarcodes,
  sanitizeExtraUnits,
} from '../utils/productUnits';
import { CameraScannerModal, unlockScannerAudio } from './CameraScannerModal';
import {
  LabelPrintItem,
  LabelPrintModal,
  LabelPrintPayload,
} from './LabelPrintModal';

interface InventoryManagerProps {
  storeId: string;
  storeName: string;
  products: Product[];
  movements: StockMovement[];
  loadingProducts: boolean;
  loadingMovements: boolean;
  onPrintLabels: (payload: LabelPrintPayload) => void;
}

type StockFilter =
  | 'all'
  | 'in_stock'
  | 'low_stock'
  | 'out_of_stock'
  | 'expiring_soon'
  | 'expired';
type InventorySubTab = 'catalog' | 'movements';

export function InventoryManager({
  storeId,
  storeName,
  products,
  movements,
  loadingProducts,
  loadingMovements,
  onPrintLabels,
}: InventoryManagerProps) {
  const [subTab, setSubTab] = useState<InventorySubTab>('catalog');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('Tất cả');
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');
  const [catalogPage, setCatalogPage] = useState(1);
  const CATALOG_PAGE_SIZE = 100;

  // Camera scanner mode for inventory ('search' | 'form' | 'unit:<idx>' | null)
  const [cameraMode, setCameraMode] = useState<string | null>(null);

  // Label printing selection & modal
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [labelModalItems, setLabelModalItems] = useState<
    LabelPrintItem[] | null
  >(null);

  // Product create / edit modal
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [showProductModal, setShowProductModal] = useState(false);
  const [formBarcode, setFormBarcode] = useState('');
  const [formExtraBarcodes, setFormExtraBarcodes] = useState('');
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState<string>(PRODUCT_CATEGORIES[0]);
  const [formUnit, setFormUnit] = useState('Hộp');
  const [formExtraUnits, setFormExtraUnits] = useState<ProductUnitOption[]>([]);
  const [formCostPrice, setFormCostPrice] = useState('');
  const [formSellPrice, setFormSellPrice] = useState('');
  const [formPromoType, setFormPromoType] = useState<PromoType>('none');
  const [formPromoPrice, setFormPromoPrice] = useState('');
  const [formPromoBuyQty, setFormPromoBuyQty] = useState('10');
  const [formPromoGiftQty, setFormPromoGiftQty] = useState('1');
  const [formPromoLabel, setFormPromoLabel] = useState('');
  const [formBatchNumber, setFormBatchNumber] = useState('');
  const [formExpiryDate, setFormExpiryDate] = useState('');
  const [formUsageNote, setFormUsageNote] = useState('');
  const [formStock, setFormStock] = useState('');
  const [formMinStock, setFormMinStock] = useState('5');
  const [formError, setFormError] = useState<string | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);

  // Stock import modal
  const [importTarget, setImportTarget] = useState<Product | null>(null);
  const [importUnitKey, setImportUnitKey] = useState<string>('base');
  const [importQty, setImportQty] = useState('10');
  const [importNote, setImportNote] = useState('');
  const [importing, setImporting] = useState(false);

  // Excel import modal
  const [showExcelModal, setShowExcelModal] = useState(false);
  const [excelImportMode, setExcelImportMode] = useState<'merge' | 'replace'>(
    'merge'
  );
  const [confirmReplaceExcel, setConfirmReplaceExcel] = useState(false);
  const [excelImportStatus, setExcelImportStatus] = useState('');
  const [excelRows, setExcelRows] = useState<ImportedProductRow[]>([]);
  const [excelErrors, setExcelErrors] = useState<string[]>([]);
  const [excelWarnings, setExcelWarnings] = useState<string[]>([]);
  const [excelMissingBarcodeCount, setExcelMissingBarcodeCount] = useState(0);
  const [autoGenMissingBarcode, setAutoGenMissingBarcode] = useState(false);
  const [excelFileName, setExcelFileName] = useState('');
  const [importingExcel, setImportingExcel] = useState(false);
  const [excelSuccessNotice, setExcelSuccessNotice] = useState<string | null>(
    null
  );
  const [excelActionError, setExcelActionError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastExcelFileRef = useRef<File | null>(null);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Clear all products confirmation
  const [showClearAllModal, setShowClearAllModal] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState('');
  const [clearingAll, setClearingAll] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [clearProgress, setClearProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [inventoryNotice, setInventoryNotice] = useState<string | null>(null);

  const metrics = useMemo(() => {
    let totalUnits = 0;
    let totalCostValue = 0;
    let lowCount = 0;
    let outCount = 0;
    for (const p of products) {
      totalUnits += p.stock;
      totalCostValue += p.stock * p.costPrice;
      if (p.stock <= 0) {
        outCount += 1;
      } else if (p.stock <= p.minStock) {
        lowCount += 1;
      }
    }
    return {
      skuCount: products.length,
      totalUnits,
      totalCostValue,
      alertCount: lowCount + outCount,
      lowCount,
      outCount,
    };
  }, [products]);

  const allCategories = useMemo(() => {
    const seen = new Set<string>(['tất cả']);
    const list: string[] = [];
    for (const raw of [
      ...PRODUCT_CATEGORIES,
      ...products.map((p) => p.category ?? ''),
    ]) {
      const label = raw.trim();
      if (!label) continue;
      const key = label.toLocaleLowerCase('vi');
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(label);
    }
    return list;
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    const selectedCatKey = categoryFilter.trim().toLocaleLowerCase('vi');
    return products.filter((p) => {
      if (
        categoryFilter !== 'Tất cả' &&
        (p.category ?? '').trim().toLocaleLowerCase('vi') !== selectedCatKey
      ) {
        return false;
      }
      if (stockFilter === 'out_of_stock' && p.stock > 0) return false;
      if (
        stockFilter === 'low_stock' &&
        (p.stock <= 0 || p.stock > p.minStock)
      ) {
        return false;
      }
      if (stockFilter === 'in_stock' && p.stock <= p.minStock) return false;
      if (stockFilter === 'expiring_soon') {
        const exp = getExpiryStatus(p.expiryDate);
        if (exp.status !== 'expiring_soon') return false;
      }
      if (stockFilter === 'expired') {
        const exp = getExpiryStatus(p.expiryDate);
        if (exp.status !== 'expired') return false;
      }

      if (!q) return true;
      return matchesProductSearch(p, q);
    });
  }, [products, searchQuery, categoryFilter, stockFilter]);

  const totalCatalogPages = Math.max(
    1,
    Math.ceil(filteredProducts.length / CATALOG_PAGE_SIZE)
  );
  const safeCatalogPage = Math.min(catalogPage, totalCatalogPages);
  const catalogStartIdx = (safeCatalogPage - 1) * CATALOG_PAGE_SIZE;
  const paginatedProducts = useMemo(
    () =>
      filteredProducts.slice(
        catalogStartIdx,
        catalogStartIdx + CATALOG_PAGE_SIZE
      ),
    [filteredProducts, catalogStartIdx]
  );

  const excelStats = useMemo(() => {
    let newCount = 0;
    let updateCount = 0;
    for (const r of excelRows) {
      if (r.matchedProductId) updateCount += 1;
      else newCount += 1;
    }
    return { newCount, updateCount };
  }, [excelRows]);

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const openBulkLabels = () => {
    const chosen =
      selectedIds.length > 0
        ? products.filter((p) => selectedIds.includes(p.id))
        : filteredProducts.slice(0, 3);
    setLabelModalItems(chosen.map((p) => ({ product: p, quantity: 6 })));
  };

  const openSingleLabel = (p: Product) => {
    setLabelModalItems([{ product: p, quantity: 6 }]);
  };

  const openCreateModal = () => {
    setEditingProduct(null);
    setFormBarcode(`SP${String(Date.now()).slice(-6)}`);
    setFormExtraBarcodes('');
    setFormName('');
    setFormCategory(PRODUCT_CATEGORIES[0]);
    setFormUnit('Hộp');
    setFormExtraUnits([]);
    setFormCostPrice('');
    setFormSellPrice('');
    setFormPromoType('none');
    setFormPromoPrice('');
    setFormPromoBuyQty('10');
    setFormPromoGiftQty('1');
    setFormPromoLabel('');
    setFormBatchNumber('');
    setFormExpiryDate('');
    setFormUsageNote('');
    setFormStock('0');
    setFormMinStock('5');
    setFormError(null);
    setShowProductModal(true);
  };

  const openEditModal = (product: Product) => {
    setEditingProduct(product);
    setFormBarcode(product.barcode);
    setFormExtraBarcodes((product.extraBarcodes ?? []).join(', '));
    setFormName(product.name);
    setFormCategory(product.category);
    setFormUnit(product.unit);
    setFormExtraUnits(getInitialExtraUnitsForForm(product));
    setFormCostPrice(String(product.costPrice));
    setFormSellPrice(String(product.sellPrice));
    setFormPromoType(product.promoType ?? 'none');
    setFormPromoPrice(
      product.promoPrice !== undefined && product.promoPrice > 0
        ? String(product.promoPrice)
        : ''
    );
    setFormPromoBuyQty(String(product.promoBuyQty ?? 10));
    setFormPromoGiftQty(String(product.promoGiftQty ?? 1));
    setFormPromoLabel(product.promoLabel ?? '');
    setFormBatchNumber(product.batchNumber ?? '');
    setFormExpiryDate(product.expiryDate ?? '');
    setFormUsageNote(product.usageNote ?? '');
    setFormStock(String(product.stock));
    setFormMinStock(String(product.minStock));
    setFormError(null);
    setShowProductModal(true);
  };

  const addExtraUnitRow = (preset?: Partial<ProductUnitOption>) => {
    if (formExtraUnits.length >= FIELD_LIMITS.EXTRA_UNITS_MAX) return;
    const basePrice = Number(formSellPrice) || 0;
    const conv = preset?.conversion ?? 4;
    setFormExtraUnits((prev) => [
      ...prev,
      {
        barcode: preset?.barcode ?? '',
        unit: preset?.unit ?? (prev.length === 0 ? 'Vỉ' : 'Thùng'),
        conversion: conv,
        sellPrice: preset?.sellPrice ?? (basePrice > 0 ? basePrice * conv : 0),
      },
    ]);
  };

  const updateExtraUnitRow = (
    index: number,
    patch: Partial<ProductUnitOption>
  ) => {
    setFormExtraUnits((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row))
    );
  };

  const removeExtraUnitRow = (index: number) => {
    setFormExtraUnits((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProduct) return;
    setFormError(null);

    const barcode = clampText(formBarcode, FIELD_LIMITS.BARCODE_MAX);
    const name = clampText(formName, FIELD_LIMITS.PRODUCT_NAME_MAX);
    const category = clampText(formCategory || 'Khác', FIELD_LIMITS.CATEGORY_MAX);
    const unit = clampText(formUnit || 'Cái', FIELD_LIMITS.UNIT_MAX);
    const costPrice = clampNumber(Number(formCostPrice) || 0, 0, 1_000_000_000);
    const sellPrice = clampNumber(Number(formSellPrice) || 0, 0, 1_000_000_000);

    const extraBarcodes = sanitizeExtraBarcodes(formExtraBarcodes).filter(
      (c) => c.toLowerCase() !== barcode.toLowerCase()
    );
    const extraUnits = sanitizeExtraUnits(formExtraUnits, sellPrice);
    const legacyPack = deriveLegacyPackFields(extraUnits);

    // Check duplicate barcode inside the same product's unit list
    const unitCodesSeen = new Set<string>([barcode.toLowerCase()]);
    extraBarcodes.forEach((c) => unitCodesSeen.add(c.toLowerCase()));
    for (const u of extraUnits) {
      if (!u.barcode) continue;
      const k = u.barcode.toLowerCase();
      if (unitCodesSeen.has(k)) {
        setFormError(
          `Mã vạch "${u.barcode}" bị trùng lặp trong cùng sản phẩm (đã dùng cho đơn vị khác).`
        );
        return;
      }
      unitCodesSeen.add(k);
    }

    // Warn/prevent colliding with another existing product's barcode
    for (const other of products) {
      if (editingProduct && other.id === editingProduct.id) continue;
      const otherCodes = getAllProductBarcodes(other).map((c) =>
        c.toLowerCase()
      );
      const conflict = [...unitCodesSeen].find((c) => otherCodes.includes(c));
      if (conflict) {
        setFormError(
          `Mã vạch "${conflict}" đã được gán cho sản phẩm "${other.name}". Vui lòng kiểm tra lại.`
        );
        return;
      }
    }

    const promoType: PromoType = formPromoType;
    const promoPrice =
      promoType === 'discount_price'
        ? clampNumber(Number(formPromoPrice) || 0, 0, 1_000_000_000)
        : 0;
    const promoBuyQty =
      promoType === 'buy_x_get_y'
        ? clampNumber(Number(formPromoBuyQty) || 1, 1, 10000)
        : 1;
    const promoGiftQty =
      promoType === 'buy_x_get_y'
        ? clampNumber(Number(formPromoGiftQty) || 1, 0, 10000)
        : 0;
    const promoLabel =
      promoType !== 'none'
        ? clampText(formPromoLabel, FIELD_LIMITS.PROMO_LABEL_MAX)
        : '';
    const batchNumber = clampText(formBatchNumber, FIELD_LIMITS.BATCH_MAX);
    const expiryDate = clampText(formExpiryDate, FIELD_LIMITS.EXPIRY_MAX);
    const usageNote = clampText(formUsageNote, FIELD_LIMITS.USAGE_NOTE_MAX);

    const stock = clampNumber(Number(formStock) || 0, 0, 10_000_000);
    const minStock = clampNumber(Number(formMinStock) || 0, 0, 10_000_000);

    if (!barcode || !name) return;

    setSavingProduct(true);
    const path = `stores/${storeId}/products`;

    try {
      const batch = writeBatch(db);
      if (editingProduct) {
        const ref = doc(db, 'stores', storeId, 'products', editingProduct.id);
        batch.update(ref, {
          barcode,
          name,
          category,
          unit,
          packUnit: legacyPack.packUnit,
          unitsPerPack: legacyPack.unitsPerPack,
          packSellPrice: legacyPack.packSellPrice,
          extraBarcodes,
          extraUnits,
          costPrice,
          sellPrice,
          promoType,
          promoPrice,
          promoBuyQty,
          promoGiftQty,
          promoLabel,
          batchNumber,
          expiryDate,
          usageNote,
          stock,
          minStock,
          updatedAt: serverTimestamp(),
        });

        const delta = stock - editingProduct.stock;
        if (delta !== 0) {
          const moveRef = doc(
            collection(db, 'stores', storeId, 'stockMovements')
          );
          batch.set(moveRef, {
            ownerId: storeId,
            productId: editingProduct.id,
            productName: name,
            type: 'adjust',
            quantityDelta: delta,
            stockAfter: stock,
            note: 'Điều chỉnh tồn kho trực tiếp',
            createdAt: serverTimestamp(),
          });
        }
      } else {
        const ref = doc(collection(db, 'stores', storeId, 'products'));
        batch.set(ref, {
          ownerId: storeId,
          barcode,
          name,
          category,
          unit,
          packUnit: legacyPack.packUnit,
          unitsPerPack: legacyPack.unitsPerPack,
          packSellPrice: legacyPack.packSellPrice,
          extraBarcodes,
          extraUnits,
          costPrice,
          sellPrice,
          promoType,
          promoPrice,
          promoBuyQty,
          promoGiftQty,
          promoLabel,
          batchNumber,
          expiryDate,
          usageNote,
          stock,
          minStock,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (stock > 0) {
          const moveRef = doc(
            collection(db, 'stores', storeId, 'stockMovements')
          );
          batch.set(moveRef, {
            ownerId: storeId,
            productId: ref.id,
            productName: name,
            type: 'import',
            quantityDelta: stock,
            stockAfter: stock,
            note: 'Tồn kho ban đầu khi tạo mã mới',
            createdAt: serverTimestamp(),
          });
        }
      }

      await batch.commit();
      setShowProductModal(false);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    } finally {
      setSavingProduct(false);
    }
  };

  const handleImportStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importTarget || importing) return;
    const rawQty = clampNumber(Number(importQty) || 0, 1, 10_000_000);
    if (rawQty <= 0) return;

    const unitList = getProductUnits(importTarget);
    const chosenUnit =
      unitList.find((u) => u.key === importUnitKey) ?? unitList[0];
    const conversion = chosenUnit.conversion;
    const baseDelta = rawQty * conversion;

    setImporting(true);
    const path = `stores/${storeId}/products/${importTarget.id}`;

    try {
      const nextStock = Math.min(10_000_000, importTarget.stock + baseDelta);
      const batch = writeBatch(db);
      const productRef = doc(db, 'stores', storeId, 'products', importTarget.id);
      batch.update(productRef, {
        stock: nextStock,
        updatedAt: serverTimestamp(),
      });

      const unitPrefix =
        conversion > 1
          ? `Nhập ${rawQty} ${chosenUnit.unit} (${baseDelta} ${importTarget.unit})`
          : `Nhập ${rawQty} ${importTarget.unit}`;
      const fullNote = importNote.trim()
        ? `${unitPrefix} · ${importNote.trim()}`
        : unitPrefix;

      const moveRef = doc(collection(db, 'stores', storeId, 'stockMovements'));
      batch.set(moveRef, {
        ownerId: storeId,
        productId: importTarget.id,
        productName: clampText(importTarget.name, FIELD_LIMITS.PRODUCT_NAME_MAX),
        type: 'import',
        quantityDelta: baseDelta,
        stockAfter: nextStock,
        note: clampText(fullNote, FIELD_LIMITS.NOTE_MAX),
        createdAt: serverTimestamp(),
      });

      await batch.commit();
      setImportTarget(null);
      setImportQty('10');
      setImportNote('');
      setImportUnitKey('base');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    } finally {
      setImporting(false);
    }
  };

  const parseSelectedExcelFile = async (
    file: File,
    autoGen: boolean,
    mode: 'merge' | 'replace'
  ) => {
    const result = await parseProductsExcelFile(
      file,
      mode === 'replace' ? [] : products,
      {
        autoGenerateMissingBarcode: autoGen,
      }
    );
    setExcelRows(result.rows);
    setExcelErrors(result.errors);
    setExcelWarnings(result.warnings);
    setExcelMissingBarcodeCount(result.missingBarcodeCount);
  };

  const handleExcelFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    lastExcelFileRef.current = file;
    setExcelFileName(file.name);
    setExcelSuccessNotice(null);
    setConfirmReplaceExcel(false);
    await parseSelectedExcelFile(file, autoGenMissingBarcode, excelImportMode);
    e.target.value = '';
  };

  const handleToggleAutoGenBarcode = async (checked: boolean) => {
    setAutoGenMissingBarcode(checked);
    if (lastExcelFileRef.current) {
      await parseSelectedExcelFile(
        lastExcelFileRef.current,
        checked,
        excelImportMode
      );
    }
  };

  const handleChangeExcelImportMode = async (mode: 'merge' | 'replace') => {
    if (mode === excelImportMode) return;
    setExcelImportMode(mode);
    setConfirmReplaceExcel(false);
    if (lastExcelFileRef.current) {
      await parseSelectedExcelFile(
        lastExcelFileRef.current,
        autoGenMissingBarcode,
        mode
      );
    }
  };

  const formatBatchError = (err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.includes('permission-denied') || raw.includes('PERMISSION_DENIED')) {
      return 'Không có quyền xóa dữ liệu kho. Vui lòng đăng xuất rồi đăng nhập lại bằng tài khoản chủ cửa hàng.';
    }
    if (raw.includes('offline') || raw.includes('network')) {
      return 'Mất kết nối mạng khi thao tác với dữ liệu kho. Vui lòng kiểm tra mạng và thử lại.';
    }
    return `Không thể hoàn tất thao tác: ${raw}`;
  };

  const deleteAllStoreProducts = async (
    onProgress?: (deletedSoFar: number) => void
  ): Promise<number> => {
    const productsCol = collection(db, 'stores', storeId, 'products');
    const q = query(productsCol, where('ownerId', '==', storeId), limit(200));
    let totalDeleted = 0;

    while (totalDeleted < 50_000) {
      const snap = await getDocs(q);
      if (snap.empty) break;

      const batch = writeBatch(db);
      for (const docSnap of snap.docs) {
        batch.delete(docSnap.ref);
      }
      await batch.commit();
      totalDeleted += snap.size;
      onProgress?.(totalDeleted);
    }

    return totalDeleted;
  };

  const handleConfirmExcelImport = async () => {
    if (excelRows.length === 0 || importingExcel) return;
    const isReplace = excelImportMode === 'replace';
    if (isReplace && products.length > 0 && !confirmReplaceExcel) return;

    setImportingExcel(true);
    setExcelActionError(null);
    let actualDeletedCount = 0;

    try {
      if (isReplace) {
        setExcelImportStatus('Đang xóa toàn bộ mặt hàng cũ trong kho...');
        actualDeletedCount = await deleteAllStoreProducts((done) => {
          setExcelImportStatus(
            `Đang xóa mặt hàng cũ (${formatNumber(done)})...`
          );
        });
      }

      setExcelImportStatus(
        `Đang nhập 0 / ${formatNumber(excelRows.length)} mặt hàng mới...`
      );
      const CHUNK_SIZE = 200;
      let importedSoFar = 0;
      for (let i = 0; i < excelRows.length; i += CHUNK_SIZE) {
        const chunk = excelRows.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);

        for (const row of chunk) {
          const derivedPack =
            row.extraUnits.length > 0
              ? deriveLegacyPackFields(row.extraUnits)
              : {
                  packUnit: row.unitsPerPack > 1 ? row.packUnit : '',
                  unitsPerPack: row.unitsPerPack,
                  packSellPrice:
                    row.unitsPerPack > 1 ? row.packSellPrice : 0,
                };

          if (!isReplace && row.matchedProductId) {
            const nextStock = Math.min(
              10_000_000,
              (row.currentStock ?? 0) + row.importQty
            );
            const ref = doc(
              db,
              'stores',
              storeId,
              'products',
              row.matchedProductId
            );
            batch.update(ref, {
              barcode: row.barcode,
              extraBarcodes: row.extraBarcodes,
              extraUnits: row.extraUnits,
              name: row.name,
              category: row.category,
              unit: row.unit,
              packUnit: derivedPack.packUnit,
              unitsPerPack: derivedPack.unitsPerPack,
              packSellPrice: derivedPack.packSellPrice,
              costPrice: row.costPrice,
              sellPrice: row.sellPrice,
              stock: nextStock,
              minStock: row.minStock,
              updatedAt: serverTimestamp(),
            });

            if (row.importQty > 0) {
              const moveRef = doc(
                collection(db, 'stores', storeId, 'stockMovements')
              );
              batch.set(moveRef, {
                ownerId: storeId,
                productId: row.matchedProductId,
                productName: row.name,
                type: 'import',
                quantityDelta: row.importQty,
                stockAfter: nextStock,
                note: row.note,
                createdAt: serverTimestamp(),
              });
            }
          } else {
            const ref = doc(collection(db, 'stores', storeId, 'products'));
            batch.set(ref, {
              ownerId: storeId,
              barcode: row.barcode,
              extraBarcodes: row.extraBarcodes,
              extraUnits: row.extraUnits,
              name: row.name,
              category: row.category,
              unit: row.unit,
              packUnit: derivedPack.packUnit,
              unitsPerPack: derivedPack.unitsPerPack,
              packSellPrice: derivedPack.packSellPrice,
              costPrice: row.costPrice,
              sellPrice: row.sellPrice,
              promoType: 'none',
              promoPrice: 0,
              promoBuyQty: 1,
              promoGiftQty: 0,
              promoLabel: '',
              stock: row.importQty,
              minStock: row.minStock,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            if (row.importQty > 0) {
              const moveRef = doc(
                collection(db, 'stores', storeId, 'stockMovements')
              );
              batch.set(moveRef, {
                ownerId: storeId,
                productId: ref.id,
                productName: row.name,
                type: 'import',
                quantityDelta: row.importQty,
                stockAfter: row.importQty,
                note: row.note,
                createdAt: serverTimestamp(),
              });
            }
          }
        }

        await batch.commit();
        importedSoFar += chunk.length;
        setExcelImportStatus(
          `Đang nhập ${formatNumber(importedSoFar)} / ${formatNumber(excelRows.length)} mặt hàng...`
        );
      }

      if (isReplace && actualDeletedCount > 0) {
        setExcelSuccessNotice(
          `Đã xóa ${formatNumber(actualDeletedCount)} mặt hàng cũ và nhập mới thành công ${formatNumber(excelRows.length)} mặt hàng từ Excel.`
        );
        setSelectedIds([]);
      } else {
        setExcelSuccessNotice(
          `Đã nhập thành công ${formatNumber(excelRows.length)} mặt hàng từ Excel vào kho.`
        );
      }
      setExcelRows([]);
      setExcelErrors([]);
      setExcelWarnings([]);
      setExcelMissingBarcodeCount(0);
      setExcelFileName('');
      setConfirmReplaceExcel(false);
      lastExcelFileRef.current = null;
    } catch (err) {
      console.error('Excel import failed:', err);
      setExcelActionError(formatBatchError(err));
    } finally {
      setImportingExcel(false);
      setExcelImportStatus('');
    }
  };

  const handleDeleteProduct = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    const path = `stores/${storeId}/products/${deleteTarget.id}`;
    try {
      await deleteDoc(doc(db, 'stores', storeId, 'products', deleteTarget.id));
      setDeleteTarget(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    } finally {
      setDeleting(false);
    }
  };

  const isClearConfirmValid = (() => {
    const normalized = normalizeSearchText(clearConfirmText).replace(
      /\s+/g,
      ' '
    );
    return normalized === 'xoa kho';
  })();

  const handleClearAllProducts = async () => {
    if (clearingAll || !isClearConfirmValid) return;
    setClearingAll(true);
    setClearError(null);
    const estimatedTotal = products.length;
    setClearProgress({ done: 0, total: estimatedTotal });

    try {
      const totalDeleted = await deleteAllStoreProducts((done) => {
        setClearProgress({ done, total: Math.max(estimatedTotal, done) });
      });

      setSelectedIds([]);
      setSearchQuery('');
      setCategoryFilter('Tất cả');
      setStockFilter('all');
      setShowClearAllModal(false);
      setClearConfirmText('');
      setInventoryNotice(
        `Đã xóa toàn bộ ${formatNumber(totalDeleted)} mặt hàng trong kho. Bạn có thể bấm "Nhập Excel" để nhập lại danh sách mới.`
      );
    } catch (err) {
      console.error('Clear all products failed:', err);
      setClearError(formatBatchError(err));
    } finally {
      setClearingAll(false);
      setClearProgress(null);
    }
  };

  return (
    <div className="space-y-6">
      {inventoryNotice && (
        <div className="flex items-center justify-between gap-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-4 py-3 text-sm">
          <span>{inventoryNotice}</span>
          <button
            type="button"
            onClick={() => setInventoryNotice(null)}
            className="p-1 text-emerald-600 hover:text-emerald-900 shrink-0"
            aria-label="Đóng thông báo"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4-Column Flat Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">
            Tổng mặt hàng
          </div>
          <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatNumber(metrics.skuCount)}
          </div>
          <div className="text-xs text-slate-500">Đang kinh doanh</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">
            Tổng đơn vị lẻ tồn
          </div>
          <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatNumber(metrics.totalUnits)}
          </div>
          <div className="text-xs text-slate-500">Trong kho hiện tại</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">
            Giá trị vốn tồn kho
          </div>
          <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatVND(metrics.totalCostValue)}
          </div>
          <div className="text-xs text-slate-500">Tính theo giá nhập lẻ</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">
            Cảnh báo tồn kho
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums ${
              metrics.alertCount > 0 ? 'text-amber-600' : 'text-emerald-600'
            }`}
          >
            {formatNumber(metrics.alertCount)}
          </div>
          <div className="text-xs text-slate-500 tabular-nums">
            {metrics.outCount} hết hàng · {metrics.lowCount} sắp hết
          </div>
        </div>
      </div>

      {/* Toolbar & Sub-tabs */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setSubTab('catalog')}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                subTab === 'catalog'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              Danh sách hàng hóa ({formatNumber(products.length)})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('movements')}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                subTab === 'movements'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Nhật ký nhập / xuất kho
            </button>
          </div>

          {subTab === 'catalog' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px] flex gap-1.5">
                <form
                  onSubmit={(e) => e.preventDefault()}
                  autoComplete="off"
                  className="relative flex-1"
                >
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    name="inventory_search_q"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    enterKeyHint="search"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setCatalogPage(1);
                    }}
                    placeholder="Tìm mã vạch, tên sản phẩm..."
                    className="w-full h-10 pl-9 pr-8 text-base sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-emerald-600"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setCatalogPage(1);
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
                      aria-label="Xóa tìm kiếm"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </form>
                <button
                  type="button"
                  onClick={() => {
                    unlockScannerAudio();
                    setCameraMode('search');
                  }}
                  title="Quét mã vạch bằng Camera"
                  className="h-10 px-3 inline-flex items-center justify-center text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg shrink-0"
                  aria-label="Quét mã bằng camera"
                >
                  <Camera className="w-4 h-4" />
                </button>
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setCatalogPage(1);
                }}
                className="h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
              >
                <option value="Tất cả">Tất cả danh mục</option>
                {allCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              <select
                value={stockFilter}
                onChange={(e) => {
                  setStockFilter(e.target.value as StockFilter);
                  setCatalogPage(1);
                }}
                className="h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
              >
                <option value="all">Mọi trạng thái</option>
                <option value="in_stock">Còn hàng</option>
                <option value="low_stock">Sắp hết</option>
                <option value="out_of_stock">Hết hàng</option>
                <option value="expiring_soon">Cận hạn (≤90 ngày)</option>
                <option value="expired">Đã hết hạn</option>
              </select>

              <button
                type="button"
                onClick={openBulkLabels}
                disabled={products.length === 0}
                className="h-10 px-3.5 inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Tag className="w-4 h-4 text-emerald-600" />
                {selectedIds.length > 0
                  ? `In tem (${selectedIds.length})`
                  : 'In tem'}
              </button>

              <button
                type="button"
                onClick={() => exportProductsToExcel(products, storeName)}
                disabled={products.length === 0}
                className="h-10 px-3.5 inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-4 h-4 text-slate-500" />
                Xuất Excel
              </button>

              <button
                type="button"
                onClick={() => {
                  setExcelSuccessNotice(null);
                  setExcelActionError(null);
                  setConfirmReplaceExcel(false);
                  setShowExcelModal(true);
                }}
                className="h-10 px-3.5 inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-4 h-4 text-emerald-600" />
                Nhập Excel
              </button>

              <button
                type="button"
                onClick={() => {
                  setClearConfirmText('');
                  setClearError(null);
                  setShowClearAllModal(true);
                }}
                disabled={products.length === 0}
                title="Xóa toàn bộ sản phẩm trong kho để nhập lại"
                className="h-10 px-3.5 inline-flex items-center gap-1.5 text-sm font-medium text-rose-600 bg-white border border-rose-200 hover:bg-rose-50 disabled:opacity-50 disabled:hover:bg-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-4 h-4" />
                Xóa kho
              </button>

              <button
                type="button"
                onClick={openCreateModal}
                className="h-10 px-4 inline-flex items-center gap-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                Thêm sản phẩm
              </button>
            </div>
          )}
        </div>

        {subTab === 'catalog' ? (
          loadingProducts ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-medium text-slate-900">
                Chưa có sản phẩm nào phù hợp
              </p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowExcelModal(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  Nhập từ Excel
                </button>
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
                >
                  <Plus className="w-4 h-4" />
                  Thêm sản phẩm
                </button>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                    <th className="py-3 pl-4 pr-2 w-8">
                      <input
                        type="checkbox"
                        checked={
                          filteredProducts.length > 0 &&
                          filteredProducts.every((p) =>
                            selectedIds.includes(p.id)
                          )
                        }
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedIds(filteredProducts.map((p) => p.id));
                          } else {
                            setSelectedIds([]);
                          }
                        }}
                        className="w-4 h-4 rounded border-slate-300 text-emerald-600"
                        aria-label="Chọn tất cả để in tem"
                      />
                    </th>
                    <th className="py-3 px-3">Mã vạch / SKU</th>
                    <th className="py-3 px-3">Tên mặt hàng</th>
                    <th className="py-3 px-3">ĐVT &amp; Quy đổi</th>
                    <th className="py-3 px-3 text-right">Giá nhập lẻ</th>
                    <th className="py-3 px-3 text-right">Giá bán &amp; KM</th>
                    <th className="py-3 px-3 text-right">Giá đơn vị lớn</th>
                    <th className="py-3 px-3 text-right">Tồn kho</th>
                    <th className="py-3 px-3">Trạng thái</th>
                    <th className="py-3 px-4 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {paginatedProducts.map((p) => {
                    const outOfStock = p.stock <= 0;
                    const lowStock = !outOfStock && p.stock <= p.minStock;
                    const allUnits = getProductUnits(p);
                    const secondaryUnits = allUnits.slice(1);
                    const allBarcodes = getAllProductBarcodes(p);
                    const extraBarcodeCount = Math.max(
                      0,
                      allBarcodes.length - 1
                    );
                    const largestUnit =
                      secondaryUnits.length > 0
                        ? [...secondaryUnits].sort(
                            (a, b) => b.conversion - a.conversion
                          )[0]
                        : null;
                    const largestQtyApprox = largestUnit
                      ? Math.floor(p.stock / largestUnit.conversion)
                      : 0;
                    const checked = selectedIds.includes(p.id);
                    const promoType = p.promoType ?? 'none';

                    return (
                      <tr
                        key={p.id}
                        className={`transition-colors ${
                          checked
                            ? 'bg-emerald-50/40'
                            : 'hover:bg-slate-50/80'
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelectId(p.id)}
                            className="w-4 h-4 rounded border-slate-300 text-emerald-600"
                            aria-label={`Chọn ${p.name}`}
                          />
                        </td>
                        <td className="py-2.5 px-3 font-mono text-xs text-slate-600">
                          <div>{p.barcode}</div>
                          {extraBarcodeCount > 0 && (
                            <div
                              className="text-[10.5px] font-sans text-emerald-700 font-medium"
                              title={allBarcodes.join(', ')}
                            >
                              +{extraBarcodeCount} mã phụ/đơn vị
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900">
                            {p.name}
                          </div>
                          <div className="text-xs text-slate-500">
                            {p.category}
                            {promoType !== 'none' && p.promoLabel && (
                              <span className="text-amber-700 font-medium">
                                {' '}
                                · {p.promoLabel}
                              </span>
                            )}
                          </div>
                          {(p.batchNumber || p.expiryDate || p.usageNote) && (() => {
                            const exp = getExpiryStatus(p.expiryDate);
                            return (
                              <div className="text-[11px] mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                {p.batchNumber && (
                                  <span className="font-mono text-slate-500">
                                    Lô: {p.batchNumber}
                                  </span>
                                )}
                                {exp.status !== 'none' && (
                                  <span
                                    className={`font-medium ${
                                      exp.status === 'expired'
                                        ? 'text-rose-700'
                                        : exp.status === 'expiring_soon'
                                        ? 'text-amber-700'
                                        : 'text-slate-500'
                                    }`}
                                  >
                                    {exp.label}
                                  </span>
                                )}
                                {p.usageNote && (
                                  <span className="text-slate-500 truncate max-w-[260px]">
                                    {p.usageNote}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                          <div>{p.unit}</div>
                          {secondaryUnits.map((su) => (
                            <div
                              key={su.key}
                              className="text-slate-400 tabular-nums"
                            >
                              1 {su.unit} = {su.conversion} {p.unit}
                              {su.barcode ? ` · ${su.barcode}` : ''}
                            </div>
                          ))}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-600 tabular-nums">
                          {formatVND(p.costPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {promoType === 'free' ? (
                            <div>
                              <div className="font-bold text-amber-700">
                                0 ₫ (Tặng KM)
                              </div>
                              {p.sellPrice > 0 && (
                                <div className="text-[11px] text-slate-400 line-through">
                                  Gốc: {formatVND(p.sellPrice)}
                                </div>
                              )}
                            </div>
                          ) : promoType === 'discount_price' ? (
                            <div>
                              <div className="font-bold text-emerald-700">
                                {formatVND(p.promoPrice ?? p.sellPrice)}
                              </div>
                              <div className="text-[11px] text-slate-400 line-through">
                                Gốc: {formatVND(p.sellPrice)}
                              </div>
                            </div>
                          ) : promoType === 'buy_x_get_y' ? (
                            <div>
                              <div className="font-semibold text-slate-900">
                                {formatVND(p.sellPrice)}
                              </div>
                              <div className="text-[11px] font-sans font-semibold text-amber-700">
                                Mua {p.promoBuyQty ?? 1} tặng{' '}
                                {p.promoGiftQty ?? 0} (0₫)
                              </div>
                            </div>
                          ) : (
                            <span className="font-semibold text-slate-900">
                              {formatVND(p.sellPrice)}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-emerald-700 tabular-nums whitespace-nowrap">
                          {secondaryUnits.length > 0 ? (
                            <div className="space-y-0.5">
                              {secondaryUnits.map((su) => (
                                <div key={su.key} className="text-xs">
                                  <span className="font-sans text-slate-500 mr-1">
                                    {su.unit}:
                                  </span>
                                  {formatVND(su.sellPrice)}
                                </div>
                              ))}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          <div className="font-bold text-slate-900">
                            {formatNumber(p.stock)} {p.unit}
                          </div>
                          {largestUnit && (
                            <div className="text-[11px] text-slate-400">
                              ~{largestQtyApprox} {largestUnit.unit}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-xs font-medium whitespace-nowrap">
                          {outOfStock ? (
                            <span className="text-rose-600">Hết hàng</span>
                          ) : lowStock ? (
                            <span className="text-amber-600">Sắp hết</span>
                          ) : (
                            <span className="text-emerald-600">Còn hàng</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openSingleLabel(p)}
                              className="px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md inline-flex items-center gap-1 transition-colors"
                              title="In tem mã vạch & giá bán"
                            >
                              <Tag className="w-3.5 h-3.5 text-slate-500" />
                              In tem
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setImportTarget(p);
                                setImportUnitKey(
                                  largestUnit ? largestUnit.key : 'base'
                                );
                                setImportQty(largestUnit ? '2' : '10');
                                setImportNote('');
                              }}
                              className="px-2 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50 rounded-md inline-flex items-center gap-1 transition-colors"
                              title="Nhập thêm hàng"
                            >
                              <ArrowDownToLine className="w-3.5 h-3.5" />
                              Nhập kho
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(p)}
                              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                              aria-label={`Sửa ${p.name}`}
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(p)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
                              aria-label={`Xóa ${p.name}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {filteredProducts.length > CATALOG_PAGE_SIZE && (
                <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 tabular-nums">
                  <span>
                    Hiển thị{' '}
                    <strong className="text-slate-900">
                      {formatNumber(catalogStartIdx + 1)}–
                      {formatNumber(
                        Math.min(
                          catalogStartIdx + CATALOG_PAGE_SIZE,
                          filteredProducts.length
                        )
                      )}
                    </strong>{' '}
                    / {formatNumber(filteredProducts.length)} mặt hàng
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safeCatalogPage <= 1}
                      onClick={() =>
                        setCatalogPage((p) => Math.max(1, p - 1))
                      }
                      className="px-3 py-1.5 font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40"
                    >
                      Trước
                    </button>
                    <span className="font-mono font-medium text-slate-800 px-1">
                      {safeCatalogPage} / {totalCatalogPages}
                    </span>
                    <button
                      type="button"
                      disabled={safeCatalogPage >= totalCatalogPages}
                      onClick={() =>
                        setCatalogPage((p) =>
                          Math.min(totalCatalogPages, p + 1)
                        )
                      }
                      className="px-3 py-1.5 font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40"
                    >
                      Sau
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        ) : loadingMovements ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : movements.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Chưa có lịch sử nhập hoặc xuất kho nào được ghi nhận.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Thời gian</th>
                  <th className="py-3 px-4">Loại giao dịch</th>
                  <th className="py-3 px-4">Mặt hàng</th>
                  <th className="py-3 px-4 text-right">Thay đổi</th>
                  <th className="py-3 px-4 text-right">Tồn sau GD</th>
                  <th className="py-3 px-4">Ghi chú</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {formatDateTime(m.createdAt)}
                    </td>
                    <td className="py-2.5 px-4 text-xs font-medium whitespace-nowrap">
                      {m.type === 'import' ? (
                        <span className="text-emerald-700">Nhập kho</span>
                      ) : m.type === 'sale' ? (
                        <span className="text-slate-700">Xuất bán</span>
                      ) : (
                        <span className="text-amber-700">Điều chỉnh</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      {m.productName}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono font-semibold tabular-nums ${
                        m.quantityDelta > 0
                          ? 'text-emerald-600'
                          : 'text-rose-600'
                      }`}
                    >
                      {m.quantityDelta > 0
                        ? `+${formatNumber(m.quantityDelta)}`
                        : formatNumber(m.quantityDelta)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-slate-900 tabular-nums">
                      {formatNumber(m.stockAfter)}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-500">
                      {m.note || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add/Edit Product Modal (with Camera Barcode Scan + Thùng / Gói) */}
      {showProductModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editingProduct ? 'Cập nhật mặt hàng' : 'Thêm mặt hàng mới'}
              </h3>
              <button
                type="button"
                onClick={() => setShowProductModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveProduct} className="space-y-4">
              {formError && (
                <div className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Mã vạch chính ({formUnit || 'lẻ'})
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      required
                      maxLength={FIELD_LIMITS.BARCODE_MAX}
                      value={formBarcode}
                      onChange={(e) => setFormBarcode(e.target.value)}
                      placeholder="Mã hộp / chai / gói lẻ"
                      className="flex-1 h-10 px-3 font-mono text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        unlockScannerAudio();
                        setCameraMode('form');
                      }}
                      title="Quét mã vạch sản phẩm bằng Camera"
                      className="h-10 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg inline-flex items-center justify-center shrink-0"
                    >
                      <Camera className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Danh mục
                  </label>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value)}
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  >
                    {allCategories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mã vạch phụ khác cho {formUnit || 'đơn vị lẻ'} (nếu đổi mẫu/lô — cách nhau bằng dấu phẩy)
                </label>
                <input
                  type="text"
                  value={formExtraBarcodes}
                  onChange={(e) => setFormExtraBarcodes(e.target.value)}
                  placeholder="Ví dụ: 8934673100113, 8934673100114"
                  className="w-full h-9 px-3 font-mono text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tên mặt hàng
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={FIELD_LIMITS.PRODUCT_NAME_MAX}
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="Ví dụ: Sữa tươi Vinamilk 180ml"
                    className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    autoFocus
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Đơn vị bán lẻ
                  </label>
                  <input
                    type="text"
                    required
                    list="inventory-unit-options"
                    maxLength={FIELD_LIMITS.UNIT_MAX}
                    value={formUnit}
                    onChange={(e) => setFormUnit(e.target.value)}
                    placeholder="Hộp, Vỉ, Viên, Gói..."
                    className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                  <datalist id="inventory-unit-options">
                    {PRODUCT_UNITS.map((u) => (
                      <option key={u} value={u} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Giá nhập lẻ (₫)
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={formCostPrice}
                    onChange={(e) => setFormCostPrice(e.target.value)}
                    placeholder="0"
                    className="w-full h-10 px-3 font-mono text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Giá bán (₫)
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={formSellPrice}
                    onChange={(e) => setFormSellPrice(e.target.value)}
                    placeholder="0"
                    className="w-full h-10 px-3 font-mono text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tồn kho (lẻ)
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={formStock}
                    onChange={(e) => setFormStock(e.target.value)}
                    className="w-full h-10 px-3 font-mono text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Mức báo hết
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={formMinStock}
                    onChange={(e) => setFormMinStock(e.target.value)}
                    className="w-full h-10 px-3 font-mono text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              {/* Multi-Unit & Multi-Barcode Conversion Section (e.g. Vỉ, Lốc, Thùng) */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-800">
                      Đơn vị quy đổi &amp; Mã vạch riêng (Vỉ / Lốc / Thùng...)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Quét đúng mã vỉ hoặc mã thùng khi bán sẽ tự động tính giá và trừ kho đúng số lượng.
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {formExtraUnits.length < FIELD_LIMITS.EXTRA_UNITS_MAX && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            addExtraUnitRow({ unit: 'Vỉ', conversion: 4 })
                          }
                          className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg"
                        >
                          + Vỉ (×4)
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            addExtraUnitRow({ unit: 'Thùng', conversion: 48 })
                          }
                          className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg"
                        >
                          + Thùng
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {formExtraUnits.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => addExtraUnitRow()}
                    className="w-full py-2 border border-dashed border-slate-300 rounded-lg text-xs font-medium text-slate-600 hover:border-emerald-600 hover:text-emerald-700 transition-colors"
                  >
                    + Thêm đơn vị bán lớn (mã vỉ, mã lốc, mã thùng...)
                  </button>
                ) : (
                  <div className="space-y-2.5">
                    {formExtraUnits.map((row, idx) => (
                      <div
                        key={idx}
                        className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-2"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                          <div className="sm:col-span-5">
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Mã vạch riêng (nếu có)
                            </label>
                            <div className="flex gap-1">
                              <input
                                type="text"
                                maxLength={FIELD_LIMITS.BARCODE_MAX}
                                value={row.barcode}
                                onChange={(e) =>
                                  updateExtraUnitRow(idx, {
                                    barcode: e.target.value,
                                  })
                                }
                                placeholder={`Mã ${row.unit || 'đơn vị'}`}
                                className="flex-1 h-9 px-2.5 font-mono text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  unlockScannerAudio();
                                  setCameraMode(`unit:${idx}`);
                                }}
                                title={`Quét mã ${row.unit || 'đơn vị'}`}
                                className="h-9 px-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg shrink-0"
                              >
                                <Camera className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Đơn vị
                            </label>
                            <input
                              type="text"
                              required
                              list="inventory-unit-options"
                              maxLength={FIELD_LIMITS.UNIT_MAX}
                              value={row.unit}
                              onChange={(e) =>
                                updateExtraUnitRow(idx, {
                                  unit: e.target.value,
                                })
                              }
                              placeholder="Vỉ / Thùng"
                              className="w-full h-9 px-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                            />
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              SL ({formUnit || 'lẻ'})
                            </label>
                            <input
                              type="number"
                              required
                              min={1}
                              max={10000}
                              value={row.conversion}
                              onChange={(e) =>
                                updateExtraUnitRow(idx, {
                                  conversion: Math.max(
                                    1,
                                    Number(e.target.value) || 1
                                  ),
                                })
                              }
                              className="w-full h-9 px-2 font-mono text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 tabular-nums"
                            />
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Giá bán (₫)
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={row.sellPrice}
                              onChange={(e) =>
                                updateExtraUnitRow(idx, {
                                  sellPrice: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                })
                              }
                              className="w-full h-9 px-2 font-mono text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 tabular-nums"
                            />
                          </div>

                          <div className="sm:col-span-1 flex justify-end">
                            <button
                              type="button"
                              onClick={() => removeExtraUnitRow(idx)}
                              className="h-9 w-9 inline-flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                              aria-label="Xóa đơn vị"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Promotion & 0d Configuration Section */}
              <div className="bg-amber-50/50 border border-amber-200/80 rounded-xl p-3.5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-900">
                      Chương trình khuyến mại &amp; Hàng 0₫
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Cấu hình tại kho để màn hình bán hàng và hóa đơn tự động áp dụng, tránh tích nhầm 0₫.
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hình thức áp dụng
                  </label>
                  <select
                    value={formPromoType}
                    onChange={(e) => setFormPromoType(e.target.value as PromoType)}
                    className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  >
                    <option value="none">Không khuyến mại (Bán theo giá gốc)</option>
                    <option value="discount_price">Giảm giá trực tiếp từ giá gốc</option>
                    <option value="buy_x_get_y">Mua X tặng Y (hàng tặng 0₫)</option>
                    <option value="free">Hàng tặng miễn phí 0₫ (giữ giá gốc đối chiếu)</option>
                  </select>
                </div>

                {formPromoType === 'discount_price' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Giá sau khuyến mại (₫ / {formUnit || 'lẻ'})
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        value={formPromoPrice}
                        onChange={(e) => setFormPromoPrice(e.target.value)}
                        placeholder="Ví dụ: 8500"
                        className="w-full h-9 px-3 font-mono text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                      />
                      {(Number(formSellPrice) || 0) > 0 &&
                        Number(formPromoPrice) >= 0 &&
                        formPromoPrice !== '' && (
                          <div className="text-[11px] text-emerald-700 mt-1 font-mono tabular-nums">
                            Giảm{' '}
                            {formatVND(
                              Math.max(
                                0,
                                (Number(formSellPrice) || 0) -
                                  (Number(formPromoPrice) || 0)
                              )
                            )}{' '}
                            so với giá gốc
                          </div>
                        )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Tên chương trình (in lên phiếu)
                      </label>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.PROMO_LABEL_MAX}
                        value={formPromoLabel}
                        onChange={(e) => setFormPromoLabel(e.target.value)}
                        placeholder="Ví dụ: Giảm giá cuối tuần"
                        className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                  </div>
                )}

                {formPromoType === 'buy_x_get_y' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Số lượng mua ({formUnit || 'lẻ'})
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        max={10000}
                        value={formPromoBuyQty}
                        onChange={(e) => setFormPromoBuyQty(e.target.value)}
                        className="w-full h-9 px-3 font-mono text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Số lượng tặng 0₫
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        max={10000}
                        value={formPromoGiftQty}
                        onChange={(e) => setFormPromoGiftQty(e.target.value)}
                        className="w-full h-9 px-3 font-mono text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Tên chương trình (in phiếu)
                      </label>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.PROMO_LABEL_MAX}
                        value={formPromoLabel}
                        onChange={(e) => setFormPromoLabel(e.target.value)}
                        placeholder={`Mua ${formPromoBuyQty || 10} tặng ${
                          formPromoGiftQty || 1
                        }`}
                        className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                  </div>
                )}

                {formPromoType === 'free' && (
                  <div className="space-y-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Tên / Lý do tặng 0₫ (in lên hóa đơn)
                      </label>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.PROMO_LABEL_MAX}
                        value={formPromoLabel}
                        onChange={(e) => setFormPromoLabel(e.target.value)}
                        placeholder="Ví dụ: Quà tặng kèm / Hàng mẫu 0₫"
                        className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                    <p className="text-[11px] text-amber-800">
                      Khi bán hàng chọn mặt hàng này, đơn giá tự động là 0₫ và hóa đơn vẫn hiển thị giá gốc ({formatVND(Number(formSellPrice) || 0)}) để đối chiếu.
                    </p>
                  </div>
                )}
              </div>

              {/* Optional Pharmacy / Supplement / Medical Supply Info */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                <div>
                  <div className="text-xs font-semibold text-slate-800">
                    Thông tin Thuốc / Thực phẩm chức năng / Vật tư y tế (tùy chọn)
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Theo dõi số lô, hạn sử dụng (hệ thống tự cảnh báo cận hạn ≤ 90 ngày) và ghi chú cách dùng / hoạt chất.
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Số lô sản xuất
                    </label>
                    <input
                      type="text"
                      maxLength={FIELD_LIMITS.BATCH_MAX}
                      value={formBatchNumber}
                      onChange={(e) => setFormBatchNumber(e.target.value)}
                      placeholder="VD: LO240501"
                      className="w-full h-9 px-3 font-mono text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Hạn sử dụng (HSD)
                    </label>
                    <input
                      type="date"
                      value={formExpiryDate}
                      onChange={(e) => setFormExpiryDate(e.target.value)}
                      className="w-full h-9 px-3 font-mono text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hoạt chất / Hướng dẫn dùng / Bảo quản
                  </label>
                  <input
                    type="text"
                    maxLength={FIELD_LIMITS.USAGE_NOTE_MAX}
                    value={formUsageNote}
                    onChange={(e) => setFormUsageNote(e.target.value)}
                    placeholder="VD: Acetylcysteine 200mg · Uống sau ăn, bảo quản nơi khô ráo"
                    className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowProductModal(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg"
                >
                  {savingProduct ? 'Đang lưu...' : 'Lưu sản phẩm'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock Import Modal */}
      {importTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Nhập thêm hàng vào kho
              </h3>
              <button
                type="button"
                onClick={() => setImportTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="text-sm bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-0.5">
              <div className="font-semibold text-slate-900">
                {importTarget.name}
              </div>
              <div className="text-xs text-slate-500 font-mono tabular-nums">
                Tồn hiện tại: {formatNumber(importTarget.stock)}{' '}
                {importTarget.unit}
              </div>
            </div>
            <form onSubmit={handleImportStock} className="space-y-3">
              {(() => {
                const unitList = getProductUnits(importTarget);
                const selectedUnit =
                  unitList.find((u) => u.key === importUnitKey) ?? unitList[0];
                return (
                  <>
                    {unitList.length > 1 && (
                      <div className="flex flex-wrap gap-1.5 p-1 bg-slate-100 rounded-lg">
                        {unitList.map((u) => (
                          <button
                            key={u.key}
                            type="button"
                            onClick={() => setImportUnitKey(u.key)}
                            className={`flex-1 min-w-[90px] py-1.5 px-2 text-xs font-semibold rounded-md whitespace-nowrap ${
                              selectedUnit.key === u.key
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600'
                            }`}
                          >
                            {u.unit}
                            {u.conversion > 1 ? ` (×${u.conversion})` : ''}
                          </button>
                        ))}
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Số lượng nhập thêm ({selectedUnit.unit})
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        value={importQty}
                        onChange={(e) => setImportQty(e.target.value)}
                        className="w-full h-10 px-3 font-mono text-sm font-semibold border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                        autoFocus
                      />
                      {selectedUnit.conversion > 1 && (
                        <div className="text-xs text-emerald-700 mt-1 font-mono tabular-nums">
                          Quy đổi cộng kho: +
                          {formatNumber(
                            (Number(importQty) || 0) * selectedUnit.conversion
                          )}{' '}
                          {importTarget.unit}
                        </div>
                      )}
                    </div>
                  </>
                );
              })()}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Ghi chú / Nhà cung cấp
                </label>
                <input
                  type="text"
                  maxLength={FIELD_LIMITS.NOTE_MAX}
                  value={importNote}
                  onChange={(e) => setImportNote(e.target.value)}
                  placeholder="Ví dụ: Nhập đại lý Minh Anh"
                  className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setImportTarget(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={importing}
                  className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg"
                >
                  {importing ? 'Đang nhập...' : 'Xác nhận nhập kho'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Excel Import Modal */}
      {showExcelModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-3xl w-full p-6 space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Nhập hàng hóa &amp; tồn kho từ Excel (.xlsx / .csv)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Chọn chế độ nhập: giữ nguyên kho cũ để thêm mới/cộng dồn, hoặc xóa toàn bộ danh mục cũ rồi nhập mới từ tệp Excel.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowExcelModal(false)}
                disabled={importingExcel}
                className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Import Mode Selector */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={importingExcel}
                onClick={() => handleChangeExcelImportMode('merge')}
                className={`text-left p-3 rounded-xl border transition-colors ${
                  excelImportMode === 'merge'
                    ? 'bg-emerald-50/70 border-emerald-600'
                    : 'bg-white border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ${
                      excelImportMode === 'merge'
                        ? 'border-emerald-600 bg-emerald-600'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                  <span className="text-sm font-semibold text-slate-900">
                    Thêm mới &amp; cập nhật
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 mt-1 pl-5">
                  Giữ nguyên kho hiện tại. Mã mới sẽ tạo thêm, mã trùng sẽ cập nhật giá và cộng dồn tồn kho.
                </p>
              </button>

              <button
                type="button"
                disabled={importingExcel}
                onClick={() => handleChangeExcelImportMode('replace')}
                className={`text-left p-3 rounded-xl border transition-colors ${
                  excelImportMode === 'replace'
                    ? 'bg-rose-50/70 border-rose-600'
                    : 'bg-white border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ${
                      excelImportMode === 'replace'
                        ? 'border-rose-600 bg-rose-600'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                  <span className="text-sm font-semibold text-slate-900">
                    Xóa toàn bộ &amp; nhập mới
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 mt-1 pl-5">
                  Xóa hết {formatNumber(products.length)} mặt hàng cũ trong kho rồi nhập mới hoàn toàn theo file Excel.
                </p>
              </button>
            </div>

            {excelImportMode === 'replace' && products.length > 0 && (
              <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-rose-800">
                    Toàn bộ{' '}
                    <strong className="font-mono tabular-nums">
                      {formatNumber(products.length)}
                    </strong>{' '}
                    mặt hàng cũ sẽ bị xóa vĩnh viễn khi xác nhận nhập. Hóa đơn &amp; lịch sử cũ vẫn giữ nguyên.
                  </p>
                  <button
                    type="button"
                    onClick={() => exportProductsToExcel(products, storeName)}
                    disabled={importingExcel}
                    className="h-8 px-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg inline-flex items-center gap-1 shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Sao lưu Excel cũ
                  </button>
                </div>
                <label className="flex items-center gap-2 text-xs font-medium text-rose-900 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={confirmReplaceExcel}
                    disabled={importingExcel}
                    onChange={(e) => setConfirmReplaceExcel(e.target.checked)}
                    className="w-4 h-4 rounded border-rose-300 text-rose-600 focus:ring-rose-600"
                  />
                  <span>
                    Tôi xác nhận xóa {formatNumber(products.length)} mặt hàng cũ và thay bằng danh sách trong file Excel
                  </span>
                </label>
              </div>
            )}

            <div className="space-y-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleExcelFileSelected}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={importingExcel}
                    className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg inline-flex items-center gap-2"
                  >
                    <Upload className="w-4 h-4" />
                    Chọn tệp Excel từ máy
                  </button>
                  {excelFileName && (
                    <span className="text-xs font-mono text-slate-700">
                      {excelFileName}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={downloadProductTemplateExcel}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Tải file Excel mẫu
                </button>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoGenMissingBarcode}
                  disabled={importingExcel}
                  onChange={(e) => handleToggleAutoGenBarcode(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                />
                <span>
                  Tự tạo mã nội bộ (SP...) cho dòng có tên sản phẩm nhưng thiếu mã vạch
                  {excelMissingBarcodeCount > 0 && (
                    <span className="ml-1 font-medium text-amber-700">
                      ({excelMissingBarcodeCount} dòng)
                    </span>
                  )}
                </span>
              </label>
            </div>

            {excelFileName && !excelSuccessNotice && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 px-1 tabular-nums">
                {excelImportMode === 'replace' ? (
                  <span>
                    Sẽ xóa{' '}
                    <strong className="text-rose-700">
                      {formatNumber(products.length)}
                    </strong>{' '}
                    mặt hàng cũ và tạo mới{' '}
                    <strong className="text-slate-900">
                      {formatNumber(excelRows.length)}
                    </strong>{' '}
                    dòng
                  </span>
                ) : (
                  <span>
                    Sẵn sàng nhập{' '}
                    <strong className="text-slate-900">
                      {formatNumber(excelRows.length)}
                    </strong>{' '}
                    dòng (
                    {excelStats.newCount} tạo mới · {excelStats.updateCount} cập nhật)
                  </span>
                )}
                {excelErrors.length > 0 && (
                  <span className="text-rose-700 font-medium">
                    · {excelErrors.length} dòng bỏ qua
                  </span>
                )}
                {excelWarnings.length > 0 && (
                  <span className="text-amber-700 font-medium">
                    · {excelWarnings.length} lưu ý
                  </span>
                )}
              </div>
            )}

            {excelActionError && (
              <div className="text-xs font-medium text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-4 py-3">
                {excelActionError}
              </div>
            )}

            {excelSuccessNotice && (
              <div className="text-sm font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3">
                {excelSuccessNotice}
              </div>
            )}

            {excelErrors.length > 0 && (
              <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3 space-y-2 max-h-36 overflow-y-auto">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-rose-800">
                    Dòng cần kiểm tra ({excelErrors.length} dòng bị bỏ qua — các dòng hợp lệ vẫn nhập bình thường):
                  </div>
                  {excelMissingBarcodeCount > 0 && !autoGenMissingBarcode && (
                    <button
                      type="button"
                      onClick={() => handleToggleAutoGenBarcode(true)}
                      className="px-2.5 py-1 text-[11px] font-semibold text-amber-800 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-md shrink-0"
                    >
                      Tự tạo mã nội bộ cho {excelMissingBarcodeCount} dòng
                    </button>
                  )}
                </div>
                <div className="space-y-1">
                  {excelErrors.map((err, i) => (
                    <div key={i}>{err}</div>
                  ))}
                </div>
              </div>
            )}

            {excelWarnings.length > 0 && (
              <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-1 max-h-24 overflow-y-auto">
                <div className="font-semibold text-amber-900">Lưu ý:</div>
                {excelWarnings.map((warn, i) => (
                  <div key={i}>{warn}</div>
                ))}
              </div>
            )}

            {excelRows.length > 0 && (
              <div className="border border-slate-200 rounded-lg overflow-auto flex-1 max-h-[340px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                    <tr className="font-semibold text-slate-600">
                      <th className="py-2.5 px-3">Dòng</th>
                      <th className="py-2.5 px-3">Trạng thái</th>
                      <th className="py-2.5 px-3">Mã vạch</th>
                      <th className="py-2.5 px-3">Tên sản phẩm</th>
                      <th className="py-2.5 px-3">Đơn vị / Quy đổi</th>
                      <th className="py-2.5 px-3 text-right">Giá bán lẻ</th>
                      <th className="py-2.5 px-3 text-right">SL nhập</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {excelRows.slice(0, 100).map((r) => (
                      <tr key={`${r.rowNumber}-${r.barcode}`}>
                        <td className="py-2 px-3 font-mono text-slate-400 tabular-nums">
                          {r.rowNumber}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap font-medium">
                          {r.matchedProductId ? (
                            <span className="text-amber-700">
                              Cộng kho (đang có {r.currentStock})
                            </span>
                          ) : (
                            <span className="text-emerald-700">Tạo mã mới</span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600">
                          <div>{r.barcode}</div>
                          {r.autoGeneratedBarcode && (
                            <div className="font-sans text-[10px] text-amber-700">
                              Mã nội bộ tự tạo
                            </div>
                          )}
                          {r.extraBarcodes.length > 0 && (
                            <div className="font-sans text-[10px] text-slate-400">
                              +{r.extraBarcodes.length} mã phụ
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-900">
                          {r.name}
                        </td>
                        <td className="py-2 px-3 text-slate-600">
                          <div>{r.unit}</div>
                          {r.extraUnits.length > 0 ? (
                            <div className="text-[11px] text-slate-500">
                              {r.extraUnits
                                .map((u) => `${u.unit} ×${u.conversion}`)
                                .join(' · ')}
                            </div>
                          ) : r.unitsPerPack > 1 ? (
                            <div className="text-[11px] text-slate-500">
                              1 {r.packUnit || 'Thùng'} = {r.unitsPerPack}
                            </div>
                          ) : null}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {formatVND(r.sellPrice)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                          +{formatNumber(r.importQty)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {excelRows.length > 100 && (
                  <div className="px-3 py-2 text-[11px] text-slate-500 bg-slate-50 border-t border-slate-200 text-center tabular-nums">
                    Đang xem trước 100 / {formatNumber(excelRows.length)} dòng — khi bấm xác nhận, hệ thống sẽ nhập toàn bộ {formatNumber(excelRows.length)} dòng.
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowExcelModal(false)}
                disabled={importingExcel}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg"
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={handleConfirmExcelImport}
                disabled={
                  excelRows.length === 0 ||
                  importingExcel ||
                  (excelImportMode === 'replace' &&
                    products.length > 0 &&
                    !confirmReplaceExcel)
                }
                className={`px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 rounded-lg ${
                  excelImportMode === 'replace'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {importingExcel
                  ? excelImportStatus || 'Đang nhập kho...'
                  : excelImportMode === 'replace' && products.length > 0
                  ? `Xóa kho cũ & nhập ${excelRows.length} dòng mới`
                  : `Xác nhận nhập ${excelRows.length} dòng`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Barcode & Price Label Printing Modal */}
      {labelModalItems && (
        <LabelPrintModal
          open={true}
          onClose={() => setLabelModalItems(null)}
          storeName={storeName}
          products={products}
          initialItems={labelModalItems}
          onPrintLabels={onPrintLabels}
        />
      )}

      {/* Camera Barcode Scanner for Inventory Search or Product Form */}
      <CameraScannerModal
        open={cameraMode !== null}
        onClose={() => setCameraMode(null)}
        continuous={false}
        title={
          cameraMode === 'form'
            ? 'Quét mã vạch chính sản phẩm'
            : cameraMode?.startsWith('unit:')
            ? 'Quét mã vạch cho đơn vị quy đổi'
            : 'Quét mã vạch để tìm trong kho'
        }
        onScanCode={(code) => {
          if (cameraMode === 'form') {
            setFormBarcode(code);
          } else if (cameraMode?.startsWith('unit:')) {
            const idx = Number(cameraMode.slice(5));
            if (Number.isFinite(idx)) {
              updateExtraUnitRow(idx, { barcode: code });
            }
          } else {
            setSearchQuery(code);
            setCatalogPage(1);
          }
          setCameraMode(null);
        }}
      />

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-sm w-full p-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900">Xóa mặt hàng?</h3>
            <p className="text-sm text-slate-600">
              Bạn chắc chắn muốn xóa{' '}
              <span className="font-semibold text-slate-900">
                {deleteTarget.name}
              </span>{' '}
              khỏi danh mục kho?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleDeleteProduct}
                disabled={deleting}
                className="px-4 py-2 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-lg"
              >
                {deleting ? 'Đang xóa...' : 'Xóa sản phẩm'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Clear All Inventory Confirmation Modal */}
      {showClearAllModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Xóa toàn bộ dữ liệu kho?
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Hành động này không thể hoàn tác sau khi xác nhận.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowClearAllModal(false)}
                disabled={clearingAll}
                className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-rose-50 border border-rose-200 rounded-lg p-3 text-xs text-rose-800 space-y-1.5">
              <p>
                Sẽ xóa vĩnh viễn toàn bộ{' '}
                <strong className="font-mono tabular-nums">
                  {formatNumber(products.length)}
                </strong>{' '}
                mặt hàng hiện có trong danh mục kho để bạn nhập lại từ đầu.
              </p>
              <p className="text-rose-700">
                Hóa đơn đã bán và nhật ký nhập/xuất cũ vẫn được giữ nguyên để đối chiếu doanh thu.
              </p>
            </div>

            <button
              type="button"
              onClick={() => exportProductsToExcel(products, storeName)}
              disabled={clearingAll || products.length === 0}
              className="w-full h-9 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-lg"
            >
              <Download className="w-3.5 h-3.5" />
              Tải file Excel sao lưu trước khi xóa
            </button>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">
                Gõ <span className="font-mono font-bold text-rose-700">XOA KHO</span> để xác nhận xóa toàn bộ:
              </label>
              <input
                type="text"
                value={clearConfirmText}
                onChange={(e) => setClearConfirmText(e.target.value)}
                disabled={clearingAll}
                placeholder="XOA KHO"
                autoFocus
                className="w-full h-10 px-3 text-sm font-mono uppercase bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-rose-500"
              />
            </div>

            {clearError && (
              <div className="text-xs font-medium text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2.5">
                {clearError}
              </div>
            )}

            {clearProgress && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-slate-600 tabular-nums">
                  <span>Đang xóa dữ liệu kho...</span>
                  <span className="font-mono">
                    {formatNumber(clearProgress.done)} /{' '}
                    {formatNumber(clearProgress.total)}
                  </span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-rose-600 transition-all"
                    style={{
                      width: `${
                        clearProgress.total > 0
                          ? Math.round(
                              (clearProgress.done / clearProgress.total) * 100
                            )
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowClearAllModal(false)}
                disabled={clearingAll}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleClearAllProducts}
                disabled={clearingAll || !isClearConfirmValid}
                className="px-4 py-2 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-lg"
              >
                {clearingAll
                  ? 'Đang xóa...'
                  : `Xóa toàn bộ ${formatNumber(products.length)} sản phẩm`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
