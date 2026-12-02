import type { CommuneSettings, ExtractedInvoice } from './types';

export function normalizeIban(iban: string): string {
  return (iban || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

export function formatIban(iban: string): string {
  const clean = normalizeIban(iban);
  return clean.replace(/(.{4})/g, '$1 ').trim();
}

export function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return false;
  const [yStr, mStr, dStr] = dateStr.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Vérifie si un IBAN est conforme (Modulo 97 ISO 13616) et détecte les QR-IBAN suisses (IID 30000-31999).
 */
export function validateIban(rawIban: string): {
  valid: boolean;
  isQrIban: boolean;
  normalized: string;
  countryCode: string;
  error?: string;
} {
  const iban = normalizeIban(rawIban);
  if (!iban) {
    return { valid: false, isQrIban: false, normalized: '', countryCode: 'CH', error: 'IBAN manquant' };
  }

  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) {
    return {
      valid: false,
      isQrIban: false,
      normalized: iban,
      countryCode: iban.slice(0, 2) || 'CH',
      error: 'Format IBAN invalide',
    };
  }

  const countryCode = iban.slice(0, 2);
  if ((countryCode === 'CH' || countryCode === 'LI') && iban.length !== 21) {
    return {
      valid: false,
      isQrIban: false,
      normalized: iban,
      countryCode,
      error: `Un IBAN ${countryCode} doit comporter exactement 21 caractères`,
    };
  }

  // ISO 13616 Mod-97 check
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let numeric = '';
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) {
      numeric += String(code - 55);
    } else {
      numeric += ch;
    }
  }

  let remainder = 0;
  for (let i = 0; i < numeric.length; i++) {
    remainder = (remainder * 10 + Number(numeric[i])) % 97;
  }

  if (remainder !== 1) {
    return {
      valid: false,
      isQrIban: false,
      normalized: iban,
      countryCode,
      error: 'Somme de contrôle IBAN (Modulo 97) invalide',
    };
  }

  let isQrIban = false;
  if (countryCode === 'CH' || countryCode === 'LI') {
    const iidStr = iban.slice(4, 9);
    if (/^\d{5}$/.test(iidStr)) {
      const iid = Number(iidStr);
      isQrIban = iid >= 30000 && iid <= 31999;
    }
  }

  return { valid: true, isQrIban, normalized: iban, countryCode };
}

// Table standard Modulo 10 récursif (Swiss QR-Reference / BVR)
const MOD10_TABLE = [0, 9, 4, 6, 8, 2, 7, 1, 3, 5];

export function computeMod10CheckDigit(digitsWithoutCheck: string): number {
  let carry = 0;
  for (let i = 0; i < digitsWithoutCheck.length; i++) {
    const d = Number(digitsWithoutCheck[i]);
    carry = MOD10_TABLE[(carry + d) % 10];
  }
  return (10 - carry) % 10;
}

export function normalizeQrReference(ref: string): string {
  return (ref || '').replace(/\s+/g, '');
}

export function formatQrReference(ref: string): string {
  const clean = normalizeQrReference(ref);
  if (clean.length !== 27) return clean;
  // Format suisse standard: 2 + 5 + 5 + 5 + 5 + 5
  return `${clean.slice(0, 2)} ${clean.slice(2, 7)} ${clean.slice(7, 12)} ${clean.slice(12, 17)} ${clean.slice(17, 22)} ${clean.slice(22, 27)}`;
}

export function validateQrReference(rawRef: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const ref = normalizeQrReference(rawRef);
  if (!ref) {
    return { valid: false, normalized: '', error: 'Référence QR manquante (obligatoire avec QR-IBAN)' };
  }
  if (!/^\d{27}$/.test(ref)) {
    return {
      valid: false,
      normalized: ref,
      error: `La référence QR (QRR) doit contenir exactement 27 chiffres (${ref.length} saisis)`,
    };
  }
  const expected = computeMod10CheckDigit(ref.slice(0, 26));
  const actual = Number(ref[26]);
  if (expected !== actual) {
    return {
      valid: false,
      normalized: ref,
      error: `Chiffre de contrôle Modulo 10 invalide (attendu ${expected}, reçu ${actual})`,
    };
  }
  return { valid: true, normalized: ref };
}

