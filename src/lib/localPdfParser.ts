import { buildCresusAccountingLabel } from './labelBuilder';
import { resolveMch2DebitAccount } from './mch2Matcher';
import {
  normalizeIban,
  normalizeQrReference,
  validateIban,
  validateQrReference,
  validateScorReference,
} from './swissValidation';
import type { SwissQrBillData } from './swissQrParser';
import type {
  CommuneSettings,
  ExtractedInvoice,
  Mch2Account,
  PaymentReferenceType,
  ProcessedInvoiceRecord,
} from './types';

export interface PageText {
  pageNumber: number;
  text: string;
  qrData?: SwissQrBillData | null;
  ocrUsed?: boolean;
}

function parseSwissDateToIso(raw: string): string | null {
  const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(raw);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const month = Number(mm);
  const day = Number(dd);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${yyyy}-${mm}-${dd}`;
}

function extractAllDatesIso(text: string): string[] {
  const matches = text.matchAll(/\b(\d{2}\.\d{2}\.\d{4})\b/g);
  const dates: string[] = [];
  for (const m of matches) {
    const iso = parseSwissDateToIso(m[1]);
    if (iso) dates.push(iso);
  }
  return dates;
}

export function extractValidIbanFromText(text: string): {
  iban: string;
  isQrIban: boolean;
} | null {
  // Chercher des motifs CH/LI avec ou sans espaces
  const regex = /\b(?:CH|LI)\s*\d{2}(?:\s*[A-Z0-9]{4}){4}\s*[A-Z0-9]\b|\b(?:CH|LI)[A-Z0-9]{19}\b/gi;
  const matches = text.match(regex) || [];
  for (const m of matches) {
    const check = validateIban(m);
    if (check.valid) {
      return { iban: check.normalized, isQrIban: check.isQrIban };
    }
  }
  return null;
}

export function extractPaymentReferenceFromText(
  text: string,
  isQrIban: boolean,
): { referenceType: PaymentReferenceType; paymentReference: string } {
  // 1. Chercher QRR 27 chiffres (avec ou sans espaces)
  const qrrRegex = /\b\d{2}(?:\s*\d{5}){5}\b|\b\d{27}\b/g;
  const qrrMatches = text.match(qrrRegex) || [];
  for (const candidate of qrrMatches) {
    const check = validateQrReference(candidate);
    if (check.valid) {
      return { referenceType: 'QRR', paymentReference: check.normalized };
    }
  }

  // 2. Chercher SCOR (RF..)
  const scorRegex = /\bRF\d{2}(?:\s*[A-Z0-9]{1,4}){1,6}\b/gi;
  const scorMatches = text.match(scorRegex) || [];
  for (const candidate of scorMatches) {
    const check = validateScorReference(candidate);
    if (check.valid) {
      return { referenceType: 'SCOR', paymentReference: check.normalized };
    }
  }

  // 3. Fallback communication
  if (isQrIban) {
    // Si QR-IBAN mais référence illisible, prendre la séquence de 27 chiffres la plus proche
    const raw27 = qrrMatches[0] ? normalizeQrReference(qrrMatches[0]) : '';
    return { referenceType: 'QRR', paymentReference: raw27 };
  }

  const commMatch = /(?:Communication|Motif|Objet)\s*[:\-]?\s*([^\n]{4,80})/i.exec(text);
  return {
    referenceType: 'NON',
    paymentReference: commMatch ? commMatch[1].trim() : '',
  };
}

function parseSwissAmount(raw: string): number | null {
  const cleaned = raw.replace(/['’\s]/g, '').replace(',', '.');
  const val = Number(cleaned);
  if (!Number.isFinite(val) || val <= 0) return null;
  return Number(val.toFixed(2));
}

export function extractTotalAmountFromText(text: string): { amount: number; currency: 'CHF' | 'EUR' } {
  const currency: 'CHF' | 'EUR' = /\bEUR\b/i.test(text) && !/\bCHF\b/i.test(text) ? 'EUR' : 'CHF';

  // Priorité aux lignes TOTAL / A PAYER / Montant
  const priorityPatterns = [
    /(?:TOTAL\s*(?:A\s*PAYER|FACTURE|TTC)?|MONTANT\s*(?:TOTAL|DU|DÛ)?)\s*[:\-]?\s*(?:CHF|EUR)?\s*([\d'’\s]+[.,]\d{2})/i,
    /(?:CHF|EUR)\s*([\d'’\s]{1,12}[.,]\d{2})/gi,
    /Montant\s+(?:CHF|EUR)?\s*([\d'’\s]{1,12}[.,]\d{2})/i,
  ];

  const firstMatch = priorityPatterns[0].exec(text);
  if (firstMatch) {
    const parsed = parseSwissAmount(firstMatch[1]);
    if (parsed !== null) return { amount: parsed, currency };
  }

  const candidates: number[] = [];
  for (const m of text.matchAll(priorityPatterns[1])) {
    const parsed = parseSwissAmount(m[1]);
    if (parsed !== null) candidates.push(parsed);
  }
  if (candidates.length > 0) {
    // Le total TTC ou montant QR est généralement le montant le plus élevé ou le dernier
    return { amount: Math.max(...candidates), currency };
  }

  return { amount: 0, currency };
}

function extractInvoiceNumber(text: string, fallbackIndex: number): string {
  const patterns = [
    /(?:FACTURE|RECHNUNG|INVOICE)\s*(?:N°|NO\.?|NR\.?|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-/]{2,28})/i,
    /(?:N°\s*(?:de\s*)?facture|Pièce)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-/]{2,28})/i,
  ];
  for (const p of patterns) {
    const m = p.exec(text);
    if (m) return m[1].trim();
  }
  return `F-${fallbackIndex}`;
}

function isDebtorLocation(
  line: string,
  postalCode?: string,
  debtorSettings?: { communeName?: string; postalCode?: string; city?: string },
): boolean {
  const norm = line
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (debtorSettings?.postalCode && postalCode === debtorSettings.postalCode) {
    return true;
  }
  if (debtorSettings?.city) {
    const cityToken = debtorSettings.city
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[\s-]+/)[0];
    if (cityToken && cityToken.length >= 4 && norm.includes(cityToken.slice(0, 5))) {
      return true;
    }
  }
  if (/commune\s+de\b|bourse\s+communale|administration\s+communale/i.test(norm)) {
    return true;
  }
  return false;
}

function isNoiseSupplierLine(
  line: string,
  debtorSettings?: { communeName?: string; postalCode?: string; city?: string },
): boolean {
  if (!line || line.length < 3 || line.length > 70) return true;
  if (/^[=-]{2,}/.test(line)) return true;
  if (/^(?:page|facture|suite|section|compte|payable|monnaie|montant|r[eé]c[eé]piss[eé]|r[eé]f[eé]rence|information|echeance|[eé]ch[eé]ance|date|client|destinataire|objet|total)\b/i.test(line)) {
    return true;
  }
  if (/^(?:\d+\s+)?(?:n°|no\.?|nr\.?)\s*(?:de\s*)?(?:facture|client|pi[eè]ce|tva|ide)\b/i.test(line)) {
    return true;
  }
  if (/^(?:\d+(?:er|e|ème)?\s+[eé]tage|case\s+postale|cp\s+\d)\b/i.test(line)) {
    return true;
  }
  if (/^swiss\s+(?:qr|payment)\b/i.test(line)) return true;
  if (/^(?:CH|LI)\d{2}/i.test(line.replace(/\s+/g, ''))) return true;
  if (/^\d{4}\s+/.test(line)) return true;
  if (isDebtorLocation(line, undefined, debtorSettings)) return true;
  return false;
}

function extractCreditorFromQrSlipText(
  text: string,
  debtorSettings?: { communeName?: string; postalCode?: string; city?: string },
): {
  supplierName: string;
  supplierStreet: string;
  supplierPostalCode: string;
  supplierCity: string;
} | null {
  const slipMatch = /(?:Compte\s*\/\s*Payable\s+[àa]|Payable\s+[àa])\s*:?\s*([\s\S]{10,450}?)(?=(?:R[eé]f[eé]rence|Payable\s+par|Informations?\s+suppl|Monnaie|Montant|Point\s+d'acceptation|$))/i.exec(
    text,
  );
  if (!slipMatch) return null;

  const rawLines = slipMatch[1]
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length >= 2 &&
        !/^={2,}/.test(l) &&
        !/^(?:CH|LI)\s*\d{2}/i.test(l) &&
        !/^(?:IBAN|Type\s+r[eé]f[eé]rence)\s*:/i.test(l),
    );

  if (rawLines.length === 0) return null;

  let supplierName = '';
  let supplierStreet = '';
  let supplierPostalCode = '';
  let supplierCity = '';

  for (const l of rawLines) {
    const npaCity = /^(\d{4})\s+([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9.\- ]{1,35})$/.exec(l);
    if (npaCity && !isDebtorLocation(l, npaCity[1], debtorSettings)) {
      supplierPostalCode = npaCity[1].trim();
      supplierCity = npaCity[2].trim();
      continue;
    }
    if (!supplierName && !isNoiseSupplierLine(l, debtorSettings)) {
      supplierName = l;
      continue;
    }
    if (supplierName && !supplierStreet && !npaCity && !isDebtorLocation(l, undefined, debtorSettings)) {
      supplierStreet = l;
    }
  }

  if (!supplierName) return null;
  return { supplierName, supplierStreet, supplierPostalCode, supplierCity };
}

function extractSupplierInfo(
  text: string,
  fallbackIndex: number,
  debtorSettings?: { communeName?: string; postalCode?: string; city?: string },
): {
  supplierName: string;
  supplierStreet: string;
  supplierPostalCode: string;
  supplierCity: string;
} {
  // 1. Priorité au bloc "Compte / Payable à" du bulletin QR-facture s'il est lisible par OCR
  const slipInfo = extractCreditorFromQrSlipText(text, debtorSettings);
  if (slipInfo && slipInfo.supplierName) {
    return slipInfo;
  }

  // 2. Sinon analyser les lignes utiles hors en-tête communal / numéros de facture
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 1);

  let supplierName = '';
  let supplierStreet = '';
  let supplierPostalCode = '';
  let supplierCity = '';

  const firstUseful = lines.find((l) => !isNoiseSupplierLine(l, debtorSettings));
  if (firstUseful) {
    supplierName = firstUseful
      .replace(/\s+(?:—|-)?\s*Suite\s+facture.*$/i, '')
      .trim();
  }

  // Chercher un couple NPA (4 chiffres suisses) + Localité qui n'appartient pas au débiteur
  const commaMatches = text.matchAll(
    /([^,\n]{3,50}),[ \t]*(\d{4})[ \t]+([A-Za-zÀ-ÖØ-öø-ÿ\- ]{2,35})/g,
  );
  for (const m of commaMatches) {
    const candidateStreet = m[1].trim();
    const candidateNpa = m[2].trim();
    const candidateCity = m[3].trim().split(/\s{2,}/)[0];
    if (
      !isDebtorLocation(`${candidateStreet} ${candidateCity}`, candidateNpa, debtorSettings) &&
      !/^={2,}/.test(candidateStreet)
    ) {
      supplierStreet = candidateStreet;
      supplierPostalCode = candidateNpa;
      supplierCity = candidateCity;
      break;
    }
  }

  if (!supplierPostalCode) {
    const npaMatches = text.matchAll(
      /\b(\d{4})\s+([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ\- ]{2,32})\b/g,
    );
    for (const m of npaMatches) {
      const candidateNpa = m[1].trim();
      const candidateCity = m[2].trim().split(/\s{2,}|\n/)[0].trim();
      if (!isDebtorLocation(candidateCity, candidateNpa, debtorSettings)) {
        supplierPostalCode = candidateNpa;
        supplierCity = candidateCity;
        break;
      }
    }
  }

  return {
    supplierName: supplierName || `Fournisseur ${fallbackIndex}`,
    supplierStreet,
    supplierPostalCode,
    supplierCity,
  };
}

function extractShortDescription(text: string, supplierName: string): string {
  const objMatch = /(?:Objet|Prestation|Libellé|Description)\s*[:\-]\s*([^\n]{4,75})/i.exec(text);
  if (objMatch) {
    return objMatch[1].trim().slice(0, 55);
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length >= 10 &&
        l.length <= 75 &&
        !l.toUpperCase().includes(supplierName.toUpperCase()) &&
        !/^(facture|date\s+de\s+facture|total|tva|section|compte|ch\d{2})/i.test(l),
    );

  if (lines[0]) return lines[0].slice(0, 55);
  return 'Facture fournisseur';
}

/**
 * Regroupe les pages d'un PDF multi-factures en factures distinctes selon les marqueurs
 * de QR-facture suisse, numéros de facture et pagination ("Page X / Y").
 */
export function groupPagesIntoInvoices(pages: PageText[]): Array<{
  pageStart: number;
  pageEnd: number;
  combinedText: string;
  qrData: SwissQrBillData | null;
  ocrUsed: boolean;
}> {
  if (pages.length === 0) return [];

  const groups: Array<{
    pageStart: number;
    pageEnd: number;
    combinedText: string;
    qrData: SwissQrBillData | null;
    ocrUsed: boolean;
  }> = [];
  let currentStart = pages[0].pageNumber;
  let currentTexts: string[] = [];
  let currentQr: SwissQrBillData | null = null;
  let currentOcr = false;
  let prevHadPaymentSlip = false;
  let prevInvoiceNum: string | null = null;

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const text = p.text || '';
    const hasPaymentSlip =
      Boolean(p.qrData) ||
      /Section\s+paiement|Swiss\s+QR|Payable\s+[àa]|^\s*SPC\s*$/im.test(text) ||
      Boolean(extractValidIbanFromText(text));

    const isExplicitContinuation =
      /Suite\s+facture/i.test(text) ||
      /Page\s+([2-9]|\d{2,})\s*\/\s*\d+/i.test(text);

    const invMatch = /(?:FACTURE|RECHNUNG|INVOICE)\s*(?:N°|NO\.?|NR\.?)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-/]{2,28})/i.exec(text);
    const currentInvNum = invMatch ? invMatch[1].trim().toUpperCase() : null;

    let startsNewInvoice = false;
    if (i > 0) {
      if (isExplicitContinuation && currentInvNum && currentInvNum === prevInvoiceNum) {
        startsNewInvoice = false;
      } else if (isExplicitContinuation && !prevHadPaymentSlip) {
        startsNewInvoice = false;
      } else if (prevHadPaymentSlip) {
        // Une QR-facture sur la page précédente clôture généralement la facture précédente
        startsNewInvoice = true;
      } else if (currentInvNum && prevInvoiceNum && currentInvNum !== prevInvoiceNum) {
        startsNewInvoice = true;
      }
    }

    if (startsNewInvoice && currentTexts.length > 0) {
      groups.push({
        pageStart: currentStart,
        pageEnd: pages[i - 1].pageNumber,
        combinedText: currentTexts.join('\n--- PAGE ---\n'),
        qrData: currentQr,
        ocrUsed: currentOcr,
      });
      currentStart = p.pageNumber;
      currentTexts = [text];
      currentQr = p.qrData || null;
      currentOcr = Boolean(p.ocrUsed);
    } else {
      currentTexts.push(text);
      if (p.qrData) currentQr = p.qrData;
      if (p.ocrUsed) currentOcr = true;
    }

    prevHadPaymentSlip = hasPaymentSlip;
    if (currentInvNum) prevInvoiceNum = currentInvNum;
  }

  if (currentTexts.length > 0) {
    groups.push({
      pageStart: currentStart,
      pageEnd: pages[pages.length - 1].pageNumber,
      combinedText: currentTexts.join('\n--- PAGE ---\n'),
      qrData: currentQr,
      ocrUsed: currentOcr,
    });
  }

  return groups;
}

/**
 * Extraction 100 % locale et déterministe depuis les textes de pages PDF (sans appel cloud ni modèle IA).
 */
export function parseInvoicesFromPageTexts(params: {
  pages: PageText[];
  settings: CommuneSettings;
  mch2Accounts: Mch2Account[];
  supplierRules: Array<{
    supplierKey: string;
    supplierName: string;
    debitAccount: string;
    defaultDescription: string;
  }>;
  paymentDate?: string;
  recentInvoices?: ProcessedInvoiceRecord[];
}): ExtractedInvoice[] {
  const groups = groupPagesIntoInvoices(params.pages);
  const todayIso = new Date().toISOString().slice(0, 10);
  const chosenPaymentDate =
    params.paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(params.paymentDate)
      ? params.paymentDate
      : todayIso;

  return groups.map((group, idx) => {
    const text = group.combinedText;
    const qr = group.qrData;

    const ibanResult = extractValidIbanFromText(text);
    const iban = qr?.iban || ibanResult?.iban || '';
    const isQrIban = qr ? qr.isQrIban : ibanResult?.isQrIban || false;

    const refInfo =
      qr && qr.paymentReference
        ? { referenceType: qr.referenceType, paymentReference: qr.paymentReference }
        : extractPaymentReferenceFromText(text, isQrIban);

    const textAmount = extractTotalAmountFromText(text);
    const amount = qr?.amount !== null && qr?.amount !== undefined ? qr.amount : textAmount.amount;
    const currency = qr?.currency || textAmount.currency;

    const invoiceNumber = extractInvoiceNumber(text, idx + 1);
    const textSupplier = extractSupplierInfo(text, idx + 1, {
      communeName: params.settings.communeName,
      postalCode: params.settings.postalCode,
      city: params.settings.city,
    });
    const supplierName = qr?.creditorName || textSupplier.supplierName;
    const supplierStreet = qr?.creditorStreet || textSupplier.supplierStreet;
    const supplierPostalCode = qr?.creditorPostalCode || textSupplier.supplierPostalCode;
    const supplierCity = qr?.creditorCity || textSupplier.supplierCity;

    const dates = extractAllDatesIso(text);
    const dueDate = dates[1] || dates[0] || chosenPaymentDate;

    const normSupplier = supplierName.trim().toUpperCase();
    const previousInvoice = (params.recentInvoices || []).find((rec) => {
      const recName = rec.supplierName.trim().toUpperCase();
      if (recName === normSupplier) return true;
      if (iban && normalizeIban(rec.supplierIban) === normalizeIban(iban) && recName && normSupplier) {
        const firstWord = normSupplier.split(/\s+/)[0];
        return firstWord.length >= 3 && recName.includes(firstWord);
      }
      return false;
    });

    const prelimLabel = buildCresusAccountingLabel({
      supplierNameBvr: supplierName,
      pageText: text,
      previousInvoice,
      natureHint: qr?.unstructuredMessage || undefined,
      amount,
      currency,
    });

    const mch2Suggestion = resolveMch2DebitAccount({
      supplierName,
      text,
      iban,
      mch2Accounts: params.mch2Accounts,
      supplierRules: params.supplierRules,
      previousInvoice,
      isRecurringOrPeriod: prelimLabel.isRecurringOrPeriod,
    });

    const labelInfo =
      mch2Suggestion.descriptionHint && !prelimLabel.adaptedFromPrevious && prelimLabel.description.startsWith(`${supplierName} - Prestation fournisseur`)
        ? buildCresusAccountingLabel({
            supplierNameBvr: supplierName,
            pageText: text,
            previousInvoice,
            natureHint: mch2Suggestion.descriptionHint,
            amount,
            currency,
          })
        : prelimLabel;

    const sourceLabel = group.ocrUsed
      ? qr
        ? 'OCR local CPU 300 DPI + QR-facture suisse décodée (100 % hors-ligne).'
        : 'OCR local CPU 300 DPI depuis scan image (100 % hors-ligne).'
      : 'Extraction locale directe (100 % hors-ligne).';

    return {
      id: `local-${Date.now()}-${idx + 1}`,
      pageStart: group.pageStart,
      pageEnd: group.pageEnd,
      supplierName,
      supplierStreet,
      supplierPostalCode,
      supplierCity,
      supplierIban: normalizeIban(iban),
      referenceType: refInfo.referenceType,
      paymentReference: refInfo.paymentReference,
      invoiceNumber,
      invoiceDate: chosenPaymentDate,
      dueDate,
      executionDate: chosenPaymentDate,
      amount,
      currency,
      description: labelInfo.description,
      debitAccount: mch2Suggestion.code,
      creditAccount: params.settings.defaultCreditAccount || '9101',
      cresusLabel: labelInfo.cresusLabel,
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: `${sourceLabel} ${mch2Suggestion.reason}.${
        labelInfo.adaptedFromPrevious ? ' Libellé adapté de la facture précédente.' : ''
      }`,
    };
  });
}
