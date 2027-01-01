import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BarChart3,
  Boxes,
  CheckCircle2,
  LogOut,
  Maximize2,
  Menu,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Printer,
  Receipt,
  Settings,
  ShoppingCart,
  Store,
  X,
} from 'lucide-react';
import { InventoryManager } from './components/InventoryManager';
import { InvoicesView } from './components/InvoicesView';
import {
  LabelPrintPayload,
  PrintableLabelSheet,
} from './components/LabelPrintModal';
import { PosTerminal } from './components/PosTerminal';
import {
  PrintableA4ReportSheet,
  PrintReportPayload,
  ReportsView,
} from './components/ReportsView';
import { StoreSettingsView } from './components/StoreSettingsView';
import { ThermalReceipt } from './components/ThermalReceipt';
import { SAMPLE_GROCERY_PRODUCTS } from './data/sampleProducts';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  signInWithGoogle,
  signOutAccount,
} from './firebase';
import {
  FIELD_LIMITS,
  Invoice,
  Product,
  StockMovement,
  StoreSettings,
  WorkspaceTab,
} from './types';
import { clampText, toDateValue } from './utils/format';

const DEFAULT_STORE = (uid: string): StoreSettings => ({
  ownerId: uid,
  storeName: 'Tạp Hóa Minh Tâm',
  address: '128 Nguyễn Trãi, Quận 5, TP.HCM',
  phone: '0908 123 456',
  receiptFooter: 'Cảm ơn quý khách & Hẹn gặp lại!',
  autoPrint: true,
  seeded: false,
  bankBin: '',
  bankName: '',
  bankAccount: '',
  bankAccountName: '',
  customQrText: '',
});

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [storeReady, setStoreReady] = useState(false);
  const [store, setStore] = useState<StoreSettings | null>(null);

  const [products, setProducts] = useState<Product[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loadingInvoices, setLoadingInvoices] = useState(true);

  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [loadingMovements, setLoadingMovements] = useState(true);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('pos');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('taphoa_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [seeding, setSeeding] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        if (document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen();
        }
      } else if (document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore browsers/iframes that block fullscreen requests
    }
  };

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('taphoa_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Receipt & Report printing state
  const [printInvoice, setPrintInvoice] = useState<Invoice | null>(null);
  const [printReportPayload, setPrintReportPayload] =
    useState<PrintReportPayload | null>(null);
  const [printLabelPayload, setPrintLabelPayload] =
    useState<LabelPrintPayload | null>(null);
  const [receiptModalInvoice, setReceiptModalInvoice] =
    useState<Invoice | null>(null);
  const [justPaidBanner, setJustPaidBanner] = useState(false);

  // 1. Auth readiness gate
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setStoreReady(false);
        setStore(null);
        setProducts([]);
        setInvoices([]);
        setMovements([]);
      }
    });
    return unsub;
  }, []);

  // 2. Ensure Master Store Document exists before attaching subcollection listeners
  const uid = user?.uid ?? null;
  useEffect(() => {
    if (!authReady || !uid) return;
    const currentUid = uid;
    let cancelled = false;
    const storePath = `stores/${currentUid}`;
    const storeRef = doc(db, 'stores', currentUid);

    async function initStore() {
      try {
        const snap = await getDoc(storeRef);
        if (!snap.exists()) {
          await setDoc(storeRef, {
            ...DEFAULT_STORE(currentUid),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        if (!cancelled) {
          setStoreReady(true);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, storePath);
      }
    }

    initStore();
    return () => {
      cancelled = true;
    };
  }, [authReady, uid]);

  // 3. Subscribe to store settings
  useEffect(() => {
    if (!authReady || !uid || !storeReady) return;
    const storePath = `stores/${uid}`;
    const unsub = onSnapshot(
      doc(db, 'stores', uid),
      (snap) => {
        if (snap.exists()) {
          setStore(snap.data() as StoreSettings);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, storePath)
    );
    return unsub;
  }, [authReady, uid, storeReady]);

  // 4. Subscribe to products
  useEffect(() => {
    if (!authReady || !uid || !storeReady) return;
    setLoadingProducts(true);
    const path = `stores/${uid}/products`;
    const q = query(
      collection(db, 'stores', uid, 'products'),
      where('ownerId', '==', uid)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: Product[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Product, 'id'>),
        }));
        rows.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
        setProducts(rows);
        setLoadingProducts(false);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, path)
    );
    return unsub;
  }, [authReady, uid, storeReady]);

  // 5. Subscribe to invoices
  useEffect(() => {
    if (!authReady || !uid || !storeReady) return;
    setLoadingInvoices(true);
    const path = `stores/${uid}/invoices`;
    const q = query(
      collection(db, 'stores', uid, 'invoices'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: Invoice[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Invoice, 'id'>),
        }));
        rows.sort(
          (a, b) =>
            toDateValue(b.createdAt).getTime() -
            toDateValue(a.createdAt).getTime()
        );
        setInvoices(rows);
        setLoadingInvoices(false);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, path)
    );
    return unsub;
  }, [authReady, uid, storeReady]);

  // 6. Subscribe to stock movements
  useEffect(() => {
    if (!authReady || !uid || !storeReady) return;
    setLoadingMovements(true);
    const path = `stores/${uid}/stockMovements`;
    const q = query(
      collection(db, 'stores', uid, 'stockMovements'),
      where('ownerId', '==', uid),
      limit(150)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows: StockMovement[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<StockMovement, 'id'>),
        }));
        rows.sort(
          (a, b) =>
            toDateValue(b.createdAt).getTime() -
            toDateValue(a.createdAt).getTime()
        );
        setMovements(rows);
        setLoadingMovements(false);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, path)
    );
    return unsub;
  }, [authReady, uid, storeReady]);

  const triggerReceiptPrint = useCallback((invoice: Invoice) => {
    document.body.classList.remove(
      'print-mode-report',
      'print-landscape',
      'print-mode-labels',
      'print-labels-a4'
    );
    setPrintInvoice(invoice);
    requestAnimationFrame(() => {
      setTimeout(() => {
        window.print();
      }, 100);
    });
  }, []);

  const triggerA4ReportPrint = useCallback((payload: PrintReportPayload) => {
    setPrintReportPayload(payload);
    document.body.classList.remove('print-mode-labels', 'print-labels-a4');
    document.body.classList.add('print-mode-report');
    if (payload.landscape) {
      document.body.classList.add('print-landscape');
    } else {
      document.body.classList.remove('print-landscape');
    }

    const cleanup = () => {
      document.body.classList.remove('print-mode-report', 'print-landscape');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);

    requestAnimationFrame(() => {
      setTimeout(() => {
        window.print();
      }, 120);
    });
  }, []);

  const triggerLabelPrint = useCallback((payload: LabelPrintPayload) => {
    setPrintLabelPayload(payload);
    document.body.classList.remove('print-mode-report', 'print-landscape');
    document.body.classList.add('print-mode-labels');
    if (payload.mode === 'a4_24') {
      document.body.classList.add('print-labels-a4');
    } else {
      document.body.classList.remove('print-labels-a4');
    }

    const cleanup = () => {
      document.body.classList.remove('print-mode-labels', 'print-labels-a4');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);

    requestAnimationFrame(() => {
      setTimeout(() => {
        window.print();
      }, 120);
    });
  }, []);

  const handleCheckoutSuccess = useCallback(
    (invoice: Invoice, shouldAutoPrint: boolean) => {
      setPrintInvoice(invoice);
      setReceiptModalInvoice(invoice);
      setJustPaidBanner(true);
      if (shouldAutoPrint) {
        triggerReceiptPrint(invoice);
      }
    },
    [triggerReceiptPrint]
  );

  const handlePreviewAndPrint = useCallback(
    (invoice: Invoice, printImmediately = false) => {
      setJustPaidBanner(false);
      setPrintInvoice(invoice);
      if (printImmediately) {
        triggerReceiptPrint(invoice);
      } else {
        setReceiptModalInvoice(invoice);
      }
    },
    [triggerReceiptPrint]
  );

  const handleSeedSampleProducts = async () => {
    if (!uid || !store || store.seeded || seeding) return;
    setSeeding(true);
    const path = `stores/${uid}/products`;
    try {
      const batch = writeBatch(db);
      for (const item of SAMPLE_GROCERY_PRODUCTS) {
        const prodRef = doc(collection(db, 'stores', uid, 'products'));
        batch.set(prodRef, {
          ownerId: uid,
          barcode: clampText(item.barcode, FIELD_LIMITS.BARCODE_MAX),
          name: clampText(item.name, FIELD_LIMITS.PRODUCT_NAME_MAX),
          category: clampText(item.category, FIELD_LIMITS.CATEGORY_MAX),
          unit: clampText(item.unit, FIELD_LIMITS.UNIT_MAX),
          packUnit: clampText(item.packUnit, FIELD_LIMITS.UNIT_MAX),
          unitsPerPack: item.unitsPerPack,
          packSellPrice: item.packSellPrice,
          costPrice: item.costPrice,
          sellPrice: item.sellPrice,
          stock: item.stock,
          minStock: item.minStock,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const moveRef = doc(collection(db, 'stores', uid, 'stockMovements'));
        batch.set(moveRef, {
          ownerId: uid,
          productId: prodRef.id,
          productName: clampText(item.name, FIELD_LIMITS.PRODUCT_NAME_MAX),
          type: 'import',
          quantityDelta: item.stock,
          stockAfter: item.stock,
          note: 'Nạp tồn kho mẫu ban đầu',
          createdAt: serverTimestamp(),
        });
      }

      batch.update(doc(db, 'stores', uid), {
        seeded: true,
        updatedAt: serverTimestamp(),
      });

      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    } finally {
      setSeeding(false);
    }
  };

  const handleGoogleLogin = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không thể đăng nhập lúc này.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError('Đăng nhập chưa thành công. Vui lòng thử lại.');
      }
    } finally {
      setSigningIn(false);
    }
  };

  const lowStockCount = useMemo(
    () => products.filter((p) => p.stock <= p.minStock).length,
    [products]
  );

  const navItems: {
    id: WorkspaceTab;
    label: string;
    icon: typeof ShoppingCart;
    badge?: number;
  }[] = [
    { id: 'pos', label: 'Bán hàng nhanh', icon: ShoppingCart },
    {
      id: 'inventory',
      label: 'Quản lý kho',
      icon: Boxes,
      badge: lowStockCount > 0 ? lowStockCount : undefined,
    },
    { id: 'invoices', label: 'Lịch sử hóa đơn', icon: Receipt },
    { id: 'reports', label: 'Báo cáo & In A4', icon: BarChart3 },
    { id: 'settings', label: 'Cài đặt cửa hàng', icon: Settings },
  ];

  const activeTitle =
    navItems.find((n) => n.id === activeTab)?.label ?? 'Bán hàng nhanh';

  // Loading gate
  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm font-medium text-slate-600">
          Đang khởi tạo phần mềm bán hàng...
        </div>
      </div>
    );
  }

  // Unauthenticated Screen
  if (!user) {
    return (
      <div className="min-h-screen bg-[radial-gradient(ellipse_at_top_left,_#dbeafe_0%,_#f3e8ff_48%,_#fce7f3_100%)] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white/95 backdrop-blur-sm border border-indigo-200/80 rounded-2xl p-8 space-y-6 shadow-xl shadow-indigo-950/10">
          <div className="space-y-2.5">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-sky-500 via-indigo-600 to-fuchsia-600 text-white flex items-center justify-center shadow-lg shadow-indigo-500/30 ring-1 ring-white/40">
              <Store className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-extrabold bg-gradient-to-r from-[#0F2A6B] via-[#4338CA] to-[#9D174D] bg-clip-text text-transparent tracking-tight">
              Sổ Tạp Hóa
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Phần mềm bán hàng tạp hóa tính tiền nhanh, quản lý kho theo thùng/gói, tạo VietQR và in hóa đơn – báo cáo tự động.
            </p>
          </div>

          <div className="border-t border-b border-indigo-100 py-4 space-y-2.5 text-sm text-slate-700">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Bán theo thùng / gói, hàng khuyến mại 0₫ &amp; VietQR động</span>
            </div>
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Nhập kho, xuất danh sách hàng hóa bằng tệp Excel</span>
            </div>
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>In hóa đơn 80mm tự động &amp; báo cáo khổ A4 chuẩn đẹp</span>
            </div>
          </div>

          {authError && (
            <div className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
              {authError}
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={signingIn}
            className="w-full h-11 inline-flex items-center justify-center gap-2.5 px-4 text-sm font-bold text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-fuchsia-600 hover:from-blue-500 hover:via-indigo-500 hover:to-fuchsia-500 disabled:opacity-60 rounded-xl transition-all shadow-lg shadow-indigo-500/25"
          >
            {signingIn ? 'Đang kết nối...' : 'Đăng nhập bằng Google để bắt đầu'}
          </button>
        </div>
      </div>
    );
  }

  const activeStore = store ?? DEFAULT_STORE(user.uid);
  const cashierName = user.displayName || user.email || 'Chủ cửa hàng';

  return (
    <>
      <div
        className={`app-shell-screen min-h-[100dvh] bg-[radial-gradient(ellipse_at_top_left,_#e0f2fe_0%,_#f3f0ff_45%,_#fdf2f8_100%)] flex ${
          activeTab === 'pos' ? 'lg:h-[100dvh] lg:overflow-hidden' : ''
        }`}
      >
        {/* Desktop Sidebar (Expands to w-60, collapses to sleek w-[68px] icon rail) */}
        <aside
          className={`hidden lg:flex lg:flex-col bg-gradient-to-b from-[#0A1D4D] via-[#241E6B] to-[#521A63] text-white border-r border-white/15 shadow-2xl shadow-indigo-950/25 shrink-0 relative overflow-hidden transition-[width] duration-200 ${
            sidebarCollapsed ? 'w-[68px]' : 'w-60'
          }`}
        >
          <div className="pointer-events-none absolute -top-20 -left-16 w-56 h-56 rounded-full bg-cyan-400/20 blur-3xl" />
          <div className="pointer-events-none absolute top-1/3 -right-20 w-48 h-48 rounded-full bg-violet-500/20 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-20 -left-10 w-56 h-56 rounded-full bg-pink-500/25 blur-3xl" />

          <div
            className={`relative border-b border-white/10 bg-white/[0.04] backdrop-blur-xs flex items-center transition-[height,padding] duration-150 ${
              sidebarCollapsed
                ? 'h-14 px-2 justify-center'
                : 'h-16 px-4 justify-between gap-2'
            }`}
          >
            {!sidebarCollapsed && (
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-400 via-blue-500 to-pink-500 text-white flex items-center justify-center shrink-0 shadow-[0_6px_20px_-4px_rgba(236,72,153,0.55)] ring-1 ring-white/40">
                  <Store className="w-4.5 h-4.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[15px] font-extrabold text-white whitespace-nowrap truncate leading-tight tracking-tight">
                    Sổ Tạp Hóa
                  </div>
                  <div className="text-[10px] font-semibold text-cyan-200/85 uppercase tracking-[0.12em] truncate">
                    Smart POS
                  </div>
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={toggleSidebar}
              title={sidebarCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'}
              aria-label={sidebarCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'}
              className={`inline-flex items-center justify-center rounded-xl shrink-0 transition-colors ${
                sidebarCollapsed
                  ? 'w-10 h-10 text-white bg-white/15 hover:bg-white/25 border border-white/20 shadow-xs'
                  : 'w-8 h-8 text-sky-200 hover:text-white hover:bg-white/15'
              }`}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          </div>

          <nav
            className={`relative flex-1 space-y-1.5 overflow-y-auto ${
              sidebarCollapsed ? 'p-2' : 'p-3'
            }`}
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  title={sidebarCollapsed ? item.label : undefined}
                  aria-label={item.label}
                  className={`group relative rounded-xl flex items-center text-sm transition-all whitespace-nowrap ${
                    sidebarCollapsed
                      ? 'w-11 h-11 mx-auto justify-center px-0'
                      : 'w-full h-11 justify-between gap-2 px-2.5'
                  } ${
                    active
                      ? 'bg-gradient-to-r from-[#2563EB] via-[#7C3AED] to-[#DB2777] text-white font-semibold shadow-[0_8px_24px_-6px_rgba(219,39,119,0.55),inset_0_1px_0_rgba(255,255,255,0.35)] ring-1 ring-white/25'
                      : 'text-blue-100/80 hover:text-white hover:bg-white/10 font-medium'
                  }`}
                >
                  {active && (
                    <span
                      className={`absolute top-2.5 bottom-2.5 w-1 rounded-r-full bg-gradient-to-b from-cyan-300 to-pink-300 ${
                        sidebarCollapsed ? '-left-2' : '-left-3'
                      }`}
                    />
                  )}
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors ${
                        active
                          ? 'bg-white/22 text-white shadow-inner'
                          : sidebarCollapsed
                          ? 'text-cyan-200 group-hover:text-white'
                          : 'bg-white/[0.06] text-cyan-300/90 group-hover:bg-white/15 group-hover:text-white'
                      }`}
                    >
                      <Icon className={sidebarCollapsed ? 'w-5 h-5' : 'w-4 h-4'} />
                    </span>
                    {!sidebarCollapsed && (
                      <span className="truncate">{item.label}</span>
                    )}
                  </span>
                  {!sidebarCollapsed && item.badge !== undefined && (
                    <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-300 text-slate-950 tabular-nums shrink-0 shadow-xs">
                      {item.badge}
                    </span>
                  )}
                  {sidebarCollapsed && item.badge !== undefined && (
                    <span
                      className="w-2.5 h-2.5 rounded-full bg-amber-300 ring-2 ring-[#241E6B] absolute top-1 right-1"
                      title={`${item.badge} cảnh báo tồn kho`}
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div
            className={`relative border-t border-white/10 ${
              sidebarCollapsed ? 'p-2 flex justify-center' : 'p-3'
            }`}
          >
            {sidebarCollapsed ? (
              <button
                type="button"
                onClick={() => signOutAccount()}
                title="Đăng xuất"
                aria-label="Đăng xuất"
                className="w-11 h-11 inline-flex items-center justify-center text-cyan-100 hover:text-white bg-white/10 hover:bg-gradient-to-r hover:from-pink-500/40 hover:to-rose-500/40 border border-white/15 hover:border-pink-300/50 rounded-xl transition-all"
              >
                <LogOut className="w-4 h-4" />
              </button>
            ) : (
              <div className="bg-white/[0.08] border border-white/15 backdrop-blur-sm rounded-xl p-3 space-y-2.5 shadow-inner">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-gradient-to-br from-cyan-400 to-pink-500 text-white text-xs font-extrabold flex items-center justify-center shrink-0 ring-1 ring-white/35">
                    {activeStore.storeName.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white truncate">
                      {activeStore.storeName}
                    </div>
                    <div className="text-[11px] text-cyan-100/75 truncate">
                      {cashierName}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => signOutAccount()}
                  aria-label="Đăng xuất"
                  className="w-full h-9 inline-flex items-center justify-center gap-2 text-xs font-semibold text-white bg-white/10 hover:bg-gradient-to-r hover:from-pink-500/40 hover:to-rose-500/40 border border-white/15 hover:border-pink-300/50 rounded-lg transition-all whitespace-nowrap px-3"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>Đăng xuất</span>
                </button>
              </div>
            )}
          </div>
        </aside>

        {/* Mobile Drawer Navigation */}
        {mobileNavOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div
              className="fixed inset-0 bg-[#0A1D4D]/65 backdrop-blur-xs"
              onClick={() => setMobileNavOpen(false)}
            />
            <aside className="relative w-72 max-w-[85vw] bg-gradient-to-b from-[#0A1D4D] via-[#241E6B] to-[#521A63] text-white h-full flex flex-col border-r border-white/15 shadow-2xl overflow-hidden">
              <div className="pointer-events-none absolute -top-16 -left-16 w-48 h-48 rounded-full bg-cyan-400/20 blur-3xl" />
              <div className="pointer-events-none absolute -bottom-20 -right-12 w-52 h-52 rounded-full bg-pink-500/25 blur-3xl" />

              <div className="relative h-16 px-4 border-b border-white/10 bg-white/[0.04] flex items-center justify-between">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-cyan-400 via-blue-500 to-pink-500 text-white flex items-center justify-center shrink-0 ring-1 ring-white/35">
                    <Store className="w-4 h-4" />
                  </div>
                  <span className="text-base font-extrabold text-white truncate">
                    Sổ Tạp Hóa
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-sky-200 hover:text-white hover:bg-white/15"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="relative flex-1 p-3 space-y-1.5 overflow-y-auto">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileNavOpen(false);
                      }}
                      className={`w-full h-11 px-3 rounded-xl flex items-center justify-between gap-2 text-sm transition-all ${
                        active
                          ? 'bg-gradient-to-r from-[#2563EB] via-[#7C3AED] to-[#DB2777] text-white font-semibold shadow-lg ring-1 ring-white/25'
                          : 'text-blue-100/85 hover:text-white hover:bg-white/10 font-medium'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <span
                          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0 ${
                            active
                              ? 'bg-white/22 text-white'
                              : 'bg-white/[0.06] text-cyan-300'
                          }`}
                        >
                          <Icon className="w-4 h-4" />
                        </span>
                        {item.label}
                      </span>
                      {item.badge !== undefined && (
                        <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-300 text-slate-950 tabular-nums">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
              <div className="relative p-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => signOutAccount()}
                  className="w-full h-10 px-3 inline-flex items-center justify-center gap-2 text-xs font-semibold text-white bg-white/10 hover:bg-pink-500/35 border border-white/15 rounded-xl transition-colors"
                >
                  <LogOut className="w-4 h-4" />
                  Đăng xuất
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Main Content Viewport */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <header className="relative shrink-0 bg-gradient-to-r from-[#0F2A6B] via-[#312E81] to-[#6D28D9] text-white shadow-md shadow-indigo-950/15">
            <div
              className={`flex items-center justify-between gap-3 transition-[height,padding] duration-150 ${
                sidebarCollapsed
                  ? 'h-14 px-3 lg:px-4'
                  : 'h-16 px-4 lg:px-6'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  className="lg:hidden p-2 -ml-1.5 rounded-lg text-sky-100 hover:text-white hover:bg-white/15 transition-colors"
                  aria-label="Mở danh mục"
                >
                  <Menu className="w-5 h-5" />
                </button>
                <h1 className="text-base sm:text-lg font-extrabold text-white truncate tracking-tight">
                  {activeTitle}
                </h1>
                <span className="hidden sm:inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white/12 text-cyan-100 border border-white/15 truncate max-w-[220px]">
                  {activeStore.storeName}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {invoices.length > 0 && activeTab === 'pos' && (
                  <button
                    type="button"
                    onClick={() => handlePreviewAndPrint(invoices[0], false)}
                    className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-white/14 hover:bg-white/24 border border-white/22 rounded-xl transition-colors whitespace-nowrap backdrop-blur-xs"
                  >
                    <Printer className="w-3.5 h-3.5 text-cyan-200" />
                    <span className="hidden sm:inline">Hóa đơn gần nhất</span>
                  </button>
                )}
                {activeTab !== 'pos' && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('pos')}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-bold text-white bg-gradient-to-r from-blue-500 via-violet-500 to-pink-500 hover:from-blue-400 hover:via-violet-400 hover:to-pink-400 rounded-xl transition-all whitespace-nowrap shadow-md shadow-purple-950/35 ring-1 ring-white/30"
                  >
                    <ShoppingCart className="w-3.5 h-3.5" />
                    Quầy bán hàng
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  title={isFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
                  aria-label={isFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
                  className="hidden sm:inline-flex w-9 h-9 items-center justify-center text-cyan-100 hover:text-white bg-white/14 hover:bg-white/24 border border-white/22 rounded-xl transition-colors shrink-0 backdrop-blur-xs"
                >
                  {isFullscreen ? (
                    <Minimize2 className="w-4 h-4" />
                  ) : (
                    <Maximize2 className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>
            {/* Luminous cyan → violet → berry accent hairline */}
            <div className="h-[2.5px] w-full bg-gradient-to-r from-cyan-400 via-violet-400 to-pink-400" />
          </header>

          <main
            className={`flex-1 w-full mx-auto min-h-0 ${
              sidebarCollapsed
                ? 'max-w-none p-2.5 sm:p-3 lg:p-3'
                : 'max-w-[1600px] p-4 lg:p-6'
            } ${activeTab === 'pos' ? 'flex flex-col' : ''}`}
          >
            {activeTab === 'pos' && (
              <PosTerminal
                storeId={user.uid}
                cashierName={cashierName}
                store={activeStore}
                products={products}
                loadingProducts={loadingProducts}
                onCheckoutSuccess={handleCheckoutSuccess}
                onSeedSample={handleSeedSampleProducts}
                onOpenSettings={() => setActiveTab('settings')}
                seeding={seeding}
              />
            )}

            {activeTab === 'inventory' && (
              <InventoryManager
                storeId={user.uid}
                storeName={activeStore.storeName}
                products={products}
                movements={movements}
                loadingProducts={loadingProducts}
                loadingMovements={loadingMovements}
                onPrintLabels={triggerLabelPrint}
              />
            )}

            {activeTab === 'invoices' && (
              <InvoicesView
                invoices={invoices}
                loadingInvoices={loadingInvoices}
                onPreviewAndPrint={handlePreviewAndPrint}
              />
            )}

            {activeTab === 'reports' && (
              <ReportsView
                store={activeStore}
                cashierName={cashierName}
                products={products}
                invoices={invoices}
                movements={movements}
                onPrintReport={triggerA4ReportPrint}
              />
            )}

            {activeTab === 'settings' && (
              <StoreSettingsView
                storeId={user.uid}
                store={activeStore}
                onSeedSample={handleSeedSampleProducts}
                seeding={seeding}
              />
            )}
          </main>
        </div>
      </div>

      {/* Receipt Preview & Reprint Modal */}
      {receiptModalInvoice && (
        <div className="app-shell-screen fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                {justPaidBanner && (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                )}
                <h3 className="text-base font-bold text-slate-900">
                  {justPaidBanner
                    ? 'Thanh toán thành công'
                    : `Hóa đơn ${receiptModalInvoice.invoiceCode}`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setReceiptModalInvoice(null);
                  setJustPaidBanner(false);
                }}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 bg-slate-100 overflow-y-auto flex-1">
              <div className="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-xs">
                <ThermalReceipt
                  invoice={receiptModalInvoice}
                  store={activeStore}
                />
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setReceiptModalInvoice(null);
                  setJustPaidBanner(false);
                }}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={() => triggerReceiptPrint(receiptModalInvoice)}
                className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Printer className="w-4 h-4" />
                In hóa đơn ngay
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hidden Thermal 80mm Print Container */}
      <div id="receipt-print-area" className="hidden">
        {printInvoice && (
          <ThermalReceipt invoice={printInvoice} store={activeStore} />
        )}
      </div>

      {/* Hidden A4 Report Print Container */}
      <div id="report-print-area" className="hidden">
        {printReportPayload && (
          <PrintableA4ReportSheet
            store={activeStore}
            cashierName={cashierName}
            report={printReportPayload}
          />
        )}
      </div>

      {/* Hidden Barcode & Price Label Print Container */}
      <div id="label-print-area" className="hidden">
        {printLabelPayload && (
          <PrintableLabelSheet payload={printLabelPayload} />
        )}
      </div>
    </>
  );
}
