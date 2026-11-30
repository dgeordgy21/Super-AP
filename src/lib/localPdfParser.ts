import { buildCresusAccountingLabel } from './labelBuilder';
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

const MCH2_KEYWORD_RULES: Array<{ pattern: RegExp; code: string }> = [
  { pattern: /(?:eclairage|éclair|electric|électri|energie|énergie|chauffage|mazout|gaz|eau\s+potable|romande\s+energie|groupe\s+e)/i, code: '3120' },
  { pattern: /(?:vehicule|véhicule|garage|pneu|vidange|carburant|voirie|tracteur|machine)/i, code: '3151' },
  { pattern: /(?:papeterie|papier|classeur|toner|fourniture|bureau|greffe)/i, code: '3100' },
  { pattern: /(?:imprim|publication|feuille\s+des\s+avis|annonce)/i, code: '3101' },
  { pattern: /(?:logiciel|licence|abonnement\s+it|microsoft|cresus|cloud|saas)/i, code: '3118' },
  { pattern: /(?:informatique|ordinateur|imprimante|serveur|téléphonie|telephonie|maintenance\s+it|swisscom)/i, code: '3158' },
  { pattern: /(?:nettoyage|conciergerie|college|collège|batiment|bâtiment|toiture|menuiserie|peinture)/i, code: '3144' },
  { pattern: /(?:route|enrobe|enrobé|deneigement|déneigement|trottoir|signalisation)/i, code: '3141' },
  { pattern: /(?:egout|égout|epuration|épuration|canalisation|step)/i, code: '3143' },
  { pattern: /(?:honoraire|geometre|géomètre|architecte|ingenieur|ingénieur|avocat|fiduciaire|notaire|expert)/i, code: '3132' },
  { pattern: /(?:assurance|eca|rc\s|responsabilite\s+civile)/i, code: '3134' },
  { pattern: /(?:poste|affranchissement|timbre|port)/i, code: '3180' },
];

function suggestMch2Account(
  text: string,
  supplierName: string,
  iban: string,
  mch2Accounts: Mch2Account[],
  supplierRules: Array<{
    supplierKey: string;
    supplierName: string;
    debitAccount: string;
    defaultDescription: string;
  }>,
): { code: string; descriptionHint?: string } {
  const normSupplier = supplierName.trim().toUpperCase();
  const matchedRule = supplierRules.find((r) => {
    const ruleName = r.supplierName.trim().toUpperCase();
    if (ruleName === normSupplier) return true;
    if (iban && r.supplierKey === iban && normSupplier && ruleName) {
      const firstWord = normSupplier.split(/\s+/)[0];
      return firstWord.length >= 3 && ruleName.includes(firstWord);
    }
    return false;
  });
  if (matchedRule) {
    return { code: matchedRule.debitAccount, descriptionHint: matchedRule.defaultDescription };
  }

  const activeCodes = new Set(mch2Accounts.filter((a) => a.active).map((a) => a.code));
  const combined = `${supplierName} ${text}`;
  for (const rule of MCH2_KEYWORD_RULES) {
    if (rule.pattern.test(combined) && activeCodes.has(rule.code)) {
      return { code: rule.code };
    }
  }
  return { code: activeCodes.has('3130') ? '3130' : mch2Accounts[0]?.code || '3130' };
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

function extractSupplierInfo(text: string, fallbackIndex: number): {
  supplierName: string;
  supplierStreet: string;
  supplierPostalCode: string;
  supplierCity: string;
} {
  // Chercher la ligne "Compte / Payable à" dans la QR-facture, sinon les premières lignes du document
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 1);

  let supplierName = '';
  let supplierStreet = '';
  let supplierPostalCode = '';
  let supplierCity = '';

  const firstUseful = lines.find(
    (l) =>
      !/^(page|facture|suite|section|compte|payable|monnaie|montant|swiss)/i.test(l) &&
      !/^CH\d{2}/i.test(l) &&
      l.length >= 3 &&
      l.length <= 65,
  );
  if (firstUseful) {
    supplierName = firstUseful
      .replace(/\s+(?:—|-)?\s*Suite\s+facture.*$/i, '')
      .trim();
  }

  // Chercher un couple NPA (4 chiffres suisses) + Localité
  const npaMatch = /([^,\n]{3,50}),\s*(\d{4})\s+([A-Za-zÀ-ÖØ-öø-ÿ\-\s]{2,35})/.exec(text);
  if (npaMatch) {
    supplierStreet = npaMatch[1].trim();
    supplierPostalCode = npaMatch[2].trim();
    supplierCity = npaMatch[3].trim().split(/\s{2,}/)[0];
  } else {
    const npaOnly = /\b(\d{4})\s+([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ\-]{2,30})\b/.exec(text);
    if (npaOnly) {
      supplierPostalCode = npaOnly[1];
      supplierCity = npaOnly[2];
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
    const textSupplier = extractSupplierInfo(text, idx + 1);
    const supplierName = qr?.creditorName || textSupplier.supplierName;
    const supplierStreet = qr?.creditorStreet || textSupplier.supplierStreet;
    const supplierPostalCode = qr?.creditorPostalCode || textSupplier.supplierPostalCode;
    const supplierCity = qr?.creditorCity || textSupplier.supplierCity;

    const dates = extractAllDatesIso(text);
    const dueDate = dates[1] || dates[0] || chosenPaymentDate;

    const mch2Suggestion = suggestMch2Account(
      text,
      supplierName,
      iban,
      params.mch2Accounts,
      params.supplierRules,
    );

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

    const labelInfo = buildCresusAccountingLabel({
      supplierNameBvr: supplierName,
      pageText: text,
      previousInvoice,
      natureHint: mch2Suggestion.descriptionHint || qr?.unstructuredMessage || undefined,
    });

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
      creditAccount: params.settings.defaultCreditAccount || '2000',
      cresusLabel: labelInfo.cresusLabel,
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: labelInfo.adaptedFromPrevious
        ? `${sourceLabel} Libellé adapté de la facture précédente.`
        : sourceLabel,
    };
  });
}
