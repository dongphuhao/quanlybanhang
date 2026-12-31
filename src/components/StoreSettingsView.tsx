import { useEffect, useMemo, useState } from 'react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { Check, PackageCheck, Save } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { FIELD_LIMITS, StoreSettings, VIETNAM_BANKS } from '../types';
import { clampText } from '../utils/format';
import { buildTransferQrPayload } from '../utils/vietqr';
import { QrCodeSvg } from './QrCodeSvg';

interface StoreSettingsViewProps {
  storeId: string;
  store: StoreSettings;
  onSeedSample: () => Promise<void>;
  seeding: boolean;
}

export function StoreSettingsView({
  storeId,
  store,
  onSeedSample,
  seeding,
}: StoreSettingsViewProps) {
  const [storeName, setStoreName] = useState(store.storeName);
  const [address, setAddress] = useState(store.address);
  const [phone, setPhone] = useState(store.phone);
  const [receiptFooter, setReceiptFooter] = useState(store.receiptFooter);
  const [autoPrint, setAutoPrint] = useState(store.autoPrint);

  const [bankBin, setBankBin] = useState(store.bankBin ?? '');
  const [bankName, setBankName] = useState(store.bankName ?? '');
  const [bankAccount, setBankAccount] = useState(store.bankAccount ?? '');
  const [bankAccountName, setBankAccountName] = useState(
    store.bankAccountName ?? ''
  );
  const [customQrText, setCustomQrText] = useState(store.customQrText ?? '');

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setStoreName(store.storeName);
    setAddress(store.address);
    setPhone(store.phone);
    setReceiptFooter(store.receiptFooter);
    setAutoPrint(store.autoPrint);
    setBankBin(store.bankBin ?? '');
    setBankName(store.bankName ?? '');
    setBankAccount(store.bankAccount ?? '');
    setBankAccountName(store.bankAccountName ?? '');
    setCustomQrText(store.customQrText ?? '');
  }, [store]);

  const previewQrPayload = useMemo(
    () =>
      buildTransferQrPayload({
        bankBin,
        bankAccount,
        amount: 50000,
        purpose: 'Thanh toan tap hoa',
        customQrText,
      }),
    [bankBin, bankAccount, customQrText]
  );

  const handleBankSelect = (selectedBin: string) => {
    setBankBin(selectedBin);
    const found = VIETNAM_BANKS.find((b) => b.bin === selectedBin);
    if (found) {
      setBankName(found.shortName);
    } else if (!selectedBin) {
      setBankName('');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const cleanName = clampText(
      storeName || 'Cửa Hàng Tạp Hóa',
      FIELD_LIMITS.STORE_NAME_MAX
    );
    const cleanAddress = clampText(address, FIELD_LIMITS.ADDRESS_MAX);
    const cleanPhone = clampText(phone, FIELD_LIMITS.PHONE_MAX);
    const cleanFooter = clampText(
      receiptFooter,
      FIELD_LIMITS.RECEIPT_FOOTER_MAX
    );

    setSaving(true);
    setSavedNotice(false);
    const path = `stores/${storeId}`;
    try {
      await updateDoc(doc(db, 'stores', storeId), {
        storeName: cleanName,
        address: cleanAddress,
        phone: cleanPhone,
        receiptFooter: cleanFooter,
        autoPrint,
        bankBin: clampText(bankBin, FIELD_LIMITS.BANK_BIN_MAX),
        bankName: clampText(bankName, FIELD_LIMITS.BANK_NAME_MAX),
        bankAccount: clampText(
          bankAccount.replace(/\s+/g, ''),
          FIELD_LIMITS.BANK_ACCOUNT_MAX
        ),
        bankAccountName: clampText(
          bankAccountName.toUpperCase(),
          FIELD_LIMITS.BANK_ACCOUNT_NAME_MAX
        ),
        customQrText: clampText(customQrText, FIELD_LIMITS.CUSTOM_QR_MAX),
        updatedAt: serverTimestamp(),
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <form
        onSubmit={handleSave}
        className="bg-white border border-slate-200 rounded-xl p-6 space-y-6"
      >
        <div className="space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Thông tin cửa hàng &amp; Mẫu hóa đơn in
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Thông tin này hiển thị ở đầu hóa đơn bán lẻ khổ 80mm và đầu trang các báo cáo A4.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Tên cửa hàng tạp hóa
            </label>
            <input
              type="text"
              required
              maxLength={FIELD_LIMITS.STORE_NAME_MAX}
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Số điện thoại
              </label>
              <input
                type="text"
                maxLength={FIELD_LIMITS.PHONE_MAX}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full h-10 px-3 font-mono text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Địa chỉ cửa hàng
              </label>
              <input
                type="text"
                maxLength={FIELD_LIMITS.ADDRESS_MAX}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Lời cảm ơn cuối hóa đơn
            </label>
            <input
              type="text"
              maxLength={FIELD_LIMITS.RECEIPT_FOOTER_MAX}
              value={receiptFooter}
              onChange={(e) => setReceiptFooter(e.target.value)}
              className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
            />
          </div>

          <label className="flex items-center gap-3 pt-1 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoPrint}
              onChange={(e) => setAutoPrint(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
            />
            <div>
              <div className="text-sm font-medium text-slate-900">
                Mặc định tự động mở hộp thoại in sau khi thanh toán
              </div>
              <div className="text-xs text-slate-500">
                Hỗ trợ máy in hóa đơn nhiệt USB / LAN khổ 80mm hoặc 58mm.
              </div>
            </div>
          </label>
        </div>

        {/* Bank Account & VietQR Setup */}
        <div className="pt-6 border-t border-slate-200 space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Tài khoản ngân hàng &amp; Mã QR chuyển khoản (VietQR)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Hệ thống tự động tạo mã QR chuẩn VietQR kèm đúng số tiền cần thanh toán tại quầy và trên hóa đơn in.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
            <div className="md:col-span-8 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Ngân hàng thụ hưởng
                  </label>
                  <select
                    value={bankBin}
                    onChange={(e) => handleBankSelect(e.target.value)}
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  >
                    <option value="">-- Chọn ngân hàng --</option>
                    {VIETNAM_BANKS.map((bank) => (
                      <option key={bank.bin} value={bank.bin}>
                        {bank.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Số tài khoản
                  </label>
                  <input
                    type="text"
                    maxLength={FIELD_LIMITS.BANK_ACCOUNT_MAX}
                    value={bankAccount}
                    onChange={(e) => setBankAccount(e.target.value)}
                    placeholder="Ví dụ: 0123456789"
                    className="w-full h-10 px-3 font-mono text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Tên chủ tài khoản (không dấu)
                </label>
                <input
                  type="text"
                  maxLength={FIELD_LIMITS.BANK_ACCOUNT_NAME_MAX}
                  value={bankAccountName}
                  onChange={(e) => setBankAccountName(e.target.value)}
                  placeholder="NGUYEN VAN A"
                  className="w-full h-10 px-3 text-sm uppercase border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hoặc dán chuỗi lệnh QR tĩnh tùy chỉnh (không bắt buộc)
                </label>
                <input
                  type="text"
                  maxLength={FIELD_LIMITS.CUSTOM_QR_MAX}
                  value={customQrText}
                  onChange={(e) => setCustomQrText(e.target.value)}
                  placeholder="Nếu nhập chuỗi QR riêng, hệ thống sẽ ưu tiên tạo QR từ chuỗi này"
                  className="w-full h-10 px-3 font-mono text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                />
              </div>
            </div>

            <div className="md:col-span-4 bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col items-center justify-center text-center space-y-2 min-h-[190px]">
              {previewQrPayload ? (
                <>
                  <div className="bg-white p-2 rounded-lg border border-slate-200">
                    <QrCodeSvg value={previewQrPayload} size={124} />
                  </div>
                  <div className="text-[11px] font-medium text-slate-700">
                    Mẫu QR thử (50.000 ₫)
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">
                    {bankName} {bankAccount}
                  </div>
                </>
              ) : (
                <div className="text-xs text-slate-400 px-2">
                  Chọn ngân hàng và nhập số tài khoản để xem trước mã QR chuyển tiền.
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-4">
          {savedNotice ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
              <Check className="w-4 h-4" />
              Đã lưu cấu hình cửa hàng &amp; ngân hàng
            </span>
          ) : (
            <span />
          )}

          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Đang lưu...' : 'Lưu cài đặt'}
          </button>
        </div>
      </form>

      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-slate-900">
            Dữ liệu hàng hóa tạp hóa mẫu
          </h3>
          <p className="text-xs text-slate-500">
            Nạp 10 mặt hàng thiết yếu có sẵn giá lẻ và giá thùng để thử tính tiền nhanh.
          </p>
        </div>
        <button
          type="button"
          onClick={onSeedSample}
          disabled={store.seeded || seeding}
          className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
        >
          <PackageCheck className="w-4 h-4 text-emerald-600" />
          {store.seeded
            ? 'Đã nạp dữ liệu mẫu'
            : seeding
            ? 'Đang nạp...'
            : 'Nạp 10 mặt hàng mẫu'}
        </button>
      </div>
    </div>
  );
}
