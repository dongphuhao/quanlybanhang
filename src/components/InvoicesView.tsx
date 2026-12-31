import { useMemo, useState } from 'react';
import { Printer, Receipt, Search } from 'lucide-react';
import { Invoice } from '../types';
import {
  formatDateTime,
  formatNumber,
  formatVND,
  toDateValue,
} from '../utils/format';

interface InvoicesViewProps {
  invoices: Invoice[];
  loadingInvoices: boolean;
  onPreviewAndPrint: (invoice: Invoice, printImmediately?: boolean) => void;
}

type DateRangeFilter = 'today' | 'week' | 'all';

export function InvoicesView({
  invoices,
  loadingInvoices,
  onPreviewAndPrint,
}: InvoicesViewProps) {
  const [range, setRange] = useState<DateRangeFilter>('today');
  const [searchCode, setSearchCode] = useState('');

  const filteredInvoices = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate()
    );
    const startOfWeek = new Date(startOfToday);
    startOfWeek.setDate(startOfWeek.getDate() - 6);

    const q = searchCode.trim().toLowerCase();

    return invoices.filter((inv) => {
      const created = toDateValue(inv.createdAt, inv.createdAtLocal);
      if (range === 'today' && created < startOfToday) return false;
      if (range === 'week' && created < startOfWeek) return false;
      if (q && !inv.invoiceCode.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [invoices, range, searchCode]);

  const summary = useMemo(() => {
    let revenue = 0;
    let profit = 0;
    let cashTotal = 0;
    let transferTotal = 0;
    for (const inv of filteredInvoices) {
      revenue += inv.total;
      profit += inv.profit;
      if (inv.paymentMethod === 'cash') {
        cashTotal += inv.total;
      } else {
        transferTotal += inv.total;
      }
    }
    return {
      orderCount: filteredInvoices.length,
      revenue,
      profit,
      cashTotal,
      transferTotal,
    };
  }, [filteredInvoices]);

  return (
    <div className="space-y-6">
      {/* 4-Column Revenue Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">Doanh thu</div>
          <div className="font-mono text-2xl font-bold text-emerald-700 tabular-nums">
            {formatVND(summary.revenue)}
          </div>
          <div className="text-xs text-slate-500">
            {range === 'today'
              ? 'Trong hôm nay'
              : range === 'week'
              ? '7 ngày gần nhất'
              : 'Tất cả hóa đơn'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">Số hóa đơn</div>
          <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatNumber(summary.orderCount)}
          </div>
          <div className="text-xs text-slate-500">Đơn đã thanh toán</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">Lợi nhuận gộp</div>
          <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatVND(summary.profit)}
          </div>
          <div className="text-xs text-slate-500">Doanh thu trừ giá vốn</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500">Tiền mặt / CK</div>
          <div className="font-mono text-sm font-bold text-slate-900 tabular-nums pt-1">
            TM: {formatVND(summary.cashTotal)}
          </div>
          <div className="font-mono text-xs font-medium text-slate-600 tabular-nums">
            CK: {formatVND(summary.transferTotal)}
          </div>
        </div>
      </div>

      {/* Invoices Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
            {(
              [
                { key: 'today', label: 'Hôm nay' },
                { key: 'week', label: '7 ngày qua' },
                { key: 'all', label: 'Tất cả' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setRange(opt.key)}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  range === opt.key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchCode}
              onChange={(e) => setSearchCode(e.target.value)}
              placeholder="Tìm mã hóa đơn (HD...)..."
              className="w-full h-10 pl-9 pr-3 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-emerald-600"
            />
          </div>
        </div>

        {loadingInvoices ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : filteredInvoices.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Receipt className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-medium text-slate-900">
              Chưa có hóa đơn nào trong khoảng thời gian này
            </p>
            <p className="text-xs text-slate-500">
              Các đơn hàng sau khi thanh toán tại quầy sẽ tự động lưu tại đây để tra cứu và in lại.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Mã hóa đơn</th>
                  <th className="py-3 px-4">Thời gian</th>
                  <th className="py-3 px-4">Hình thức</th>
                  <th className="py-3 px-4 text-right">Số SP</th>
                  <th className="py-3 px-4 text-right">Tổng tiền</th>
                  <th className="py-3 px-4 text-right">Lợi nhuận</th>
                  <th className="py-3 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredInvoices.map((inv) => (
                  <tr
                    key={inv.id}
                    className="hover:bg-slate-50/80 transition-colors"
                  >
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">
                      {inv.invoiceCode}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {formatDateTime(inv.createdAt, inv.createdAtLocal)}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-700 whitespace-nowrap">
                      {inv.paymentMethod === 'cash' ? 'Tiền mặt' : 'Chuyển khoản'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-slate-700 tabular-nums">
                      {formatNumber(inv.itemCount)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                      {formatVND(inv.total)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-emerald-700 tabular-nums">
                      {formatVND(inv.profit)}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onPreviewAndPrint(inv, false)}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md transition-colors"
                        >
                          Xem chi tiết
                        </button>
                        <button
                          type="button"
                          onClick={() => onPreviewAndPrint(inv, true)}
                          className="px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50 rounded-md inline-flex items-center gap-1 transition-colors"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          In lại
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
