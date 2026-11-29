import type { ExtractedInvoice } from './types';

export function normalizeIban(iban: string): string {
  return (iban || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

export function formatIban(iban: string): string {
  const clean = normalizeIban(iban);
  return clean.replace(/(.{4})/g, '$1 ').trim();
}

/**
 * Vérifie si un IBAN est conforme (Modulo 97 ISO 13616) et détecte les QR-IBAN suisses (IID 30000-31999).
 */
export function validateIban(rawIban: string): {
  valid: boolean;
  isQrIban: boolean;
  normalized: string;
  error?: string;
} {
  const iban = normalizeIban(rawIban);
  if (!iban) {
    return { valid: false, isQrIban: false, normalized: '', error: 'IBAN manquant' };
  }

  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) {
    return { valid: false, isQrIban: false, normalized: iban, error: 'Format IBAN invalide' };
  }

  if ((iban.startsWith('CH') || iban.startsWith('LI')) && iban.length !== 21) {
    return {
      valid: false,
      isQrIban: false,
      normalized: iban,
      error: `Un IBAN ${iban.slice(0, 2)} doit comporter exactement 21 caractères`,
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
      error: 'Somme de contrôle IBAN (Modulo 97) invalide',
    };
  }

  let isQrIban = false;
  if (iban.startsWith('CH') || iban.startsWith('LI')) {
    const iidStr = iban.slice(4, 9);
    if (/^\d{5}$/.test(iidStr)) {
      const iid = Number(iidStr);
      isQrIban = iid >= 30000 && iid <= 31999;
    }
  }

  return { valid: true, isQrIban, normalized: iban };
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
  const supplier = sanitizeFilenamePart(inv.supplierName, 32);
  const desc = sanitizeFilenamePart(inv.description, 36);
  const amount = Number.isFinite(inv.amount) ? inv.amount.toFixed(2) : '0.00';
  const ccy = sanitizeFilenamePart(inv.currency || 'CHF', 5);
  return `${supplier}_${desc}_${amount}_${ccy}.pdf`;
}

export function getInvoiceValidationErrors(inv: ExtractedInvoice): string[] {
  const errors: string[] = [];
  if (!inv.supplierName.trim()) errors.push('Nom du fournisseur requis');
  if (!inv.debitAccount.trim()) errors.push('Compte débit MCH2 requis');
  if (!inv.creditAccount.trim()) errors.push('Compte crédit requis');
  if (!inv.cresusLabel.trim()) errors.push('Libellé Crésus requis');
  if (!Number.isFinite(inv.amount) || inv.amount <= 0) errors.push('Montant positif requis');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inv.invoiceDate)) errors.push('Date de facture invalide');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inv.executionDate)) errors.push("Date d'exécution OPAE invalide");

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

  if (inv.referenceType === 'QRR') {
    const qrrCheck = validateQrReference(inv.paymentReference);
    if (!qrrCheck.valid) errors.push(qrrCheck.error || 'Référence QR invalide');
  } else if (inv.referenceType === 'SCOR') {
    const scorCheck = validateScorReference(inv.paymentReference);
    if (!scorCheck.valid) errors.push(scorCheck.error || 'Référence SCOR invalide');
  }

  if (inv.pageStart < 1 || inv.pageEnd < inv.pageStart) {
    errors.push('Plage de pages PDF invalide');
  }

  return errors;
}
