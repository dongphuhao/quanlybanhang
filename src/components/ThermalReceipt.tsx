import type { Invoice, StoreSettings } from '../types';
import { formatDateTime, formatVND } from '../utils/format';
import { buildTransferQrPayload } from '../utils/vietqr';
import { QrCodeSvg } from './QrCodeSvg';

interface ThermalReceiptProps {
  invoice: Invoice;
  store: StoreSettings;
}

export function ThermalReceipt({ invoice, store }: ThermalReceiptProps) {
  const transferQr =
    invoice.paymentMethod === 'transfer'
      ? buildTransferQrPayload({
          bankBin: store.bankBin,
          bankAccount: store.bankAccount,
          amount: invoice.total,
          purpose: invoice.invoiceCode,
          customQrText: store.customQrText,
        })
      : null;

  const promoSavings = invoice.items.reduce((sum, item) => {
    const orig = item.originalPrice ?? item.sellPrice;
    const paidPrice = item.isPromo ? 0 : item.sellPrice;
    const priceDiff = Math.max(0, orig - paidPrice) * item.qty;
    const giftValue = (item.giftQty ?? 0) * orig;
    return sum + priceDiff + giftValue;
  }, 0);

  return (
    <div className="font-mono text-[12px] leading-snug text-black bg-white p-4 w-full max-w-[300px] mx-auto">
      <div className="text-center space-y-0.5 pb-2.5 border-b border-dashed border-neutral-400">
        <div className="text-[15px] font-bold uppercase tracking-tight">
          {store.storeName}
        </div>
        {store.address && <div className="text-[11px]">{store.address}</div>}
        {store.phone && <div className="text-[11px]">ĐT: {store.phone}</div>}
      </div>

      <div className="py-2.5 border-b border-dashed border-neutral-400 space-y-1 text-[11px]">
        <div className="text-center text-[13px] font-bold tracking-wide pb-1">
          HÓA ĐƠN BÁN LẺ
        </div>
        <div className="flex justify-between gap-2">
          <span>Số HĐ:</span>
          <span className="font-semibold tabular-nums">{invoice.invoiceCode}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Ngày giờ:</span>
          <span className="tabular-nums">
            {formatDateTime(invoice.createdAt, invoice.createdAtLocal)}
          </span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Thu ngân:</span>
          <span className="truncate max-w-[170px]">{invoice.cashierName}</span>
        </div>
      </div>

      <div className="py-2 border-b border-dashed border-neutral-400">
        <div className="grid grid-cols-12 text-[10px] font-bold pb-1 border-b border-neutral-300">
          <div className="col-span-6">Mặt hàng</div>
          <div className="col-span-2 text-right">SL</div>
          <div className="col-span-4 text-right">T.Tiền</div>
        </div>
        <div className="divide-y divide-dotted divide-neutral-300">
          {invoice.items.map((item, idx) => {
            const paidUnitPrice = item.isPromo ? 0 : item.sellPrice;
            const origPrice = item.originalPrice ?? item.sellPrice;
            const showOriginal = origPrice > paidUnitPrice && origPrice > 0;
            const giftQty = item.giftQty ?? 0;

            return (
              <div key={`${item.productId}-${idx}`} className="py-1.5">
                <div className="font-medium text-[11.5px] leading-tight">
                  {item.name}
                  {item.isPromo && (
                    <span className="ml-1 font-bold">[KM 0₫]</span>
                  )}
                </div>
                {item.promoLabel && item.promoLabel !== 'Hàng KM 0₫' && (
                  <div className="text-[10px] text-neutral-700 leading-tight">
                    CTKM: {item.promoLabel}
                  </div>
                )}
                <div className="grid grid-cols-12 text-[11px] text-neutral-700 mt-0.5 tabular-nums">
                  <div className="col-span-6">
                    <span>
                      {item.isPromo
                        ? `0 ₫ / ${item.unit}`
                        : `${formatVND(item.sellPrice)} / ${item.unit}`}
                    </span>
                    {showOriginal && (
                      <div className="text-[10px] text-neutral-500 line-through">
                        Gốc: {formatVND(origPrice)}
                      </div>
                    )}
                  </div>
                  <div className="col-span-2 text-right font-medium">
                    ×{item.qty}
                  </div>
                  <div className="col-span-4 text-right font-semibold text-black">
                    {item.isPromo ? '0 ₫' : formatVND(item.subtotal)}
                  </div>
                </div>
                {giftQty > 0 && (
                  <div className="grid grid-cols-12 text-[10.5px] text-neutral-800 mt-0.5 tabular-nums font-medium">
                    <div className="col-span-6">+ Tặng KM (0 ₫)</div>
                    <div className="col-span-2 text-right">×{giftQty}</div>
                    <div className="col-span-4 text-right">0 ₫</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="py-2.5 border-b border-dashed border-neutral-400 space-y-1 text-[11.5px] tabular-nums">
        <div className="flex justify-between">
          <span>Tạm tính ({invoice.itemCount} SP):</span>
          <span>{formatVND(invoice.subtotal)}</span>
        </div>
        {(invoice.promoCount ?? 0) > 0 && (
          <div className="flex justify-between">
            <span>Hàng tặng / KM:</span>
            <span>{invoice.promoCount} SP (0 ₫)</span>
          </div>
        )}
        {promoSavings > 0 && (
          <div className="flex justify-between">
            <span>Tiết kiệm CTKM:</span>
            <span>-{formatVND(promoSavings)}</span>
          </div>
        )}
        {invoice.discount > 0 && (
          <div className="flex justify-between">
            <span>Giảm giá thêm:</span>
            <span>-{formatVND(invoice.discount)}</span>
          </div>
        )}
        <div className="flex justify-between text-[14px] font-bold pt-1 border-t border-neutral-300">
          <span>TỔNG CỘNG:</span>
          <span>{formatVND(invoice.total)}</span>
        </div>
        <div className="flex justify-between pt-1">
          <span>
            {invoice.paymentMethod === 'cash' ? 'Khách đưa (TM):' : 'Chuyển khoản:'}
          </span>
          <span>{formatVND(invoice.amountPaid)}</span>
        </div>
        {invoice.paymentMethod === 'cash' && (
          <div className="flex justify-between font-semibold">
            <span>Tiền thừa:</span>
            <span>{formatVND(invoice.changeDue)}</span>
          </div>
        )}
      </div>

      {transferQr && (
        <div className="py-2.5 border-b border-dashed border-neutral-400 text-center space-y-1">
          <div className="text-[11px] font-bold uppercase">
            Quét QR chuyển khoản
          </div>
          <div className="flex justify-center py-1">
            <QrCodeSvg value={transferQr} size={116} />
          </div>
          {store.bankName && (
            <div className="text-[10.5px] font-semibold">
              {store.bankName} · {store.bankAccount}
            </div>
          )}
          {store.bankAccountName && (
            <div className="text-[10px] uppercase">{store.bankAccountName}</div>
          )}
        </div>
      )}

      <div className="pt-3 text-center space-y-2">
        <svg
          viewBox="0 0 180 28"
          className="w-40 h-7 mx-auto"
          aria-hidden="true"
        >
          {[
            2, 6, 9, 14, 17, 22, 26, 30, 33, 38, 42, 47, 50, 55, 59, 64, 67, 72,
            76, 81, 84, 89, 93, 98, 102, 106, 111, 115, 120, 124, 129, 133, 138,
            142, 147, 151, 156, 160, 165, 169, 174,
          ].map((x, idx) => (
            <rect
              key={x}
              x={x}
              y={2}
              width={idx % 3 === 0 ? 2.5 : 1.2}
              height={22}
              fill="#000000"
            />
          ))}
        </svg>
        <div className="text-[10px] tracking-widest tabular-nums">
          {invoice.invoiceCode}
        </div>
        <div className="text-[11px] font-medium pt-0.5">
          {store.receiptFooter || 'Cảm ơn quý khách & Hẹn gặp lại!'}
        </div>
      </div>
    </div>
  );
}
