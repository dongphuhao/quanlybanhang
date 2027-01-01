import {
  FIELD_LIMITS,
  Product,
  ProductUnitOption,
  PromoType,
} from '../types';
import { clampNumber, clampText, normalizeSearchText } from './format';

export interface NormalizedUnitOption {
  key: string;
  barcode: string;
  unit: string;
  conversion: number;
  originalPrice: number;
  sellPrice: number;
  isBase: boolean;
}

export function sanitizeExtraBarcodes(raw: string[] | string): string[] {
  const arr = Array.isArray(raw) ? raw : raw.split(/[,;\n]+/);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of arr) {
    const cleaned = clampText(item.trim(), FIELD_LIMITS.BARCODE_MAX);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= FIELD_LIMITS.EXTRA_BARCODES_MAX) break;
  }
  return result;
}

export function sanitizeExtraUnits(
  units: ProductUnitOption[],
  baseSellPrice: number
): ProductUnitOption[] {
  const result: ProductUnitOption[] = [];
  for (const u of units) {
    const unitName = clampText(u.unit.trim(), FIELD_LIMITS.UNIT_MAX);
    if (!unitName) continue;
    const conversion = clampNumber(Number(u.conversion) || 1, 1, 10000);
    const rawPrice = Number(u.sellPrice);
    const sellPrice = clampNumber(
      Number.isFinite(rawPrice) && rawPrice >= 0
        ? rawPrice
        : baseSellPrice * conversion,
      0,
      1_000_000_000
    );
    const barcode = clampText(u.barcode.trim(), FIELD_LIMITS.BARCODE_MAX);
    result.push({
      barcode,
      unit: unitName,
      conversion,
      sellPrice,
    });
    if (result.length >= FIELD_LIMITS.EXTRA_UNITS_MAX) break;
  }
  return result;
}

export function getProductUnits(product: Product): NormalizedUnitOption[] {
  const promoType: PromoType = product.promoType ?? 'none';
  const baseEffectivePrice =
    promoType === 'free'
      ? 0
      : promoType === 'discount_price'
      ? product.promoPrice ?? product.sellPrice
      : product.sellPrice;

  const list: NormalizedUnitOption[] = [
    {
      key: 'base',
      barcode: product.barcode,
      unit: product.unit,
      conversion: 1,
      originalPrice: product.sellPrice,
      sellPrice: baseEffectivePrice,
      isBase: true,
    },
  ];

  if (product.extraUnits && product.extraUnits.length > 0) {
    product.extraUnits.forEach((u, idx) => {
      if (!u.unit?.trim()) return;
      const conversion = Math.max(1, u.conversion || 1);
      const effectivePrice = promoType === 'free' ? 0 : u.sellPrice;
      const origPrice =
        u.sellPrice > 0 ? u.sellPrice : product.sellPrice * conversion;
      list.push({
        key: `unit_${idx}`,
        barcode: (u.barcode ?? '').trim(),
        unit: u.unit.trim(),
        conversion,
        originalPrice: origPrice,
        sellPrice: effectivePrice,
        isBase: false,
      });
    });
    return list;
  }

  // Legacy fallback for existing products using packUnit / unitsPerPack / packSellPrice
  if (product.packUnit?.trim() && (product.unitsPerPack ?? 1) > 1) {
    const conversion = product.unitsPerPack ?? 1;
    const packOrig = product.packSellPrice ?? product.sellPrice * conversion;
    const packSell =
      promoType === 'free'
        ? 0
        : product.packSellPrice ?? baseEffectivePrice * conversion;
    list.push({
      key: 'pack',
      barcode: '',
      unit: product.packUnit.trim(),
      conversion,
      originalPrice: packOrig,
      sellPrice: packSell,
      isBase: false,
    });
  }

  return list;
}

/**
 * Derive legacy packUnit / unitsPerPack / packSellPrice fields from extraUnits
 * so backwards-compatible exports and views still have a primary pack unit.
 */
export function deriveLegacyPackFields(extraUnits: ProductUnitOption[]): {
  packUnit: string;
  unitsPerPack: number;
  packSellPrice: number;
} {
  if (extraUnits.length === 0) {
    return { packUnit: '', unitsPerPack: 1, packSellPrice: 0 };
  }
  const largest = [...extraUnits].sort(
    (a, b) => b.conversion - a.conversion
  )[0];
  return {
    packUnit: largest.unit,
    unitsPerPack: largest.conversion,
    packSellPrice: largest.sellPrice,
  };
}

export function getAllProductBarcodes(product: Product): string[] {
  const seen = new Set<string>();
  const codes: string[] = [];
  const push = (val?: string) => {
    const c = (val ?? '').trim();
    if (!c) return;
    const k = c.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    codes.push(c);
  };

  push(product.barcode);
  (product.extraBarcodes ?? []).forEach(push);
  (product.extraUnits ?? []).forEach((u) => push(u.barcode));
  return codes;
}

export function findProductAndUnitByBarcode(
  products: Product[],
  rawCode: string
): { product: Product; unitOption: NormalizedUnitOption } | null {
  const target = rawCode.trim().toLowerCase();
  if (!target) return null;

  const candidates = [target];
  if (/^\d{12}$/.test(target)) {
    candidates.push(`0${target}`);
  } else if (/^0\d{12}$/.test(target)) {
    candidates.push(target.slice(1));
  }

  for (const code of candidates) {
    // Priority 1: exact match on an extra unit barcode (e.g. mã thùng, mã vỉ)
    for (const product of products) {
      const units = getProductUnits(product);
      const matchedExtra = units.find(
        (u) => !u.isBase && u.barcode && u.barcode.trim().toLowerCase() === code
      );
      if (matchedExtra) {
        return { product, unitOption: matchedExtra };
      }
    }

    // Priority 2: exact match on primary base barcode or extraBarcodes
    for (const product of products) {
      const baseMatch =
        product.barcode.trim().toLowerCase() === code ||
        (product.extraBarcodes ?? []).some(
          (c) => c.trim().toLowerCase() === code
        );
      if (baseMatch) {
        const units = getProductUnits(product);
        return { product, unitOption: units[0] };
      }
    }
  }

  return null;
}

export function matchesProductSearch(
  product: Product,
  normalizedQuery: string
): boolean {
  if (!normalizedQuery) return true;
  if (normalizeSearchText(product.name).includes(normalizedQuery)) {
    return true;
  }
  const codes = getAllProductBarcodes(product);
  return codes.some((c) => c.toLowerCase().includes(normalizedQuery));
}

export function getInitialExtraUnitsForForm(
  product: Product
): ProductUnitOption[] {
  if (product.extraUnits && product.extraUnits.length > 0) {
    return product.extraUnits.map((u) => ({
      barcode: u.barcode ?? '',
      unit: u.unit ?? '',
      conversion: u.conversion ?? 1,
      sellPrice: u.sellPrice ?? 0,
    }));
  }
  if (product.packUnit?.trim() && (product.unitsPerPack ?? 1) > 1) {
    return [
      {
        barcode: '',
        unit: product.packUnit.trim(),
        conversion: product.unitsPerPack ?? 1,
        sellPrice:
          product.packSellPrice ??
          product.sellPrice * (product.unitsPerPack ?? 1),
      },
    ];
  }
  return [];
}
