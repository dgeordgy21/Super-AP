import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  extractPaymentReferenceFromText,
  extractValidIbanFromText,
  type PageText,
} from '../src/lib/localPdfParser';
import {
  normalizeIban,
  normalizeQrReference,
  validateIban,
} from '../src/lib/swissValidation';
import type {
  CommuneSettings,
  ExtractedInvoice,
  Mch2Account,
  PaymentReferenceType,
} from '../src/lib/types';
import { extractPdfPagesWithLocalOcr } from './ocrUtils';

export function validateOllamaBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("L'URL du serveur Ollama est invalide (ex. http://localhost:11434).");
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error("L'URL Ollama doit utiliser le protocole http:// ou https://.");
  }

  // Bloquer l'adresse de métadonnées cloud (link-local 169.254.0.0/16)
  if (parsed.hostname.startsWith('169.254.')) {
    throw new Error('Adresse non autorisée pour le serveur Ollama.');
  }

  return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
}

export async function extractPdfPageTexts(pdfBuffer: Buffer): Promise<PageText[]> {
  const pdfjsDir = path.resolve(process.cwd(), 'node_modules', 'pdfjs-dist');
  const toAssetUrl = (folder: string) => {
    const p = path.join(pdfjsDir, folder);
    return fs.existsSync(p) ? `${pathToFileURL(p).href}/` : undefined;
  };

  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
    verbosity: 0,
    cMapUrl: toAssetUrl('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: toAssetUrl('standard_fonts'),
    wasmUrl: toAssetUrl('wasm'),
    iccUrl: toAssetUrl('iccs'),
  }).promise;

  const pages: PageText[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();

    // Regrouper les fragments par ligne (coordonnée Y approximative) pour préserver la structure
    const rows = new Map<number, Array<{ x: number; str: string }>>();
    for (const item of tc.items) {
      if (!('str' in item) || !item.str) continue;
      const y = Math.round((item.transform?.[5] ?? 0) / 4) * 4;
      const x = item.transform?.[4] ?? 0;
      const list = rows.get(y) || [];
      list.push({ x, str: item.str });
      rows.set(y, list);
    }

    const sortedYs = Array.from(rows.keys()).sort((a, b) => b - a);
    const lines = sortedYs.map((y) => {
      const items = (rows.get(y) || []).sort((a, b) => a.x - b.x);
      return items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
    });

    pages.push({
      pageNumber: i,
      text: lines.filter(Boolean).join('\n'),
    });
  }

  return pages;
}

export async function checkOllamaStatus(rawUrl: string): Promise<{
  reachable: boolean;
  url: string;
  models: Array<{ name: string; sizeMb: number }>;
  error?: string;
}> {
  const baseUrl = validateOllamaBaseUrl(rawUrl);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return {
        reachable: false,
        url: baseUrl,
        models: [],
        error: `Ollama a répondu avec le statut HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as {
      models?: Array<{ name?: string; size?: number }>;
    };
    const models = (data.models || []).map((m) => ({
      name: String(m.name || ''),
      sizeMb: Math.round(Number(m.size || 0) / (1024 * 1024)),
    }));
    return { reachable: true, url: baseUrl, models };
  } catch (err) {
    return {
      reachable: false,
      url: baseUrl,
      models: [],
      error:
        err instanceof Error
          ? `Impossible de joindre Ollama sur ${baseUrl} (${err.message}).`
          : `Impossible de joindre Ollama sur ${baseUrl}.`,
    };
  }
}

export async function pullOllamaModel(rawUrl: string, model: string): Promise<{
  ok: boolean;
  status: string;
}> {
  const baseUrl = validateOllamaBaseUrl(rawUrl);
  const cleanModel = (model || '').trim();
  if (!cleanModel) {
    throw new Error('Nom du modèle Ollama requis (ex. qwen2.5:3b).');
  }

  const res = await fetch(`${baseUrl}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: cleanModel, stream: false }),
    signal: AbortSignal.timeout(15 * 60 * 1000), // Jusqu'à 15 min pour le téléchargement CPU
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Erreur Ollama lors du téléchargement (${res.status}) : ${text || res.statusText}`);
  }

  const data = (await res.json()) as { status?: string };
  return { ok: true, status: data.status || 'success' };
}

export async function analyzeMultiInvoicePdfWithOllama(params: {
  pdfBuffer: Buffer;
  totalPages: number;
  settings: CommuneSettings;
  mch2Accounts: Mch2Account[];
  supplierRules: Array<{
    supplierKey: string;
    supplierName: string;
    debitAccount: string;
    defaultDescription: string;
  }>;
}): Promise<ExtractedInvoice[]> {
  const baseUrl = validateOllamaBaseUrl(params.settings.ollamaUrl);
  const model = (params.settings.ollamaModel || 'qwen2.5:3b').trim();

  const pages = await extractPdfPagesWithLocalOcr(params.pdfBuffer);
  const totalChars = pages.reduce((acc, p) => acc + p.text.trim().length, 0);
  const hasAnyQr = pages.some((p) => Boolean(p.qrData));

  if (totalChars < 10 && !hasAnyQr) {
    throw new Error(
      "Impossible d'extraire du texte ou un QR-code suisse depuis ce PDF.",
    );
  }

  const activeAccounts = params.mch2Accounts
    .filter((a) => a.active)
    .map((a) => `${a.code}: ${a.label}`)
    .join('\n');

  const rulesText =
    params.supplierRules.length > 0
      ? params.supplierRules
          .map((r) => `- ${r.supplierName} (${r.supplierKey}) -> ${r.debitAccount}`)
          .join('\n')
      : 'Aucune règle enregistrée.';

  const pagesBlock = pages
    .map((p) => `=== PAGE ${p.pageNumber} ===\n${p.text}`)
    .join('\n\n');

  const todayIso = new Date().toISOString().slice(0, 10);

  const systemPrompt = `Tu es un assistant comptable suisse expert en comptabilité publique vaudoise (MCH2, Crésus) et paiements suisses OPAE (pain.001, QR-factures).
