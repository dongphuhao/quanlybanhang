function tlv(tag: string, value: string): string {
  const len = String(value.length).padStart(2, '0');
  return `${tag}${len}${value}`;
}

function crc16CcittFalse(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function stripDiacriticsAscii(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface VietQrParams {
  bankBin?: string;
  bankAccount?: string;
  amount?: number;
  purpose?: string;
  customQrText?: string;
}

export function buildTransferQrPayload({
  bankBin,
  bankAccount,
  amount = 0,
  purpose = '',
  customQrText,
}: VietQrParams): string | null {
  const custom = customQrText?.trim();
  if (custom) {
    return custom;
  }

  const cleanBin = (bankBin ?? '').replace(/\D/g, '').trim();
  const cleanAccount = (bankAccount ?? '').replace(/\s+/g, '').trim();
  if (!cleanBin || !cleanAccount) {
    return null;
  }

  const cleanAmount = Math.max(0, Math.round(amount));
  const initiationMethod = cleanAmount > 0 ? '12' : '11';

  const beneficiary = tlv('00', cleanBin) + tlv('01', cleanAccount);
  const merchantAccountInfo =
    tlv('00', 'A000000727') +
    tlv('01', beneficiary) +
    tlv('02', 'QRIBFTTA');

  let payload = '';
  payload += tlv('00', '01');
  payload += tlv('01', initiationMethod);
  payload += tlv('38', merchantAccountInfo);
  payload += tlv('53', '704');
  if (cleanAmount > 0) {
    payload += tlv('54', String(cleanAmount));
  }
  payload += tlv('58', 'VN');

  const cleanPurpose = stripDiacriticsAscii(purpose).slice(0, 50);
  if (cleanPurpose) {
    payload += tlv('62', tlv('08', cleanPurpose));
  }

  const withCrcPrefix = `${payload}6304`;
  const crc = crc16CcittFalse(withCrcPrefix);
  return `${withCrcPrefix}${crc}`;
}
