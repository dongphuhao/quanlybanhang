import type { Timestamp } from 'firebase/firestore';

export function formatVND(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `${new Intl.NumberFormat('vi-VN').format(safe)} ₫`;
}

export function formatNumber(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat('vi-VN').format(safe);
}

export function toDateValue(ts?: Timestamp | null, fallback?: Date): Date {
  if (ts && typeof ts.toDate === 'function') {
    return ts.toDate();
  }
  return fallback ?? new Date();
}

export function formatDateTime(ts?: Timestamp | null, fallback?: Date): string {
  const date = toDateValue(ts, fallback);
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatTimeOnly(ts?: Timestamp | null, fallback?: Date): string {
  const date = toDateValue(ts, fallback);
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function generateInvoiceCode(): string {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `HD${yy}${mm}${dd}-${rand}`;
}

export function clampText(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

export function clampNumber(value: number, min = 0, max = 1_000_000_000): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .trim();
}

export type ExpiryStatus = 'none' | 'ok' | 'expiring_soon' | 'expired';

export function formatExpiryDate(expiryDate?: string): string {
  const raw = (expiryDate ?? '').trim();
  if (!raw) return '';
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return raw;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function getExpiryStatus(
  expiryDate?: string
): { status: ExpiryStatus; daysLeft: number | null; label: string } {
  const raw = (expiryDate ?? '').trim();
  if (!raw) return { status: 'none', daysLeft: null, label: '' };
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { status: 'ok', daysLeft: null, label: raw };
  const exp = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(exp.getTime())) {
    return { status: 'ok', daysLeft: null, label: raw };
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round(
    (exp.getTime() - today.getTime()) / (24 * 60 * 60 * 1000)
  );
  const formatted = `${m[3]}/${m[2]}/${m[1]}`;
  if (diffDays < 0) {
    return {
      status: 'expired',
      daysLeft: diffDays,
      label: `Hết hạn (${formatted})`,
    };
  }
  if (diffDays <= 90) {
    return {
      status: 'expiring_soon',
      daysLeft: diffDays,
      label:
        diffDays === 0
          ? `Hết hạn hôm nay (${formatted})`
          : `Cận hạn ${diffDays} ngày (${formatted})`,
    };
  }
  return { status: 'ok', daysLeft: diffDays, label: `HSD ${formatted}` };
}