On te fournit le texte extrait page par page d'un PDF contenant une ou plusieurs factures fournisseurs pour la commune "${params.settings.communeName}".
Le document compte ${params.totalPages} page(s).

Réponds UNIQUEMENT avec un objet JSON valide de la forme :
{
  "invoices": [
    {
      "pageStart": 1,
      "pageEnd": 2,
      "supplierName": "Nom fournisseur",
      "supplierStreet": "Rue",
      "supplierPostalCode": "1110",
      "supplierCity": "Morges",
      "supplierIban": "CH4431999123000889012",
      "referenceType": "QRR",
      "paymentReference": "210000000003139471430009017",
      "invoiceNumber": "RE-2026-8841",
      "invoiceDate": "2026-11-15",
      "dueDate": "2026-12-15",
      "amount": 1845.60,
      "currency": "CHF",
      "description": "Eclairage public T3",
      "debitAccount": "3120",
      "cresusLabel": "Romande Energie - Eclairage public T3"
    }
  ]
}

Règles strictes :
- Découpe exactement toutes les factures sans chevauchement (pageStart <= pageEnd, entre 1 et ${params.totalPages}).
- referenceType : "QRR" si QR-IBAN + 27 chiffres, "SCOR" si RF..., sinon "NON".
- Dates au format YYYY-MM-DD. amount en nombre décimal positif.
- Choisis debitAccount dans ce plan comptable MCH2 :
${activeAccounts}

