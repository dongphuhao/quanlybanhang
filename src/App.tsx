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
  Menu,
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
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 space-y-6">
          <div className="space-y-2">
            <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
              <Store className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Sổ Tạp Hóa
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Phần mềm bán hàng tạp hóa tính tiền nhanh, quản lý kho theo thùng/gói, tạo VietQR và in hóa đơn – báo cáo tự động.
            </p>
          </div>

          <div className="border-t border-b border-slate-100 py-4 space-y-2.5 text-sm text-slate-700">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Bán theo thùng / gói, hàng khuyến mại 0₫ &amp; VietQR động</span>
            </div>
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Nhập kho, xuất danh sách hàng hóa bằng tệp Excel</span>
            </div>
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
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
            className="w-full h-11 inline-flex items-center justify-center gap-2.5 px-4 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-xl transition-colors"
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
      <div className="app-shell-screen min-h-screen bg-slate-50 flex">
        {/* Desktop Sidebar (collapsible) */}
        <aside
          className={`hidden lg:flex lg:flex-col bg-white border-r border-slate-200 shrink-0 transition-[width] duration-200 ${
            sidebarCollapsed ? 'w-[72px]' : 'w-60'
          }`}
        >
          <div
            className={`h-16 border-b border-slate-200 flex items-center ${
              sidebarCollapsed
                ? 'px-2 justify-center'
                : 'px-4 justify-between gap-2'
            }`}
          >
            {!sidebarCollapsed && (
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <Store className="w-4 h-4" />
                </div>
                <span className="text-base font-bold text-slate-900 whitespace-nowrap truncate">
                  Sổ Tạp Hóa
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={toggleSidebar}
              title={sidebarCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'}
              aria-label={sidebarCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'}
              className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 shrink-0 transition-colors"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          </div>

          <nav className="flex-1 p-2.5 space-y-1">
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
                  className={`relative w-full h-11 rounded-lg flex items-center text-sm font-medium transition-colors whitespace-nowrap ${
                    sidebarCollapsed
                      ? 'justify-center px-0'
                      : 'justify-between gap-2 px-3'
                  } ${
                    active
                      ? 'bg-emerald-50 text-emerald-800 font-semibold'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? 'text-emerald-600' : 'text-slate-400'
                      }`}
                    />
                    {!sidebarCollapsed && (
                      <span className="truncate">{item.label}</span>
                    )}
                  </span>
                  {!sidebarCollapsed && item.badge !== undefined && (
                    <span className="font-mono text-xs font-semibold text-amber-600 tabular-nums shrink-0">
                      {item.badge}
                    </span>
                  )}
                  {sidebarCollapsed && item.badge !== undefined && (
                    <span
                      className="w-2 h-2 rounded-full bg-amber-500 absolute top-2 right-2.5"
                      title={`${item.badge} cảnh báo`}
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div
            className={`border-t border-slate-200 space-y-3 ${
              sidebarCollapsed ? 'p-2.5' : 'p-4'
            }`}
          >
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {activeStore.storeName}
                </div>
                <div className="text-xs text-slate-500 truncate">
                  {cashierName}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={() => signOutAccount()}
              title={sidebarCollapsed ? 'Đăng xuất' : undefined}
              aria-label="Đăng xuất"
              className={`w-full h-9 inline-flex items-center justify-center gap-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors whitespace-nowrap ${
                sidebarCollapsed ? 'px-0' : 'px-3'
              }`}
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              {!sidebarCollapsed && <span>Đăng xuất</span>}
            </button>
          </div>
        </aside>

        {/* Mobile Drawer Navigation */}
        {mobileNavOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div
              className="fixed inset-0 bg-slate-900/40"
              onClick={() => setMobileNavOpen(false)}
            />
            <aside className="relative w-72 max-w-[85vw] bg-white h-full flex flex-col border-r border-slate-200">
              <div className="h-16 px-4 border-b border-slate-200 flex items-center justify-between">
                <span className="text-base font-bold text-slate-900">
                  Sổ Tạp Hóa
                </span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  className="p-1.5 text-slate-500"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="flex-1 p-3 space-y-1">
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
                      className={`w-full h-11 px-3.5 rounded-lg flex items-center justify-between gap-2 text-sm font-medium ${
                        active
                          ? 'bg-emerald-50 text-emerald-800 font-semibold'
                          : 'text-slate-600'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <Icon className="w-4 h-4" />
                        {item.label}
                      </span>
                      {item.badge !== undefined && (
                        <span className="font-mono text-xs font-semibold text-amber-600 tabular-nums">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
              <div className="p-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => signOutAccount()}
                  className="w-full h-10 px-3 inline-flex items-center justify-center gap-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg"
                >
                  <LogOut className="w-4 h-4" />
                  Đăng xuất
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Main Content Viewport */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
                aria-label="Mở danh mục"
              >
                <Menu className="w-5 h-5" />
              </button>
              <h1 className="text-lg font-bold text-slate-900 truncate">
                {activeTitle}
              </h1>
              <span className="hidden sm:inline text-xs text-slate-400">·</span>
              <span className="hidden sm:inline text-xs text-slate-500 truncate">
                {activeStore.storeName}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {invoices.length > 0 && activeTab === 'pos' && (
                <button
                  type="button"
                  onClick={() => handlePreviewAndPrint(invoices[0], false)}
                  className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5 text-slate-500" />
                  Hóa đơn gần nhất
                </button>
              )}
              {activeTab !== 'pos' && (
                <button
                  type="button"
                  onClick={() => setActiveTab('pos')}
                  className="h-9 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap"
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  Quầy bán hàng
                </button>
              )}
            </div>
          </header>

          <main className="flex-1 p-4 lg:p-6 max-w-[1600px] w-full mx-auto">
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
