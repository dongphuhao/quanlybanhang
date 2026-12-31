import * as XLSX from 'xlsx';
import {
  FIELD_LIMITS,
  Invoice,
  Product,
  PRODUCT_CATEGORIES,
  StockMovement,
} from '../types';
import { clampNumber, clampText, toDateValue } from './format';

export interface ImportedProductRow {
  rowNumber: number;
  barcode: string;
  name: string;
  category: string;
  unit: string;
  packUnit: string;
  unitsPerPack: number;
  packSellPrice: number;
  costPrice: number;
  sellPrice: number;
  importQty: number;
  minStock: number;
  matchedProductId?: string;
  currentStock?: number;
  note: string;
}

export function exportProductsToExcel(products: Product[], storeName: string) {
  const rows = products.map((p, index) => ({
    STT: index + 1,
    'Mã vạch / SKU': p.barcode,
    'Tên sản phẩm': p.name,
    'Danh mục': p.category,
    'Đơn vị lẻ': p.unit,
    'Đơn vị thùng': p.packUnit ?? '',
    'Quy đổi (1 thùng = ? lẻ)': p.unitsPerPack ?? 1,
    'Giá nhập lẻ (₫)': p.costPrice,
    'Giá bán lẻ (₫)': p.sellPrice,
    'Giá bán thùng (₫)': p.packSellPrice ?? 0,
    'Tồn kho (lẻ)': p.stock,
    'Mức báo hết': p.minStock,
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 6 },
    { wch: 18 },
    { wch: 36 },
    { wch: 20 },
    { wch: 12 },
    { wch: 14 },
    { wch: 22 },
    { wch: 16 },
    { wch: 16 },
    { wch: 18 },
    { wch: 14 },
    { wch: 14 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'DanhSachHangHoa');
  const dateStr = new Date().toISOString().slice(0, 10);
  const safeStore = storeName.replace(/[^\w\s-]/g, '').trim() || 'TapHoa';
  XLSX.writeFile(wb, `DanhSachHangHoa_${safeStore}_${dateStr}.xlsx`);
}

export function downloadProductTemplateExcel() {
  const templateRows = [
    {
      'Mã vạch / SKU': '8934563138165',
      'Tên sản phẩm': 'Mì Hảo Hảo Tôm Chua Cay gói 75g',
      'Danh mục': 'Mì & Thực phẩm khô',
      'Đơn vị lẻ': 'Gói',
      'Đơn vị thùng': 'Thùng',
      'Quy đổi': 30,
      'Giá nhập lẻ': 3400,
      'Giá bán lẻ': 4500,
      'Giá bán thùng': 120000,
      'Số lượng nhập': 60,
      'Mức báo hết': 30,
      'Ghi chú nhập': 'Nhập lô đầu tuần',
    },
    {
      'Mã vạch / SKU': '8935049501015',
      'Tên sản phẩm': 'Nước ngọt Coca-Cola lon 320ml',
      'Danh mục': 'Đồ uống',
      'Đơn vị lẻ': 'Lon',
      'Đơn vị thùng': 'Thùng',
      'Quy đổi': 24,
      'Giá nhập lẻ': 7500,
      'Giá bán lẻ': 10000,
      'Giá bán thùng': 220000,
      'Số lượng nhập': 48,
      'Mức báo hết': 24,
      'Ghi chú nhập': 'Nhập NPP Coca-Cola',
    },
  ];

  const ws = XLSX.utils.json_to_sheet(templateRows);
  ws['!cols'] = [
    { wch: 18 },
    { wch: 36 },
    { wch: 20 },
    { wch: 12 },
    { wch: 14 },
    { wch: 10 },
    { wch: 14 },
    { wch: 14 },
    { wch: 16 },
    { wch: 15 },
    { wch: 14 },
    { wch: 24 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'MauNhapHang');
  XLSX.writeFile(wb, 'Mau_Nhap_Hang_TapHoa.xlsx');
}

function pickField(
  raw: Record<string, unknown>,
  candidates: string[]
): unknown {
  const entries = Object.entries(raw);
  for (const key of candidates) {
    const normalizedTarget = key.toLowerCase().replace(/\s+/g, '');
    const found = entries.find(
      ([k]) => k.toLowerCase().replace(/\s+/g, '') === normalizedTarget
    );
    if (found && found[1] !== undefined && found[1] !== null && found[1] !== '') {
      return found[1];
    }
  }
  return undefined;
}

export async function parseProductsExcelFile(
  file: File,
  existingProducts: Product[]
): Promise<{ rows: ImportedProductRow[]; errors: string[] }> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    return { rows: [], errors: ['Tệp Excel không có trang tính nào.'] };
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
  });

  if (rawRows.length === 0) {
    return { rows: [], errors: ['Tệp Excel không có dòng dữ liệu nào.'] };
  }

  const byBarcode = new Map<string, Product>();
  for (const p of existingProducts) {
    byBarcode.set(p.barcode.trim().toLowerCase(), p);
  }

  const rows: ImportedProductRow[] = [];
  const errors: string[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    const rawBarcode = String(
      pickField(raw, ['Mã vạch / SKU', 'Mã vạch', 'SKU', 'Barcode', 'MaVach']) ??
        ''
    ).trim();
    const rawName = String(
      pickField(raw, ['Tên sản phẩm', 'Tên hàng', 'Tên mặt hàng', 'Name', 'TenSanPham']) ??
        ''
    ).trim();

    if (!rawBarcode && !rawName) return;
    if (!rawBarcode || !rawName) {
      errors.push(`Dòng ${rowNumber}: Thiếu mã vạch hoặc tên sản phẩm.`);
      return;
    }

    const barcode = clampText(rawBarcode, FIELD_LIMITS.BARCODE_MAX);
    const name = clampText(rawName, FIELD_LIMITS.PRODUCT_NAME_MAX);
    const matched = byBarcode.get(barcode.toLowerCase());

    const rawCat = String(
      pickField(raw, ['Danh mục', 'Category', 'NhomHang']) ??
        matched?.category ??
        PRODUCT_CATEGORIES[0]
    );
    const rawUnit = String(
      pickField(raw, ['Đơn vị lẻ', 'ĐVT', 'Đơn vị', 'Unit']) ??
        matched?.unit ??
        'Cái'
    );
    const rawPackUnit = String(
      pickField(raw, ['Đơn vị thùng', 'ĐV Thùng', 'PackUnit']) ??
        matched?.packUnit ??
        ''
    );

    const unitsPerPackVal = Number(
      pickField(raw, ['Quy đổi (1 thùng = ? lẻ)', 'Quy đổi', 'UnitsPerPack']) ??
        matched?.unitsPerPack ??
        1
    );
    const costVal = Number(
      pickField(raw, ['Giá nhập lẻ (₫)', 'Giá nhập lẻ', 'Giá nhập', 'CostPrice']) ??
        matched?.costPrice ??
        0
    );
    const sellVal = Number(
      pickField(raw, ['Giá bán lẻ (₫)', 'Giá bán lẻ', 'Giá bán', 'SellPrice']) ??
        matched?.sellPrice ??
        0
    );
    const packSellVal = Number(
      pickField(raw, ['Giá bán thùng (₫)', 'Giá bán thùng', 'PackSellPrice']) ??
        matched?.packSellPrice ??
        0
    );
    const importQtyVal = Number(
      pickField(raw, ['Số lượng nhập', 'Tồn kho (lẻ)', 'Số lượng', 'SL nhập', 'ImportQty', 'Stock']) ??
        0
    );
    const minStockVal = Number(
      pickField(raw, ['Mức báo hết', 'Tồn tối thiểu', 'MinStock']) ??
        matched?.minStock ??
        5
    );
    const rawNote = String(
      pickField(raw, ['Ghi chú nhập', 'Ghi chú', 'Note']) ?? 'Nhập hàng từ Excel'
    );

    rows.push({
      rowNumber,
      barcode,
      name,
      category: clampText(rawCat || 'Khác', FIELD_LIMITS.CATEGORY_MAX),
      unit: clampText(rawUnit || 'Cái', FIELD_LIMITS.UNIT_MAX),
      packUnit: clampText(rawPackUnit, FIELD_LIMITS.UNIT_MAX),
      unitsPerPack: clampNumber(unitsPerPackVal || 1, 1, 10000),
      packSellPrice: clampNumber(packSellVal || 0, 0, 1_000_000_000),
      costPrice: clampNumber(costVal || 0, 0, 1_000_000_000),
      sellPrice: clampNumber(sellVal || 0, 0, 1_000_000_000),
      importQty: clampNumber(importQtyVal || 0, 0, 10_000_000),
      minStock: clampNumber(minStockVal || 5, 0, 10_000_000),
      matchedProductId: matched?.id,
      currentStock: matched?.stock,
      note: clampText(rawNote || 'Nhập hàng từ Excel', FIELD_LIMITS.NOTE_MAX),
    });
  });

  return { rows, errors };
}

