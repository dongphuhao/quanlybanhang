import type { Timestamp } from 'firebase/firestore';

export type WorkspaceTab =
  | 'pos'
  | 'inventory'
  | 'invoices'
  | 'reports'
  | 'settings';
export type PaymentMethod = 'cash' | 'transfer';
export type StockMovementType = 'import' | 'sale' | 'adjust';
export type SellUnitMode = 'base' | 'pack';
export type PromoType = 'none' | 'free' | 'discount_price' | 'buy_x_get_y';

export const PRODUCT_CATEGORIES = [
  'Đồ uống',
  'Mì & Thực phẩm khô',
  'Gia vị & Dầu ăn',
  'Sữa & Bánh kẹo',
  'Hóa mỹ phẩm',
  'Thuốc',
  'Thực phẩm chức năng',
  'Vật tư y tế',
  'Dụng cụ y tế',
  'Chăm sóc sức khỏe',
  'Khác',
] as const;

export const PRODUCT_UNITS = [
  'Cái',
  'Chiếc',
  'Hộp',
  'Thùng',
  'Vỉ',
  'Viên',
  'Ống',
  'Tuýp',
  'Lọ',
  'Hũ',
  'Chai',
  'Lon',
  'Lốc',
  'Gói',
  'Túi',
  'Tép',
  'Bịch',
  'Bao',
  'Cuộn',
  'Miếng',
  'Que',
  'Cây',
  'Bình',
  'Can',
  'Bó',
  'Bộ',
  'Cặp',
  'Đôi',
  'Set',
  'Kit',
  'Tờ',
  'Thẻ',
  'Kg',
  'Gram',
  'Lít',
  'Ml',
] as const;

export interface BankOption {
  bin: string;
  shortName: string;
  name: string;
}

export const VIETNAM_BANKS: BankOption[] = [
  { bin: '970436', shortName: 'Vietcombank', name: 'Vietcombank (VCB)' },
  { bin: '970422', shortName: 'MB Bank', name: 'MB Bank (Quân Đội)' },
  { bin: '970407', shortName: 'Techcombank', name: 'Techcombank (TCB)' },
  { bin: '970418', shortName: 'BIDV', name: 'BIDV' },
  { bin: '970415', shortName: 'VietinBank', name: 'VietinBank' },
  { bin: '970416', shortName: 'ACB', name: 'ACB (Á Châu)' },
  { bin: '970432', shortName: 'VPBank', name: 'VPBank' },
  { bin: '970423', shortName: 'TPBank', name: 'TPBank' },
  { bin: '970405', shortName: 'Agribank', name: 'Agribank' },
  { bin: '970403', shortName: 'Sacombank', name: 'Sacombank' },
  { bin: '970437', shortName: 'HDBank', name: 'HDBank' },
  { bin: '970441', shortName: 'VIB', name: 'VIB' },
  { bin: '970443', shortName: 'SHB', name: 'SHB' },
  { bin: '970426', shortName: 'MSB', name: 'MSB (Hàng Hải)' },
  { bin: '970448', shortName: 'OCB', name: 'OCB (Phương Đông)' },
];

export const FIELD_LIMITS = {
  STORE_NAME_MAX: 100,
  ADDRESS_MAX: 200,
  PHONE_MAX: 30,
  RECEIPT_FOOTER_MAX: 200,
  BANK_BIN_MAX: 20,
  BANK_NAME_MAX: 80,
  BANK_ACCOUNT_MAX: 40,
  BANK_ACCOUNT_NAME_MAX: 100,
  CUSTOM_QR_MAX: 512,
  BARCODE_MAX: 64,
  PRODUCT_NAME_MAX: 120,
  CATEGORY_MAX: 60,
  UNIT_MAX: 30,
  PROMO_LABEL_MAX: 80,
  BATCH_MAX: 40,
  EXPIRY_MAX: 20,
  USAGE_NOTE_MAX: 200,
  EXTRA_BARCODES_MAX: 15,
  EXTRA_UNITS_MAX: 10,
  INVOICE_CODE_MAX: 40,
  CASHIER_NAME_MAX: 80,
  NOTE_MAX: 200,
  INVOICE_ITEMS_MAX: 50,
} as const;

export interface StoreSettings {
  ownerId: string;
  storeName: string;
  address: string;
  phone: string;
  receiptFooter: string;
  autoPrint: boolean;
  seeded: boolean;
  bankBin?: string;
  bankName?: string;
  bankAccount?: string;
  bankAccountName?: string;
  customQrText?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ProductUnitOption {
  barcode: string;
  unit: string;
  conversion: number;
  sellPrice: number;
}

export interface Product {
  id: string;
  ownerId: string;
  barcode: string;
  name: string;
  category: string;
  unit: string;
  packUnit?: string;
  unitsPerPack?: number;
  packSellPrice?: number;
  extraBarcodes?: string[];
  extraUnits?: ProductUnitOption[];
  costPrice: number;
  sellPrice: number;
  promoType?: PromoType;
  promoPrice?: number;
  promoBuyQty?: number;
  promoGiftQty?: number;
  promoLabel?: string;
  batchNumber?: string;
  expiryDate?: string;
  usageNote?: string;
  stock: number;
  minStock: number;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CartItem {
  lineKey: string;
  productId: string;
  isCustom?: boolean;
  isPromo?: boolean;
  sellMode: SellUnitMode;
  unitConversion: number;
  barcode: string;
  name: string;
  unit: string;
  baseUnitName?: string;
  costPrice: number;
  originalPrice: number;
  sellPrice: number;
  qty: number;
  giftQty?: number;
  promoType?: PromoType;
  promoBuyQty?: number;
  promoGiftQty?: number;
  promoLabel?: string;
  availableStock: number;
}

export interface InvoiceItem {
  productId: string;
  barcode: string;
  name: string;
  unit: string;
  qty: number;
  giftQty?: number;
  unitConversion?: number;
  baseQtyDeducted?: number;
  isPromo?: boolean;
  promoLabel?: string;
  originalPrice?: number;
  costPrice: number;
  sellPrice: number;
  subtotal: number;
}

export interface Invoice {
  id: string;
  ownerId: string;
  invoiceCode: string;
  cashierName: string;
  paymentMethod: PaymentMethod;
  subtotal: number;
  discount: number;
  total: number;
  profit: number;
  amountPaid: number;
  changeDue: number;
  itemCount: number;
  promoCount?: number;
  items: InvoiceItem[];
  createdAt?: Timestamp | null;
  createdAtLocal?: Date;
}

export interface StockMovement {
  id: string;
  ownerId: string;
  productId: string;
  productName: string;
  type: StockMovementType;
  quantityDelta: number;
  stockAfter: number;
  note: string;
  createdAt?: Timestamp | null;
}
