import { useMemo, useState } from 'react';
import {
  BarChart3,
  Download,
  Eye,
  FileSpreadsheet,
  Printer,
  X,
} from 'lucide-react';
import { Invoice, Product, StockMovement, StoreSettings } from '../types';
import { exportSalesAndOutboundReportExcel } from '../utils/excel';
import {
  formatDateTime,
  formatNumber,
  formatVND,
  toDateValue,
} from '../utils/format';

export type ReportType =
  | 'outbound'
  | 'revenue'
  | 'top_products'
  | 'inventory_alert';

export interface PrintReportPayload {
  title: string;
  subtitle: string;
  landscape: boolean;
  showSignature: boolean;
  kpis: { label: string; value: string }[];
  headers: { label: string; align?: 'left' | 'right' }[];
  rows: { cells: string[]; highlight?: boolean }[];
  totalsRow?: string[];
}

interface ReportsViewProps {
  store: StoreSettings;
  cashierName: string;
  products: Product[];
  invoices: Invoice[];
  movements: StockMovement[];
  onPrintReport: (payload: PrintReportPayload) => void;
}

type RangePreset = 'today' | '7days' | '30days' | 'all' | 'custom';

function toInputDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function ReportsView({
  store,
  cashierName,
  products,
  invoices,
  movements,
  onPrintReport,
}: ReportsViewProps) {
  const [reportType, setReportType] = useState<ReportType>('outbound');
  const [preset, setPreset] = useState<RangePreset>('7days');
  const [fromDate, setFromDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 6);
    return toInputDate(d);
  });
  const [toDate, setToDate] = useState<string>(() => toInputDate(new Date()));
  const [landscape, setLandscape] = useState(false);
  const [showSignature, setShowSignature] = useState(true);
  const [showPreviewModal, setShowPreviewModal] = useState(false);

  const dateBounds = useMemo(() => {
    const now = new Date();
    const endOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999
    );

    if (preset === 'today') {
      const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        0,
        0,
        0,
        0
      );
      return { start, end: endOfToday, label: 'Hôm nay' };
    }
    if (preset === '7days') {
      const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 6,
        0,
        0,
        0,
        0
      );
      return { start, end: endOfToday, label: '7 ngày qua' };
    }
    if (preset === '30days') {
      const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 29,
        0,
        0,
        0,
        0
      );
      return { start, end: endOfToday, label: '30 ngày qua' };
    }
    if (preset === 'custom') {
      const start = fromDate
        ? new Date(`${fromDate}T00:00:00`)
        : new Date(2020, 0, 1);
      const end = toDate ? new Date(`${toDate}T23:59:59.999`) : endOfToday;
      return {
        start,
        end,
        label: `${fromDate || '...'} đến ${toDate || '...'}`,
      };
    }
    return {
      start: new Date(2020, 0, 1),
      end: endOfToday,
      label: 'Toàn bộ lịch sử',
    };
  }, [preset, fromDate, toDate]);

  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      const d = toDateValue(inv.createdAt, inv.createdAtLocal);
      return d >= dateBounds.start && d <= dateBounds.end;
    });
  }, [invoices, dateBounds]);

  const filteredMovements = useMemo(() => {
    return movements.filter((m) => {
      const d = toDateValue(m.createdAt);
      return d >= dateBounds.start && d <= dateBounds.end;
    });
  }, [movements, dateBounds]);

  const reportPayload: PrintReportPayload = useMemo(() => {
    if (reportType === 'outbound') {
      const rows: PrintReportPayload['rows'] = [];
      let totalUnitsSold = 0;
      let totalBaseDeducted = 0;
      let totalPromoUnits = 0;
      let totalAmount = 0;

      for (const inv of filteredInvoices) {
        const dt = formatDateTime(inv.createdAt, inv.createdAtLocal);
        for (const item of inv.items) {
          const baseQty =
            item.baseQtyDeducted ?? item.qty * (item.unitConversion ?? 1);
          totalUnitsSold += item.qty;
          totalBaseDeducted += baseQty;
          if (item.isPromo) {
            totalPromoUnits += item.qty;
          }
          totalAmount += item.subtotal;

          rows.push({
            cells: [
              inv.invoiceCode,
              dt,
              item.name,
              `${item.qty} ${item.unit}`,
              formatNumber(baseQty),
              item.isPromo ? 'KM 0₫' : 'Bán thường',
              formatVND(item.subtotal),
            ],
            highlight: Boolean(item.isPromo),
          });
        }
      }

      return {
        title: 'BÁO CÁO LỊCH SỬ XUẤT HÀNG BÁN & KHUYẾN MẠI',
        subtitle: `Kỳ báo cáo: ${dateBounds.label}`,
        landscape,
        showSignature,
        kpis: [
          { label: 'Số dòng xuất hàng', value: formatNumber(rows.length) },
          { label: 'Tổng SL bán (theo ĐVT)', value: formatNumber(totalUnitsSold) },
          { label: 'Tổng xuất kho (lẻ)', value: formatNumber(totalBaseDeducted) },
          {
            label: 'Hàng KM / Tổng thu',
            value: `${formatNumber(totalPromoUnits)} SP · ${formatVND(totalAmount)}`,
          },
        ],
        headers: [
          { label: 'Mã HĐ' },
          { label: 'Thời gian' },
          { label: 'Tên mặt hàng' },
          { label: 'SL & ĐVT' },
          { label: 'Xuất kho (lẻ)', align: 'right' },
          { label: 'Phân loại' },
          { label: 'Thành tiền', align: 'right' },
        ],
        rows,
        totalsRow: [
          'Tổng cộng',
          '',
          `${rows.length} dòng`,
          formatNumber(totalUnitsSold),
          formatNumber(totalBaseDeducted),
          `${totalPromoUnits} KM`,
          formatVND(totalAmount),
        ],
      };
    }

    if (reportType === 'revenue') {
      const byDay = new Map<
        string,
        {
          dateLabel: string;
          sortKey: number;
          orders: number;
          cash: number;
          transfer: number;
          revenue: number;
          profit: number;
        }
      >();

      for (const inv of filteredInvoices) {
        const d = toDateValue(inv.createdAt, inv.createdAtLocal);
        const key = toInputDate(d);
        const label = `${String(d.getDate()).padStart(2, '0')}/${String(
          d.getMonth() + 1
        ).padStart(2, '0')}/${d.getFullYear()}`;
        const existing = byDay.get(key) ?? {
          dateLabel: label,
          sortKey: new Date(
            d.getFullYear(),
            d.getMonth(),
            d.getDate()
          ).getTime(),
          orders: 0,
          cash: 0,
          transfer: 0,
          revenue: 0,
          profit: 0,
        };
        existing.orders += 1;
        if (inv.paymentMethod === 'cash') existing.cash += inv.total;
        else existing.transfer += inv.total;
        existing.revenue += inv.total;
        existing.profit += inv.profit;
        byDay.set(key, existing);
      }

      const sortedDays = Array.from(byDay.values()).sort(
        (a, b) => b.sortKey - a.sortKey
      );
      const sumOrders = sortedDays.reduce((s, x) => s + x.orders, 0);
      const sumCash = sortedDays.reduce((s, x) => s + x.cash, 0);
      const sumTransfer = sortedDays.reduce((s, x) => s + x.transfer, 0);
      const sumRevenue = sortedDays.reduce((s, x) => s + x.revenue, 0);
      const sumProfit = sortedDays.reduce((s, x) => s + x.profit, 0);
      const avgMargin =
        sumRevenue > 0 ? ((sumProfit / sumRevenue) * 100).toFixed(1) : '0.0';

      return {
        title: 'BÁO CÁO DOANH THU & LỢI NHUẬN THEO NGÀY',
        subtitle: `Kỳ báo cáo: ${dateBounds.label}`,
        landscape,
        showSignature,
        kpis: [
          { label: 'Tổng hóa đơn', value: formatNumber(sumOrders) },
          { label: 'Tổng doanh thu', value: formatVND(sumRevenue) },
          { label: 'Lợi nhuận gộp', value: formatVND(sumProfit) },
          { label: 'Tỷ suất lợi nhuận', value: `${avgMargin}%` },
        ],
        headers: [
          { label: 'Ngày bán' },
          { label: 'Số đơn', align: 'right' },
          { label: 'Tiền mặt', align: 'right' },
          { label: 'Chuyển khoản', align: 'right' },
          { label: 'Doanh thu', align: 'right' },
          { label: 'Lợi nhuận gộp', align: 'right' },
        ],
        rows: sortedDays.map((d) => ({
          cells: [
            d.dateLabel,
            formatNumber(d.orders),
            formatVND(d.cash),
            formatVND(d.transfer),
            formatVND(d.revenue),
            formatVND(d.profit),
          ],
        })),
        totalsRow: [
          'Tổng cộng',
          formatNumber(sumOrders),
          formatVND(sumCash),
          formatVND(sumTransfer),
          formatVND(sumRevenue),
          formatVND(sumProfit),
        ],
      };
    }

    if (reportType === 'top_products') {
      const byProduct = new Map<
        string,
        {
          name: string;
          paidBaseQty: number;
          promoBaseQty: number;
          revenue: number;
          profit: number;
        }
      >();

      for (const inv of filteredInvoices) {
        for (const item of inv.items) {
          const key = item.name;
          const baseQty =
            item.baseQtyDeducted ?? item.qty * (item.unitConversion ?? 1);
          const itemCost = item.costPrice * item.qty;
          const itemProfit = item.isPromo
            ? -itemCost
            : item.subtotal - itemCost;
          const existing = byProduct.get(key) ?? {
            name: item.name,
            paidBaseQty: 0,
            promoBaseQty: 0,
            revenue: 0,
            profit: 0,
          };
          if (item.isPromo) {
            existing.promoBaseQty += baseQty;
          } else {
            existing.paidBaseQty += baseQty;
          }
          existing.revenue += item.subtotal;
          existing.profit += itemProfit;
          byProduct.set(key, existing);
        }
      }

      const ranked = Array.from(byProduct.values()).sort(
        (a, b) => b.revenue - a.revenue
      );
      const totalPaidQty = ranked.reduce((s, r) => s + r.paidBaseQty, 0);
      const totalPromoQty = ranked.reduce((s, r) => s + r.promoBaseQty, 0);
      const totalRev = ranked.reduce((s, r) => s + r.revenue, 0);
      const totalProf = ranked.reduce((s, r) => s + r.profit, 0);

      return {
        title: 'BÁO CÁO MẶT HÀNG BÁN CHẠY & HIỆU QUẢ KINH DOANH',
        subtitle: `Kỳ báo cáo: ${dateBounds.label}`,
        landscape,
        showSignature,
        kpis: [
          { label: 'Số mặt hàng đã xuất', value: formatNumber(ranked.length) },
          { label: 'SL bán (đơn vị lẻ)', value: formatNumber(totalPaidQty) },
          { label: 'SL khuyến mại (lẻ)', value: formatNumber(totalPromoQty) },
          { label: 'Tổng doanh thu', value: formatVND(totalRev) },
        ],
        headers: [
          { label: 'STT' },
          { label: 'Tên mặt hàng' },
          { label: 'SL bán (lẻ)', align: 'right' },
          { label: 'SL KM (lẻ)', align: 'right' },
          { label: 'Doanh thu', align: 'right' },
          { label: 'Lợi nhuận gộp', align: 'right' },
        ],
        rows: ranked.map((r, i) => ({
          cells: [
            String(i + 1),
            r.name,
            formatNumber(r.paidBaseQty),
            formatNumber(r.promoBaseQty),
            formatVND(r.revenue),
            formatVND(r.profit),
          ],
        })),
        totalsRow: [
          '',
          'Tổng cộng',
          formatNumber(totalPaidQty),
          formatNumber(totalPromoQty),
          formatVND(totalRev),
          formatVND(totalProf),
        ],
      };
    }

    // inventory_alert
    const sortedStock = [...products].sort((a, b) => {
      const aRatio = a.minStock > 0 ? a.stock / a.minStock : a.stock;
      const bRatio = b.minStock > 0 ? b.stock / b.minStock : b.stock;
      return aRatio - bRatio;
    });

    let totalUnits = 0;
    let totalCostVal = 0;
    let needReorderCount = 0;

    const stockRows = sortedStock.map((p) => {
      totalUnits += p.stock;
      totalCostVal += p.stock * p.costPrice;
      const needReorder = p.stock <= p.minStock;
      if (needReorder) needReorderCount += 1;
      const suggested = needReorder
        ? Math.max(1, p.minStock * 2 - p.stock)
        : 0;
      const statusText =
        p.stock <= 0 ? 'Hết hàng' : needReorder ? 'Sắp hết' : 'Đủ hàng';

      return {
        cells: [
          p.barcode,
          p.name,
          `${formatNumber(p.stock)} ${p.unit}`,
          formatNumber(p.minStock),
          statusText,
          suggested > 0 ? `+${formatNumber(suggested)} ${p.unit}` : '—',
          formatVND(p.stock * p.costPrice),
        ],
        highlight: needReorder,
      };
    });

    return {
      title: 'BÁO CÁO KIỂM KÊ TỒN KHO & ĐỀ XUẤT NHẬP HÀNG',
      subtitle: `Chốt sổ tại thời điểm: ${formatDateTime(null, new Date())}`,
      landscape,
      showSignature,
      kpis: [
        { label: 'Tổng mặt hàng', value: formatNumber(products.length) },
        { label: 'Tổng đơn vị lẻ tồn', value: formatNumber(totalUnits) },
        { label: 'Cần nhập thêm', value: `${needReorderCount} mặt hàng` },
        { label: 'Tổng vốn tồn kho', value: formatVND(totalCostVal) },
      ],
      headers: [
        { label: 'Mã vạch' },
        { label: 'Tên mặt hàng' },
        { label: 'Tồn hiện tại', align: 'right' },
        { label: 'Định mức', align: 'right' },
        { label: 'Trạng thái' },
        { label: 'Đề xuất nhập', align: 'right' },
        { label: 'Giá trị vốn', align: 'right' },
      ],
      rows: stockRows,
      totalsRow: [
        'Tổng cộng',
        `${products.length} mặt hàng`,
        formatNumber(totalUnits),
        '',
        `${needReorderCount} cần nhập`,
        '',
        formatVND(totalCostVal),
      ],
    };
  }, [
    reportType,
    filteredInvoices,
    products,
    dateBounds.label,
    landscape,
    showSignature,
  ]);

  const reportTypes: { id: ReportType; title: string; desc: string }[] = [
    {
      id: 'outbound',
      title: 'Lịch sử xuất hàng bán',
      desc: 'Chi tiết xuất kho bán lẻ, bán thùng & hàng KM 0₫',
    },
    {
      id: 'revenue',
      title: 'Doanh thu & Lợi nhuận',
      desc: 'Tổng hợp tiền mặt, chuyển khoản & lãi gộp theo ngày',
    },
    {
      id: 'top_products',
      title: 'Mặt hàng bán chạy',
      desc: 'Xếp hạng doanh thu & lợi nhuận theo từng sản phẩm',
    },
    {
      id: 'inventory_alert',
      title: 'Tồn kho & Đề xuất nhập',
      desc: 'Kiểm kê vốn tồn kho và gợi ý số lượng cần nhập bù',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Report Selector Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {reportTypes.map((rt) => {
          const active = reportType === rt.id;
          return (
            <button
              key={rt.id}
              type="button"
              onClick={() => setReportType(rt.id)}
              className={`text-left p-4 rounded-xl border transition-colors space-y-1 ${
                active
                  ? 'bg-emerald-50/70 border-emerald-600'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-center gap-2">
                <BarChart3
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                />
                <span className="text-sm font-bold text-slate-900">
                  {rt.title}
                </span>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">{rt.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Filters, Print Config & Export Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {reportType !== 'inventory_alert' && (
              <>
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      { id: 'today', label: 'Hôm nay' },
                      { id: '7days', label: '7 ngày' },
                      { id: '30days', label: '30 ngày' },
                      { id: 'all', label: 'Tất cả' },
                      { id: 'custom', label: 'Tùy chọn' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPreset(p.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                        preset === p.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {preset === 'custom' && (
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={fromDate}
                      onChange={(e) => setFromDate(e.target.value)}
                      className="h-9 px-2.5 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                    <span className="text-xs text-slate-400">đến</span>
                    <input
                      type="date"
                      value={toDate}
                      onChange={(e) => setToDate(e.target.value)}
                      className="h-9 px-2.5 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                )}
              </>
            )}

            {/* Paper Orientation & Signature Options */}
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setLandscape(false)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                  !landscape
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                Khổ A4 Dọc
              </button>
              <button
                type="button"
                onClick={() => setLandscape(true)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                  landscape
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                Khổ A4 Ngang
              </button>
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer ml-1">
              <input
                type="checkbox"
                checked={showSignature}
                onChange={(e) => setShowSignature(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-emerald-600"
              />
              <span>Khung chữ ký</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                exportSalesAndOutboundReportExcel(
                  filteredInvoices,
                  filteredMovements,
                  products,
                  dateBounds.label,
                  store.storeName
                )
              }
              className="h-10 px-3.5 inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              Xuất Excel
            </button>

            <button
              type="button"
              onClick={() => setShowPreviewModal(true)}
              className="h-10 px-3.5 inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Eye className="w-4 h-4 text-slate-500" />
              Xem bản in A4
            </button>

            <button
              type="button"
              onClick={() => onPrintReport(reportPayload)}
              className="h-10 px-4 inline-flex items-center gap-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              In báo cáo A4
            </button>
          </div>
        </div>

        {/* 4-Column KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
          {reportPayload.kpis.map((kpi) => (
            <div
              key={kpi.label}
              className="bg-slate-50 border border-slate-200/80 rounded-lg p-3 space-y-0.5"
            >
              <div className="text-xs text-slate-500">{kpi.label}</div>
              <div className="font-mono text-base font-bold text-slate-900 tabular-nums">
                {kpi.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Report Data Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {reportPayload.rows.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Download className="w-7 h-7 text-slate-300 mx-auto" />
            <p className="text-sm font-medium text-slate-900">
              Không có dữ liệu trong khoảng thời gian đã chọn
            </p>
            <p className="text-xs text-slate-500">
              Thử chọn khoảng thời gian rộng hơn hoặc thực hiện giao dịch bán hàng.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  {reportPayload.headers.map((h, i) => (
                    <th
                      key={i}
                      className={`py-3 px-4 ${
                        h.align === 'right' ? 'text-right' : 'text-left'
                      }`}
                    >
                      {h.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {reportPayload.rows.map((row, rIdx) => (
                  <tr
                    key={rIdx}
                    className={
                      row.highlight
                        ? 'bg-amber-50/40 hover:bg-amber-50/70'
                        : 'hover:bg-slate-50/70'
                    }
                  >
                    {row.cells.map((cell, cIdx) => {
                      const alignRight =
                        reportPayload.headers[cIdx]?.align === 'right';
                      return (
                        <td
                          key={cIdx}
                          className={`py-2.5 px-4 ${
                            alignRight
                              ? 'text-right font-mono tabular-nums font-medium'
                              : ''
                          } ${cIdx === 0 ? 'font-mono text-xs text-slate-600' : 'text-slate-800'}`}
                        >
                          {cell}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
              {reportPayload.totalsRow && (
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold text-sm text-slate-900">
                    {reportPayload.totalsRow.map((cell, cIdx) => {
                      const alignRight =
                        reportPayload.headers[cIdx]?.align === 'right';
                      return (
                        <td
                          key={cIdx}
                          className={`py-3 px-4 ${
                            alignRight
                              ? 'text-right font-mono tabular-nums'
                              : ''
                          }`}
                        >
                          {cell}
                        </td>
                      );
                    })}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>

      {/* A4 Print Preview Modal */}
      {showPreviewModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Xem trước bản in chuẩn khổ A4 ({landscape ? 'Ngang' : 'Dọc'})
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowPreviewModal(false);
                    onPrintReport(reportPayload);
                  }}
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  In ngay
                </button>
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-6 bg-slate-200 overflow-auto flex-1">
              <div
                className={`bg-white mx-auto p-8 shadow-sm border border-slate-300 ${
                  landscape ? 'max-w-[1040px]' : 'max-w-[760px]'
                }`}
              >
                <PrintableA4ReportSheet
                  store={store}
                  cashierName={cashierName}
                  report={reportPayload}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function PrintableA4ReportSheet({
  store,
  cashierName,
  report,
}: {
  store: StoreSettings;
  cashierName: string;
  report: PrintReportPayload;
}) {
  const today = new Date();
  const dateText = `Ngày ${String(today.getDate()).padStart(2, '0')} tháng ${String(
    today.getMonth() + 1
  ).padStart(2, '0')} năm ${today.getFullYear()}`;

  return (
    <div className="text-slate-900 text-[12px] leading-normal space-y-5">
      {/* Formal Store Header */}
      <div className="flex items-start justify-between gap-4 pb-3 border-b-2 border-slate-800">
        <div className="space-y-0.5">
          <div className="text-sm font-bold uppercase tracking-tight">
            {store.storeName}
          </div>
          {store.address && (
            <div className="text-[11px] text-slate-600">
              Địa chỉ: {store.address}
            </div>
          )}
          {store.phone && (
            <div className="text-[11px] text-slate-600">
              Điện thoại: {store.phone}
            </div>
          )}
        </div>
        <div className="text-right text-[11px] text-slate-600 space-y-0.5">
          <div>Người lập: {cashierName}</div>
          <div className="font-mono tabular-nums">
            In lúc: {formatDateTime(null, today)}
          </div>
        </div>
      </div>

      {/* Report Title */}
      <div className="text-center space-y-1">
        <h2 className="text-lg font-bold uppercase tracking-tight text-slate-900">
          {report.title}
        </h2>
        <div className="text-xs text-slate-600">{report.subtitle}</div>
      </div>

      {/* KPI Summary Grid */}
      <div className="grid grid-cols-4 gap-2.5">
        {report.kpis.map((k) => (
          <div
            key={k.label}
            className="border border-slate-300 rounded px-3 py-2 space-y-0.5"
          >
            <div className="text-[10.5px] text-slate-500">{k.label}</div>
            <div className="font-mono text-xs font-bold text-slate-900 tabular-nums">
              {k.value}
            </div>
          </div>
        ))}
      </div>

      {/* Framed Data Table */}
      <table className="w-full border-collapse border border-slate-400 text-[11px]">
        <thead>
          <tr className="bg-slate-100">
            {report.headers.map((h, i) => (
              <th
                key={i}
                className={`border border-slate-400 px-2.5 py-2 font-bold text-slate-800 ${
                  h.align === 'right' ? 'text-right' : 'text-left'
                }`}
              >
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.rows.map((r, rIdx) => (
            <tr key={rIdx}>
              {r.cells.map((c, cIdx) => (
                <td
                  key={cIdx}
                  className={`border border-slate-300 px-2.5 py-1.5 ${
                    report.headers[cIdx]?.align === 'right'
                      ? 'text-right font-mono tabular-nums'
                      : ''
                  }`}
                >
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {report.totalsRow && (
          <tfoot>
            <tr className="bg-slate-100 font-bold">
              {report.totalsRow.map((c, cIdx) => (
                <td
                  key={cIdx}
                  className={`border border-slate-400 px-2.5 py-2 ${
                    report.headers[cIdx]?.align === 'right'
                      ? 'text-right font-mono tabular-nums'
                      : ''
                  }`}
                >
                  {c}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>

      {/* Signature Block */}
      {report.showSignature && (
        <div className="pt-4 grid grid-cols-2 gap-8 text-center text-[11.5px]">
          <div className="space-y-14">
            <div>
              <div className="font-bold uppercase">Người lập biểu</div>
              <div className="text-[10.5px] italic text-slate-500">
                (Ký, ghi rõ họ tên)
              </div>
            </div>
            <div className="font-semibold">{cashierName}</div>
          </div>
          <div className="space-y-14">
            <div>
              <div className="text-[10.5px] italic text-slate-600 mb-0.5">
                {dateText}
              </div>
              <div className="font-bold uppercase">Chủ cửa hàng</div>
              <div className="text-[10.5px] italic text-slate-500">
                (Ký, đóng dấu xác nhận)
              </div>
            </div>
            <div className="font-semibold">{store.storeName}</div>
          </div>
        </div>
      )}
    </div>
  );
}