Règles fournisseurs apprises :
${rulesText}`;

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        options: {
          temperature: 0,
          num_ctx: 8192,
        },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: pagesBlock },
        ],
      }),
      signal: AbortSignal.timeout(180_000), // 3 min max sur CPU modeste
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'connexion refusée';
    throw new Error(
      `Impossible de joindre le serveur Ollama local (${baseUrl}) : ${detail}. Vérifiez qu'Ollama tourne ou choisissez le mode "Extraction directe QR/texte (sans IA)" dans Paramètres.`,
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `Erreur Ollama (${res.status}) sur le modèle "${model}" : ${errText || res.statusText}. Vérifiez que le modèle est téléchargé (Paramètres > Télécharger le modèle).`,
    );
  }

  const payload = (await res.json()) as { message?: { content?: string } };
  const rawContent = (payload.message?.content || '').trim();

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawContent);
  } catch {
    throw new Error(`Le modèle local "${model}" n'a pas retourné un JSON exploitable.`);
  }

  const rawArray = Array.isArray(parsedJson)
    ? parsedJson
    : Array.isArray((parsedJson as { invoices?: unknown[] })?.invoices)
      ? (parsedJson as { invoices: unknown[] }).invoices
      : [];

  if (rawArray.length === 0) {
    throw new Error(`Aucune facture identifiée par "${model}" dans ce document.`);
  }

  return rawArray.map((entry, idx) => {
    const item = entry as Record<string, unknown>;
    const pageStart = Math.max(1, Math.min(params.totalPages, Number(item.pageStart) || 1));
    const pageEnd = Math.max(pageStart, Math.min(params.totalPages, Number(item.pageEnd) || pageStart));

    // Recouper l'IBAN et la référence avec le texte exact et le QR-code décodé de ces pages
    const slicePages = pages.filter((p) => p.pageNumber >= pageStart && p.pageNumber <= pageEnd);
    const sliceText = slicePages.map((p) => p.text).join('\n');
    const sliceQr = slicePages.find((p) => p.qrData)?.qrData || null;
    const usedOcr = slicePages.some((p) => p.ocrUsed);

    const llmIban = normalizeIban(String(item.supplierIban || ''));
    const llmIbanValid = validateIban(llmIban);
    const deterministicIban = extractValidIbanFromText(sliceText);

    const finalIban = sliceQr?.iban
      ? sliceQr.iban
      : llmIbanValid.valid
        ? llmIbanValid.normalized
        : deterministicIban?.iban || llmIban;
    const isQrIban = sliceQr
      ? sliceQr.isQrIban
      : llmIbanValid.valid
        ? llmIbanValid.isQrIban
        : deterministicIban?.isQrIban || false;

    let refType: PaymentReferenceType = 'NON';
    const rawRefType = String(item.referenceType || '').toUpperCase();
    if (sliceQr && sliceQr.paymentReference) {
      refType = sliceQr.referenceType;
    } else if (rawRefType === 'QRR' || rawRefType === 'SCOR' || rawRefType === 'NON') {
      refType = rawRefType;
    } else if (isQrIban) {
      refType = 'QRR';
    }

    let paymentReference =
      sliceQr && sliceQr.paymentReference
        ? sliceQr.paymentReference
        : String(item.paymentReference || '').trim();
    if (refType === 'QRR') {
      paymentReference = normalizeQrReference(paymentReference);
    }

    // Si le modèle CPU a tronqué une référence QRR/SCOR, récupérer la référence exacte depuis le texte PDF
    const detRef = extractPaymentReferenceFromText(sliceText, isQrIban);
    if (isQrIban && (refType !== 'QRR' || paymentReference.length !== 27) && detRef.referenceType === 'QRR') {
      refType = 'QRR';
      paymentReference = detRef.paymentReference;
    } else if (!paymentReference && detRef.paymentReference) {
      refType = detRef.referenceType;
      paymentReference = detRef.paymentReference;
    }

    const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(item.invoiceDate || ''))
      ? String(item.invoiceDate)
      : todayIso;
    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(item.dueDate || ''))
      ? String(item.dueDate)
      : invoiceDate;

    const supplierName = sliceQr?.creditorName || String(item.supplierName || `Fournisseur ${idx + 1}`).trim();
    const description = String(
      item.description || sliceQr?.unstructuredMessage || 'Facture fournisseur',
    ).trim();

    const matchedRule = params.supplierRules.find(
      (r) =>
        (finalIban && r.supplierKey === finalIban) ||
        r.supplierName.toUpperCase() === supplierName.toUpperCase(),
    );

    const debitAccount = String(matchedRule?.debitAccount || item.debitAccount || '3130').trim();
    const cresusLabel = String(item.cresusLabel || `${supplierName} - ${description}`).trim();
    const parsedAmount = sliceQr?.amount ?? Number(Number(item.amount || 0).toFixed(2));
    const finalCurrency =
      sliceQr?.currency || (String(item.currency || 'CHF').toUpperCase() === 'EUR' ? 'EUR' : 'CHF');

    return {
      id: `ollama-${Date.now()}-${idx + 1}`,
      pageStart,
      pageEnd,
      supplierName,
      supplierStreet: sliceQr?.creditorStreet || String(item.supplierStreet || '').trim(),
      supplierPostalCode: sliceQr?.creditorPostalCode || String(item.supplierPostalCode || '').trim(),
      supplierCity: sliceQr?.creditorCity || String(item.supplierCity || '').trim(),
      supplierIban: finalIban,
      referenceType: refType,
      paymentReference,
      invoiceNumber: String(item.invoiceNumber || `F-${idx + 1}`).trim(),
      invoiceDate,
      dueDate,
      executionDate: dueDate >= todayIso ? dueDate : todayIso,
      amount: parsedAmount,
      currency: finalCurrency,
      vatRate: null,
      vatAmount: null,
      description,
      debitAccount,
      creditAccount: params.settings.defaultCreditAccount || '2000',
      cresusLabel,
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: usedOcr
        ? `Analysée localement par OCR CPU + Ollama (${model}) avec décodage QR/IBAN.`
        : `Analysée localement par Ollama CPU (${model}) avec vérification QR/IBAN.`,
    };
  });
}
