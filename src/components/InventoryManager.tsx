import { useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  serverTimestamp,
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
  normalizeSearchText,
} from '../utils/format';
import { CameraScannerModal } from './CameraScannerModal';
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

type StockFilter = 'all' | 'in_stock' | 'low_stock' | 'out_of_stock';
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

  // Camera scanner mode for inventory ('search' | 'form' | null)
  const [cameraMode, setCameraMode] = useState<'search' | 'form' | null>(null);

  // Label printing selection & modal
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [labelModalItems, setLabelModalItems] = useState<
    LabelPrintItem[] | null
  >(null);

  // Product create / edit modal
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [showProductModal, setShowProductModal] = useState(false);
  const [formBarcode, setFormBarcode] = useState('');
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState<string>(PRODUCT_CATEGORIES[0]);
  const [formUnit, setFormUnit] = useState('Gói');
  const [formPackUnit, setFormPackUnit] = useState('Thùng');
  const [formUnitsPerPack, setFormUnitsPerPack] = useState('1');
  const [formPackSellPrice, setFormPackSellPrice] = useState('');
  const [formCostPrice, setFormCostPrice] = useState('');
  const [formSellPrice, setFormSellPrice] = useState('');
  const [formPromoType, setFormPromoType] = useState<PromoType>('none');
  const [formPromoPrice, setFormPromoPrice] = useState('');
  const [formPromoBuyQty, setFormPromoBuyQty] = useState('10');
  const [formPromoGiftQty, setFormPromoGiftQty] = useState('1');
  const [formPromoLabel, setFormPromoLabel] = useState('');
  const [formStock, setFormStock] = useState('');
  const [formMinStock, setFormMinStock] = useState('5');
  const [savingProduct, setSavingProduct] = useState(false);

  // Stock import modal
  const [importTarget, setImportTarget] = useState<Product | null>(null);
  const [importByPack, setImportByPack] = useState(false);
  const [importQty, setImportQty] = useState('10');
  const [importNote, setImportNote] = useState('');
  const [importing, setImporting] = useState(false);

  // Excel import modal
  const [showExcelModal, setShowExcelModal] = useState(false);
  const [excelRows, setExcelRows] = useState<ImportedProductRow[]>([]);
  const [excelErrors, setExcelErrors] = useState<string[]>([]);
  const [excelFileName, setExcelFileName] = useState('');
  const [importingExcel, setImportingExcel] = useState(false);
  const [excelSuccessNotice, setExcelSuccessNotice] = useState<string | null>(
    null
  );
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);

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

  const filteredProducts = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    return products.filter((p) => {
      if (categoryFilter !== 'Tất cả' && p.category !== categoryFilter) {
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

      if (!q) return true;
      return (
        normalizeSearchText(p.name).includes(q) ||
        p.barcode.toLowerCase().includes(q)
      );
    });
  }, [products, searchQuery, categoryFilter, stockFilter]);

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
    setFormName('');
    setFormCategory(PRODUCT_CATEGORIES[0]);
    setFormUnit('Gói');
    setFormPackUnit('Thùng');
    setFormUnitsPerPack('1');
    setFormPackSellPrice('');
    setFormCostPrice('');
    setFormSellPrice('');
    setFormPromoType('none');
    setFormPromoPrice('');
    setFormPromoBuyQty('10');
    setFormPromoGiftQty('1');
    setFormPromoLabel('');
    setFormStock('0');
    setFormMinStock('5');
    setShowProductModal(true);
  };

  const openEditModal = (product: Product) => {
    setEditingProduct(product);
    setFormBarcode(product.barcode);
    setFormName(product.name);
    setFormCategory(product.category);
    setFormUnit(product.unit);
    setFormPackUnit(product.packUnit ?? '');
    setFormUnitsPerPack(String(product.unitsPerPack ?? 1));
    setFormPackSellPrice(
      product.packSellPrice !== undefined ? String(product.packSellPrice) : ''
    );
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
    setFormStock(String(product.stock));
    setFormMinStock(String(product.minStock));
    setShowProductModal(true);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProduct) return;

    const barcode = clampText(formBarcode, FIELD_LIMITS.BARCODE_MAX);
    const name = clampText(formName, FIELD_LIMITS.PRODUCT_NAME_MAX);
    const category = clampText(formCategory || 'Khác', FIELD_LIMITS.CATEGORY_MAX);
    const unit = clampText(formUnit || 'Cái', FIELD_LIMITS.UNIT_MAX);
    const unitsPerPack = clampNumber(Number(formUnitsPerPack) || 1, 1, 10000);
    const packUnit =
      unitsPerPack > 1
        ? clampText(formPackUnit || 'Thùng', FIELD_LIMITS.UNIT_MAX)
        : '';
    const costPrice = clampNumber(Number(formCostPrice) || 0, 0, 1_000_000_000);
    const sellPrice = clampNumber(Number(formSellPrice) || 0, 0, 1_000_000_000);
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

    const packSellPrice =
      unitsPerPack > 1
        ? clampNumber(
            Number(formPackSellPrice) || sellPrice * unitsPerPack,
            0,
            1_000_000_000
          )
        : 0;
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
          packUnit,
          unitsPerPack,
          packSellPrice,
          costPrice,
          sellPrice,
          promoType,
          promoPrice,
          promoBuyQty,
          promoGiftQty,
          promoLabel,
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
          packUnit,
          unitsPerPack,
          packSellPrice,
          costPrice,
          sellPrice,
          promoType,
          promoPrice,
          promoBuyQty,
          promoGiftQty,
          promoLabel,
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

    const conversion =
      importByPack && (importTarget.unitsPerPack ?? 1) > 1
        ? importTarget.unitsPerPack ?? 1
        : 1;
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
          ? `Nhập ${rawQty} ${importTarget.packUnit} (${baseDelta} ${importTarget.unit})`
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
      setImportByPack(false);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    } finally {
      setImporting(false);
    }
  };

  const handleExcelFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExcelFileName(file.name);
    setExcelSuccessNotice(null);
    const result = await parseProductsExcelFile(file, products);
    setExcelRows(result.rows);
    setExcelErrors(result.errors);
    e.target.value = '';
  };

  const handleConfirmExcelImport = async () => {
    if (excelRows.length === 0 || importingExcel) return;
    setImportingExcel(true);
    const path = `stores/${storeId}/products`;

    try {
      const CHUNK_SIZE = 150;
      for (let i = 0; i < excelRows.length; i += CHUNK_SIZE) {
        const chunk = excelRows.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);

        for (const row of chunk) {
          if (row.matchedProductId) {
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
              name: row.name,
              category: row.category,
              unit: row.unit,
              packUnit: row.unitsPerPack > 1 ? row.packUnit : '',
              unitsPerPack: row.unitsPerPack,
              packSellPrice: row.unitsPerPack > 1 ? row.packSellPrice : 0,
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
              name: row.name,
              category: row.category,
              unit: row.unit,
              packUnit: row.unitsPerPack > 1 ? row.packUnit : '',
              unitsPerPack: row.unitsPerPack,
              packSellPrice: row.unitsPerPack > 1 ? row.packSellPrice : 0,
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
      }

      setExcelSuccessNotice(
        `Đã nhập thành công ${excelRows.length} mặt hàng từ Excel vào kho.`
      );
      setExcelRows([]);
      setExcelErrors([]);
      setExcelFileName('');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    } finally {
      setImportingExcel(false);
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

  return (
    <div className="space-y-6">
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
              Danh sách hàng hóa ({products.length})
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
              <div className="relative flex-1 min-w-[210px] flex gap-1.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Tìm mã vạch, tên sản phẩm..."
                    className="w-full h-10 pl-9 pr-3 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-emerald-600"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setCameraMode('search')}
                  title="Quét mã vạch bằng Camera"
                  className="h-10 px-3 inline-flex items-center justify-center text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg shrink-0"
                  aria-label="Quét mã bằng camera"
                >
                  <Camera className="w-4 h-4" />
                </button>
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
              >
                <option value="Tất cả">Tất cả danh mục</option>
                {PRODUCT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              <select
                value={stockFilter}
                onChange={(e) => setStockFilter(e.target.value as StockFilter)}
                className="h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
              >
                <option value="all">Mọi trạng thái</option>
                <option value="in_stock">Còn hàng</option>
                <option value="low_stock">Sắp hết</option>
                <option value="out_of_stock">Hết hàng</option>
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
                  setShowExcelModal(true);
                }}
                className="h-10 px-3.5 inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-4 h-4 text-emerald-600" />
                Nhập Excel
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
                    <th className="py-3 px-3 text-right">Giá gốc &amp; KM</th>
                    <th className="py-3 px-3 text-right">Giá bán thùng</th>
                    <th className="py-3 px-3 text-right">Tồn kho</th>
                    <th className="py-3 px-3">Trạng thái</th>
                    <th className="py-3 px-4 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredProducts.map((p) => {
                    const outOfStock = p.stock <= 0;
                    const lowStock = !outOfStock && p.stock <= p.minStock;
                    const hasPack =
                      Boolean(p.packUnit?.trim()) && (p.unitsPerPack ?? 1) > 1;
                    const packQtyApprox = hasPack
                      ? Math.floor(p.stock / (p.unitsPerPack ?? 1))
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
                          {p.barcode}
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
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                          <div>{p.unit}</div>
                          {hasPack && (
                            <div className="text-slate-400 tabular-nums">
                              1 {p.packUnit} = {p.unitsPerPack} {p.unit}
                            </div>
                          )}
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
                        <td className="py-2.5 px-3 text-right font-mono text-emerald-700 tabular-nums">
                          {hasPack
                            ? promoType === 'free'
                              ? '0 ₫'
                              : formatVND(
                                  p.packSellPrice ??
                                    p.sellPrice * (p.unitsPerPack ?? 1)
                                )
                            : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          <div className="font-bold text-slate-900">
                            {formatNumber(p.stock)} {p.unit}
                          </div>
                          {hasPack && (
                            <div className="text-[11px] text-slate-400">
                              ~{packQtyApprox} {p.packUnit}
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
                                setImportByPack(hasPack);
                                setImportQty(hasPack ? '2' : '10');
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Mã vạch / SKU
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      required
                      maxLength={FIELD_LIMITS.BARCODE_MAX}
                      value={formBarcode}
                      onChange={(e) => setFormBarcode(e.target.value)}
                      className="flex-1 h-10 px-3 font-mono text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                    <button
                      type="button"
                      onClick={() => setCameraMode('form')}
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
                    {PRODUCT_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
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
                    placeholder="Ví dụ: Mì Hảo Hảo Tôm Chua Cay"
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
                    maxLength={FIELD_LIMITS.UNIT_MAX}
                    value={formUnit}
                    onChange={(e) => setFormUnit(e.target.value)}
                    placeholder="Gói, Lon, Chai"
                    className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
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
                    Giá gốc / Niêm yết (₫)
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

              {/* Box / Pack Conversion Section */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-slate-800">
                  Quy đổi bán theo thùng / lốc (nếu có)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Tên đơn vị lớn
                    </label>
                    <input
                      type="text"
                      maxLength={FIELD_LIMITS.UNIT_MAX}
                      value={formPackUnit}
                      onChange={(e) => setFormPackUnit(e.target.value)}
                      placeholder="Thùng, Lốc, Hộp"
                      className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      1 {formPackUnit || 'Thùng'} = ? {formUnit || 'lẻ'}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={formUnitsPerPack}
                      onChange={(e) => setFormUnitsPerPack(e.target.value)}
                      className="w-full h-9 px-3 font-mono text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Giá bán 1 {formPackUnit || 'Thùng'} (₫)
                    </label>
                    <input
                      type="number"
                      min={0}
                      disabled={(Number(formUnitsPerPack) || 1) <= 1}
                      value={formPackSellPrice}
                      onChange={(e) => setFormPackSellPrice(e.target.value)}
                      placeholder="Ví dụ: 120000"
                      className="w-full h-9 px-3 font-mono text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600 disabled:bg-slate-100"
                    />
                  </div>
                </div>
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
              {Boolean(importTarget.packUnit?.trim()) &&
                (importTarget.unitsPerPack ?? 1) > 1 && (
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setImportByPack(false)}
                      className={`py-1.5 text-xs font-semibold rounded-md ${
                        !importByPack
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Theo {importTarget.unit}
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportByPack(true)}
                      className={`py-1.5 text-xs font-semibold rounded-md ${
                        importByPack
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Theo {importTarget.packUnit} (×{importTarget.unitsPerPack})
                    </button>
                  </div>
                )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Số lượng nhập thêm (
                  {importByPack && importTarget.packUnit
                    ? importTarget.packUnit
                    : importTarget.unit}
                  )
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
                {importByPack && (importTarget.unitsPerPack ?? 1) > 1 && (
                  <div className="text-xs text-emerald-700 mt-1 font-mono tabular-nums">
                    Quy đổi cộng kho: +
                    {formatNumber(
                      (Number(importQty) || 0) * (importTarget.unitsPerPack ?? 1)
                    )}{' '}
                    {importTarget.unit}
                  </div>
                )}
              </div>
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
                  Nếu mã vạch đã tồn tại trong kho, số lượng nhập sẽ tự động cộng dồn vào tồn kho hiện tại.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowExcelModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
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
                  className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg inline-flex items-center gap-2"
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

            {excelSuccessNotice && (
              <div className="text-sm font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3">
                {excelSuccessNotice}
              </div>
            )}

            {excelErrors.length > 0 && (
              <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3 space-y-1 max-h-28 overflow-y-auto">
                {excelErrors.map((err, i) => (
                  <div key={i}>{err}</div>
                ))}
              </div>
            )}

            {excelRows.length > 0 && (
              <div className="border border-slate-200 rounded-lg overflow-auto flex-1 max-h-[340px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                    <tr className="font-semibold text-slate-600">
                      <th className="py-2.5 px-3">Trạng thái</th>
                      <th className="py-2.5 px-3">Mã vạch</th>
                      <th className="py-2.5 px-3">Tên sản phẩm</th>
                      <th className="py-2.5 px-3">Đơn vị / Quy đổi</th>
                      <th className="py-2.5 px-3 text-right">Giá bán lẻ</th>
                      <th className="py-2.5 px-3 text-right">SL nhập</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {excelRows.map((r) => (
                      <tr key={r.rowNumber}>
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
                          {r.barcode}
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-900">
                          {r.name}
                        </td>
                        <td className="py-2 px-3 text-slate-600">
                          {r.unit}
                          {r.unitsPerPack > 1
                            ? ` · 1 ${r.packUnit || 'Thùng'} = ${r.unitsPerPack}`
                            : ''}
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
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowExcelModal(false)}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={handleConfirmExcelImport}
                disabled={excelRows.length === 0 || importingExcel}
                className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg"
              >
                {importingExcel
                  ? 'Đang nhập kho...'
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
            ? 'Quét mã vạch sản phẩm mới'
            : 'Quét mã vạch để tìm trong kho'
        }
        onScanCode={(code) => {
          if (cameraMode === 'form') {
            setFormBarcode(code);
          } else {
            setSearchQuery(code);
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
    </div>
  );
}