export function validateScorReference(rawRef: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const ref = (rawRef || '').replace(/\s+/g, '').toUpperCase();
  if (!ref) {
    return { valid: false, normalized: '', error: 'Référence créancier SCOR manquante' };
  }
  if (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(ref)) {
    return {
      valid: false,
      normalized: ref,
      error: 'Format SCOR invalide (doit commencer par RF suivis de 2 chiffres)',
    };
  }
  const rearranged = ref.slice(4) + ref.slice(0, 4);
  let numeric = '';
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    numeric += code >= 65 && code <= 90 ? String(code - 55) : ch;
  }
  let remainder = 0;
  for (let i = 0; i < numeric.length; i++) {
    remainder = (remainder * 10 + Number(numeric[i])) % 97;
  }
  if (remainder !== 1) {
    return { valid: false, normalized: ref, error: 'Somme de contrôle SCOR (ISO 11649) invalide' };
  }
  return { valid: true, normalized: ref };
}

/**
 * Calcule les empreintes de détection des doublons sans stocker les PDF.
 */
export function computeInvoiceFingerprints(input: {
  supplierIban: string;
  invoiceNumber: string;
  paymentReference: string;
  referenceType: string;
  amount: number;
  invoiceDate: string;
  supplierName: string;
}): { exactKey: string; secondaryKey: string } {
  const iban = normalizeIban(input.supplierIban);
  const invNum = (input.invoiceNumber || '').trim().toUpperCase().replace(/\s+/g, '');
  const ref = (input.paymentReference || '').trim().toUpperCase().replace(/\s+/g, '');
  const amountCents = Math.round((Number(input.amount) || 0) * 100);
  const supplierNorm = (input.supplierName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  // Empreinte exacte : QRR unique si QRR valide, sinon IBAN + N° Facture + Montant
  const exactKey =
    input.referenceType === 'QRR' && ref.length === 27
      ? `QRR:${iban}:${ref}:${amountCents}`
      : `INV:${iban}:${invNum || input.invoiceDate}:${amountCents}`;

  // Empreinte secondaire : Fournisseur normalisé + Montant + Date facture (attrape les saisies sans n° de facture)
  const secondaryKey = `SUP:${supplierNorm.slice(0, 24)}:${amountCents}:${(input.invoiceDate || '').trim()}`;

  return { exactKey, secondaryKey };
}

export function sanitizeFilenamePart(raw: string, maxLen = 40): string {
  const cleaned = (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'Inconnu').slice(0, maxLen);
}

export function buildInvoicePdfFilename(inv: {
  supplierName: string;
  description: string;
  amount: number;
  currency: string;
}): string {
  const amount = Number.isFinite(inv.amount) ? inv.amount.toFixed(2) : '0.00';
  const ccy = sanitizeFilenamePart(inv.currency || 'CHF', 5);
  const descRaw = (inv.description || '').trim();
  const supplierTokens = (inv.supplierName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  const descNorm = descRaw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const alreadyHasAmount = descNorm.includes(amount);
  const alreadyHasSupplier =
    supplierTokens.length > 0 && descNorm.includes(supplierTokens[0]);

  if (alreadyHasAmount && alreadyHasSupplier) {
    const baseWithoutTrailingAmount = descRaw
      .replace(new RegExp(`\\s*(?:${ccy}|CHF|EUR)?\\s*${amount.replace('.', '[.,]')}\\s*$`, 'i'), '')
      .trim();
    const safeBase = sanitizeFilenamePart(baseWithoutTrailingAmount || descRaw, 88);
    return `${safeBase}_${ccy}_${amount}.pdf`;
  }

  const supplier = sanitizeFilenamePart(inv.supplierName, 32);
  const desc = sanitizeFilenamePart(descRaw, 48);
  return `${supplier}_${desc}_${amount}_${ccy}.pdf`;
}

/**
 * Vérification stricte complète avant validation d'une facture (Crésus MCH2 + OPAE SPS 2026 + anti-doublon).
 */
export function getInvoiceValidationErrors(inv: ExtractedInvoice): string[] {
  const errors: string[] = [];

  if (inv.status === 'duplicate_blocked') {
    errors.push(
      'Doublon bloquant non résolu : cliquez sur « Forcer le traitement » ou « Exclure » avant de valider.',
    );
  }

  const supplierName = (inv.supplierName || '').trim();
  if (!supplierName) {
    errors.push('Nom du fournisseur (bénéficiaire OPAE) requis');
  } else if (supplierName.length > 70) {
    errors.push('Le nom du fournisseur dépasse 70 caractères (limite OPAE pain.001)');
  }

  if (!(inv.invoiceNumber || '').trim()) {
    errors.push('Numéro de pièce / facture requis pour l’écriture Crésus');
  }

  const debit = (inv.debitAccount || '').trim();
  const credit = (inv.creditAccount || '').trim();
  if (!debit) errors.push('Compte débit MCH2 requis');
  if (!credit) errors.push('Compte crédit MCH2 requis');
  if (debit && credit && debit === credit) {
    errors.push('Le compte débit et le compte crédit ne peuvent pas être identiques');
  }

  if (!(inv.cresusLabel || '').trim()) errors.push('Libellé d’écriture Crésus requis');

  if (!Number.isFinite(inv.amount) || inv.amount <= 0) {
    errors.push('Montant positif requis');
  } else if (Math.abs(inv.amount * 100 - Math.round(inv.amount * 100)) > 0.001) {
    errors.push('Le montant ne peut comporter au maximum que 2 décimales');
  }

  if (!isValidCalendarDate(inv.invoiceDate)) {
    errors.push('Date comptable invalide');
  }
  if (!isValidCalendarDate(inv.executionDate)) {
    errors.push("Date d'exécution OPAE invalide");
  }
  if (
    isValidCalendarDate(inv.invoiceDate) &&
    isValidCalendarDate(inv.executionDate) &&
    inv.invoiceDate !== inv.executionDate
  ) {
    errors.push('La date comptable doit correspondre à la date de paiement OPAE');
  }

  const ibanCheck = validateIban(inv.supplierIban);
  if (!ibanCheck.valid) {
    errors.push(ibanCheck.error || 'IBAN bénéficiaire invalide');
  } else {
    if (ibanCheck.isQrIban && inv.referenceType !== 'QRR') {
      errors.push('Un QR-IBAN exige obligatoirement une référence QR (type QRR)');
    }
    if (!ibanCheck.isQrIban && inv.referenceType === 'QRR') {
      errors.push('Une référence QRR ne peut être utilisée qu’avec un QR-IBAN (IID 30000–31999)');
    }
  }

  // Règles d'adresse structurée SPS 2026 (pain.001.001.09.ch.03)
  const city = (inv.supplierCity || '').trim();
  const postalCode = (inv.supplierPostalCode || '').trim();
  const street = (inv.supplierStreet || '').trim();
  if (!city) {
    errors.push('Localité du bénéficiaire obligatoire (balise <TwnNm> exigée par OPAE SPS 2026)');
  } else if (city.length > 35) {
    errors.push('La localité du bénéficiaire dépasse 35 caractères');
  }

  if (!postalCode) {
    errors.push('NPA / code postal du bénéficiaire obligatoire pour l’adresse structurée OPAE');
  } else if (
    (ibanCheck.countryCode === 'CH' || ibanCheck.countryCode === 'LI') &&
    !/^\d{4}$/.test(postalCode)
  ) {
    errors.push(`Un NPA suisse/liechtensteinois doit contenir 4 chiffres (reçu : "${postalCode}")`);
  }

  if (street.length > 70) {
    errors.push('La rue du bénéficiaire dépasse 70 caractères');
  }

  if (inv.referenceType === 'QRR') {
    const qrrCheck = validateQrReference(inv.paymentReference);
    if (!qrrCheck.valid) errors.push(qrrCheck.error || 'Référence QR invalide');
  } else if (inv.referenceType === 'SCOR') {
    const scorCheck = validateScorReference(inv.paymentReference);
    if (!scorCheck.valid) errors.push(scorCheck.error || 'Référence SCOR invalide');
  } else if ((inv.paymentReference || '').trim().length > 140) {
    errors.push('La communication libre (Ustrd) dépasse 140 caractères');
  }

  if (inv.pageStart < 1 || inv.pageEnd < inv.pageStart) {
    errors.push('Plage de pages PDF invalide');
  }

  return errors;
}

/**
 * Vérifie la conformité SPS 2026 des coordonnées bancaires et postales de la commune débitrice.
 */
export function validateDebtorSettingsForOpae(settings: CommuneSettings): string[] {
  const errors: string[] = [];
  if (!(settings.communeName || '').trim()) {
    errors.push('Nom officiel de la commune requis (Paramètres)');
  }
  if (!(settings.city || '').trim()) {
    errors.push('Localité de la commune obligatoire pour OPAE SPS 2026 (<TwnNm>)');
  }
  const ibanCheck = validateIban(settings.iban);
  if (!ibanCheck.valid) {
    errors.push(`IBAN débiteur communal invalide : ${ibanCheck.error}`);
  } else if (
    (ibanCheck.countryCode === 'CH' || ibanCheck.countryCode === 'LI') &&
    !/^\d{4}$/.test((settings.postalCode || '').trim())
  ) {
    errors.push('NPA communal à 4 chiffres obligatoire pour OPAE SPS 2026');
  }
  const bic = (settings.bic || '').trim().toUpperCase();
  if (!/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)) {
    errors.push('BIC/SWIFT PostFinance invalide (8 ou 11 caractères requis)');
  }
  return errors;
}
