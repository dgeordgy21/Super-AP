import { normalizeIban, normalizeQrReference, validateIban } from './swissValidation';
import type { PaymentReferenceType } from './types';

export interface SwissQrBillData {
  iban: string;
  isQrIban: boolean;
  creditorName: string;
  creditorStreet: string;
  creditorPostalCode: string;
  creditorCity: string;
  amount: number | null;
  currency: 'CHF' | 'EUR';
  referenceType: PaymentReferenceType;
  paymentReference: string;
  unstructuredMessage: string;
}

/**
 * Analyse la charge utile d'un QR-code suisse (norme SIX Swiss Payment Code SPC 0200).
 * Retourne null si le QR-code n'est pas une QR-facture suisse.
 */
export function parseSwissQrCodePayload(rawPayload: string): SwissQrBillData | null {
  if (!rawPayload) return null;
  const lines = rawPayload.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  if (lines.length < 28) return null;
  if (lines[0].trim() !== 'SPC') return null;
  if (!lines[1].trim().startsWith('02')) return null;

  const rawIban = normalizeIban(lines[3] || '');
  const ibanCheck = validateIban(rawIban);
  const addressType = (lines[4] || '').trim().toUpperCase();
  const creditorName = (lines[5] || '').trim();
  const line6 = (lines[6] || '').trim();
  const line7 = (lines[7] || '').trim();
  const line8 = (lines[8] || '').trim();
  const line9 = (lines[9] || '').trim();

  let creditorStreet = '';
  let creditorPostalCode = '';
  let creditorCity = '';

  if (addressType === 'S') {
    creditorStreet = [line6, line7].filter(Boolean).join(' ').trim();
    creditorPostalCode = line8;
    creditorCity = line9;
  } else {
    // Type 'K' (adresse combinée) : ligne 6 = rue/no, ligne 7 = NPA + localité
    creditorStreet = line6;
    const npaCity = /^(\d{4,5})\s+(.+)$/.exec(line7);
    if (npaCity) {
      creditorPostalCode = npaCity[1].trim();
      creditorCity = npaCity[2].trim();
    } else {
      creditorCity = line7;
    }
  }

  const rawAmount = (lines[18] || '').trim().replace(',', '.');
  const parsedAmount = rawAmount ? Number(rawAmount) : NaN;
  const amount = Number.isFinite(parsedAmount) && parsedAmount > 0 ? Number(parsedAmount.toFixed(2)) : null;

  const rawCurrency = (lines[19] || 'CHF').trim().toUpperCase();
  const currency: 'CHF' | 'EUR' = rawCurrency === 'EUR' ? 'EUR' : 'CHF';

  const rawRefType = (lines[27] || 'NON').trim().toUpperCase();
  let referenceType: PaymentReferenceType = 'NON';
  if (rawRefType === 'QRR' || rawRefType === 'SCOR' || rawRefType === 'NON') {
    referenceType = rawRefType;
  } else if (ibanCheck.isQrIban) {
    referenceType = 'QRR';
  }

  const rawRef = (lines[28] || '').trim();
  const paymentReference =
    referenceType === 'QRR'
      ? normalizeQrReference(rawRef)
      : referenceType === 'SCOR'
        ? rawRef.replace(/\s+/g, '').toUpperCase()
        : (lines[29] || '').trim();

  const unstructuredMessage = (lines[29] || '').trim();

  return {
    iban: ibanCheck.valid ? ibanCheck.normalized : rawIban,
    isQrIban: ibanCheck.isQrIban,
    creditorName,
    creditorStreet,
    creditorPostalCode,
    creditorCity,
    amount,
    currency,
    referenceType,
    paymentReference,
    unstructuredMessage,
  };
}

export function formatSwissQrAsText(qr: SwissQrBillData): string {
  const lines = [
    '=== QR-FACTURE SUISSE DECODEE ===',
    `Payable à : ${qr.creditorName}`,
    qr.creditorStreet ? `Rue : ${qr.creditorStreet}` : '',
    qr.creditorPostalCode || qr.creditorCity
      ? `NPA Localité : ${qr.creditorPostalCode} ${qr.creditorCity}`.trim()
      : '',
    `IBAN : ${qr.iban}`,
    `Type référence : ${qr.referenceType}`,
    qr.paymentReference ? `Référence : ${qr.paymentReference}` : '',
    qr.amount !== null ? `Montant : ${qr.currency} ${qr.amount.toFixed(2)}` : '',
    qr.unstructuredMessage ? `Communication : ${qr.unstructuredMessage}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}