export function exportSalesAndOutboundReportExcel(
  invoices: Invoice[],
  movements: StockMovement[],
  products: Product[],
  rangeLabel: string,
  storeName: string
) {
  const wb = XLSX.utils.book_new();

  // Sheet 1: Lịch sử xuất hàng chi tiết (theo dòng hóa đơn)
  const outboundRows: Record<string, unknown>[] = [];
  invoices.forEach((inv) => {
    const dt = toDateValue(inv.createdAt, inv.createdAtLocal).toLocaleString(
      'vi-VN'
    );
    inv.items.forEach((item) => {
      const baseDeducted =
        item.baseQtyDeducted ?? item.qty * (item.unitConversion ?? 1);
      outboundRows.push({
        'Mã hóa đơn': inv.invoiceCode,
        'Thời gian': dt,
        'Mã vạch / SKU': item.barcode,
        'Tên mặt hàng': item.name,
        'Đơn vị bán': item.unit,
        'Số lượng bán': item.qty,
        'Quy đổi xuất kho (lẻ)': baseDeducted,
        'Loại xuất': item.isPromo ? 'Khuyến mại / Miễn phí' : 'Bán thường',
        'Đơn giá (₫)': item.sellPrice,
        'Thành tiền (₫)': item.subtotal,
        'Phương thức': inv.paymentMethod === 'cash' ? 'Tiền mặt' : 'Chuyển khoản',
      });
    });
  });
  const wsOutbound = XLSX.utils.json_to_sheet(
    outboundRows.length > 0
      ? outboundRows
      : [{ 'Thông báo': 'Không có dữ liệu xuất hàng trong kỳ' }]
  );
  wsOutbound['!cols'] = [
    { wch: 16 },
    { wch: 20 },
    { wch: 16 },
    { wch: 32 },
    { wch: 12 },
    { wch: 14 },
    { wch: 20 },
    { wch: 22 },
    { wch: 14 },
    { wch: 16 },
    { wch: 14 },
  ];
  XLSX.utils.book_append_sheet(wb, wsOutbound, 'LichSuXuatHang');

  // Sheet 2: Hóa đơn & Doanh thu
  const invoiceRows = invoices.map((inv) => ({
    'Mã hóa đơn': inv.invoiceCode,
    'Thời gian': toDateValue(inv.createdAt, inv.createdAtLocal).toLocaleString(
      'vi-VN'
    ),
    'Thu ngân': inv.cashierName,
    'Hình thức': inv.paymentMethod === 'cash' ? 'Tiền mặt' : 'Chuyển khoản',
    'Tổng SL': inv.itemCount,
    'SL Khuyến mại': inv.promoCount ?? 0,
    'Tạm tính (₫)': inv.subtotal,
    'Giảm giá (₫)': inv.discount,
    'Thực thu (₫)': inv.total,
    'Lợi nhuận gộp (₫)': inv.profit,
  }));
  const wsInv = XLSX.utils.json_to_sheet(
    invoiceRows.length > 0
      ? invoiceRows
      : [{ 'Thông báo': 'Không có hóa đơn trong kỳ' }]
  );
  wsInv['!cols'] = [
    { wch: 16 },
    { wch: 20 },
    { wch: 20 },
    { wch: 14 },
    { wch: 10 },
    { wch: 14 },
    { wch: 15 },
    { wch: 14 },
    { wch: 15 },
    { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(wb, wsInv, 'HoaDonDoanhThu');

  // Sheet 3: Nhật ký Nhập / Xuất kho
  const moveRows = movements.map((m) => ({
    'Thời gian': toDateValue(m.createdAt).toLocaleString('vi-VN'),
    'Loại':
      m.type === 'import'
        ? 'Nhập kho'
        : m.type === 'sale'
        ? 'Xuất bán'
        : 'Điều chỉnh',
    'Mặt hàng': m.productName,
    'Thay đổi': m.quantityDelta,
    'Tồn sau GD': m.stockAfter,
    'Ghi chú': m.note,
  }));
  const wsMoves = XLSX.utils.json_to_sheet(
    moveRows.length > 0
      ? moveRows
      : [{ 'Thông báo': 'Chưa có biến động kho' }]
  );
  wsMoves['!cols'] = [
    { wch: 20 },
    { wch: 14 },
    { wch: 32 },
    { wch: 12 },
    { wch: 14 },
    { wch: 28 },
  ];
  XLSX.utils.book_append_sheet(wb, wsMoves, 'NhatKyKho');

  // Sheet 4: Tồn kho hiện tại
  const stockRows = products.map((p) => ({
    'Mã vạch': p.barcode,
    'Tên sản phẩm': p.name,
    'Đơn vị lẻ': p.unit,
    'Tồn kho (lẻ)': p.stock,
    'Mức báo hết': p.minStock,
    'Trạng thái':
      p.stock <= 0 ? 'Hết hàng' : p.stock <= p.minStock ? 'Sắp hết' : 'Còn hàng',
    'Giá vốn (₫)': p.costPrice,
    'Tổng giá trị vốn (₫)': p.stock * p.costPrice,
  }));
  const wsStock = XLSX.utils.json_to_sheet(stockRows);
  wsStock['!cols'] = [
    { wch: 18 },
    { wch: 34 },
    { wch: 12 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 15 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(wb, wsStock, 'TonKhoHienTai');

  const dateStr = new Date().toISOString().slice(0, 10);
  const safeStore = storeName.replace(/[^\w\s-]/g, '').trim() || 'TapHoa';
  const safeRange = rangeLabel.replace(/[^\w\s-]/g, '').trim() || 'BaoCao';
  XLSX.writeFile(wb, `BaoCao_${safeStore}_${safeRange}_${dateStr}.xlsx`);
}
