import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildCresusAccountingLabel, buildFileShortDescription } from '../src/lib/labelBuilder';
import {
  resolveMch2DebitAccount,
  selectRelevantMch2AccountsForPrompt,
} from '../src/lib/mch2Matcher';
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
  ProcessedInvoiceRecord,
} from '../src/lib/types';
import { logError, logInfo, logWarn } from './logger';
import { extractPdfPagesWithLocalOcr, type OcrProgressCallback } from './ocrUtils';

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
    throw new Error('Nom du modèle Ollama requis (ex. qwen2.5:1.5b).');
  }

  logInfo('OLLAMA', `Téléchargement du modèle "${cleanModel}" depuis ${baseUrl}…`);
  const res = await fetch(`${baseUrl}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: cleanModel, stream: false }),
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Erreur Ollama lors du téléchargement (${res.status}) : ${text || res.statusText}`);
  }

  const data = (await res.json()) as { status?: string };
  logInfo('OLLAMA', `Modèle "${cleanModel}" prêt (statut=${data.status || 'success'})`);
  return { ok: true, status: data.status || 'success' };
}

/**
 * Calcule une fenêtre de contexte Ollama adaptée à la taille du prompt + texte OCR + réponse JSON.
 * Configurable via OLLAMA_NUM_CTX (minimum 16384, jusqu'à 32768 tokens).
 */
export function computeAdaptiveNumCtx(promptAndInputChars: number): number {
  const envCtx = Number(process.env.OLLAMA_NUM_CTX || 0);
  if (Number.isFinite(envCtx) && envCtx >= 4096) {
    return Math.min(65536, Math.round(envCtx));
  }
  const estimatedInputTokens = Math.ceil(promptAndInputChars / 3);
  const required = estimatedInputTokens + 6144;
  if (required > 22000) return 32768;
  if (required > 14000) return 24576;
  return 16384;
}

/**
 * Découpe les pages OCR en lots cohérents pour Ollama afin de traiter de très gros PDF
 * sans dépasser le contexte ni couper une facture multi-pages en plein milieu.
 */
function chunkOcrPages(pages: PageText[], maxPagesPerChunk = 10, maxCharsPerChunk = 18_000): PageText[][] {
  if (pages.length <= maxPagesPerChunk) {
    const totalLen = pages.reduce((s, p) => s + p.text.length, 0);
    if (totalLen <= maxCharsPerChunk) return [pages];
  }

  const chunks: PageText[][] = [];
  let current: PageText[] = [];
  let currentChars = 0;

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const pLen = p.text.length + 32;
    const prevPage = current.length > 0 ? current[current.length - 1] : null;
    const prevHadPaymentEnd =
      Boolean(prevPage?.qrData) ||
      Boolean(prevPage && /Section\s+paiement|Swiss\s+QR|Payable\s+[àa]/i.test(prevPage.text));

    const overSoftLimit =
      current.length >= maxPagesPerChunk || currentChars + pLen > maxCharsPerChunk;
    const hardLimit = current.length >= maxPagesPerChunk + 4 || currentChars + pLen > maxCharsPerChunk + 8000;

    if (current.length > 0 && ((overSoftLimit && prevHadPaymentEnd) || hardLimit)) {
      chunks.push(current);
      current = [];
      currentChars = 0;
    }

    current.push(p);
    currentChars += pLen;
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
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
  recentInvoices?: ProcessedInvoiceRecord[];
  paymentDate?: string;
  onProgress?: OcrProgressCallback;
}): Promise<ExtractedInvoice[]> {
  const baseUrl = validateOllamaBaseUrl(params.settings.ollamaUrl);
  const model = (params.settings.ollamaModel || 'qwen2.5:1.5b').trim();
  const report = params.onProgress;
  const chunkTimeoutMs = Math.max(
    120_000,
    Number(process.env.OLLAMA_TIMEOUT_MS || 1_800_000), // 30 minutes par lot par défaut sur CPU
  );

  const chosenPaymentDate =
    params.paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(params.paymentDate)
      ? params.paymentDate
      : new Date().toISOString().slice(0, 10);

  // Règle 22 : toutes les pages doivent passer à l'OCR fin avant analyse IA
  const pages = await extractPdfPagesWithLocalOcr(params.pdfBuffer, {
    forceOcr: true,
    onProgress: report,
  });

  const totalChars = pages.reduce((acc, p) => acc + p.text.trim().length, 0);
  const hasAnyQr = pages.some((p) => Boolean(p.qrData));

  if (totalChars < 10 && !hasAnyQr) {
    throw new Error(
      "Impossible d'extraire du texte ou un QR-code suisse depuis ce PDF après OCR.",
    );
  }

  const rulesText =
    params.supplierRules.length > 0
      ? params.supplierRules
          .slice(0, 40)
          .map((r) => `- ${r.supplierName} (${r.supplierKey}) -> ${r.debitAccount}`)
          .join('\n')
      : 'Aucune règle enregistrée.';

  const recentLabelsText =
    (params.recentInvoices || []).length > 0
      ? (params.recentInvoices || [])
          .slice(0, 25)
          .map((r) => `- ${r.supplierName} : "${r.cresusLabel || r.description}" (${r.debitAccount})`)
          .join('\n')
      : 'Aucun historique récent.';

  const chunks = chunkOcrPages(pages);
  logInfo(
    'OLLAMA',
    `Analyse IA locale via "${model}" sur ${baseUrl} (${params.totalPages} pages en ${chunks.length} lot(s), timeout=${Math.round(chunkTimeoutMs / 1000)}s/lot, keep_alive=15m)`,
  );

  const allRawEntries: Array<Record<string, unknown>> = [];
  let previousLotContext = '';

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const chunk = chunks[cIdx];
    const chunkStartPage = chunk[0].pageNumber;
    const chunkEndPage = chunk[chunk.length - 1].pageNumber;

    const pagesBlock = chunk
      .map((p) => `=== PAGE ${p.pageNumber} ===\n${p.text}`)
      .join('\n\n');

    const chunkAccounts = selectRelevantMch2AccountsForPrompt(params.mch2Accounts, pagesBlock, 180)
      .map((a) => `${a.code}: ${a.label}`)
      .join('\n');

    const continuitySection = previousLotContext
      ? `\nContinuité avec le lot précédent :\n${previousLotContext}`
      : '';

    const systemPrompt = `Tu es un assistant comptable suisse expert en comptabilité publique vaudoise (MCH2, Crésus) et paiements suisses OPAE (pain.001.001.09.ch.03, QR-factures).
On te fournit le texte OCR précis (pages ${chunkStartPage} à ${chunkEndPage} sur ${params.totalPages}) d'un PDF de factures fournisseurs pour la commune "${params.settings.communeName}".
Pas de gestion de la TVA : extrais uniquement le montant total TTC à payer.

Réponds UNIQUEMENT avec un objet JSON valide de la forme :
{
  "invoices": [
    {
      "pageStart": ${chunkStartPage},
      "pageEnd": ${chunkStartPage},
      "supplierName": "Nom du fournisseur sur le BVR",
      "supplierStreet": "Rue et numéro",
      "supplierPostalCode": "1110",
      "supplierCity": "Morges",
      "supplierIban": "CH4431999123000889012",
      "referenceType": "QRR",
      "paymentReference": "210000000003139471430009017",
      "invoiceNumber": "RE-2026-8841",
      "dueDate": "2026-12-15",
      "amount": 1845.60,
      "currency": "CHF",
      "naturePrestation": "Nature précise extraite du corps central de la facture (prestation, achat, acompte, solde final ou période du.. au ..)",
      "debitAccount": "3120",
      "cresusLabel": "Nom fournisseur BVR - Nature de la prestation / période"
    }
  ]
}

Règles strictes :
- Découpe exactement toutes les factures présentes dans les pages ${chunkStartPage}..${chunkEndPage} sans chevauchement (${chunkStartPage} <= pageStart <= pageEnd <= ${chunkEndPage}).
- referenceType : "QRR" si QR-IBAN + 27 chiffres, "SCOR" si RF..., sinon "NON".
- Libellé Crésus (cresusLabel) :
  * Lis le corps central (milieu de page) pour déterminer la nature de la prestation / achat / acompte / solde final / période.
  * Si c'est une dépense récurrente pour une période donnée ou un acompte pour un fournisseur déjà présent dans l'historique ci-dessous, copie et adapte le libellé précédent.
  * Sinon utilise strictement le modèle : "Nom du fournisseur sur le BVR - Nature de la prestation, achat, acompte, solde final ou période du.. au ..".
- Détermination de debitAccount :
  * En priorité, regarde si le nom du fournisseur (ou une partie distinctive) est inclus dans un libellé du plan comptable MCH2 ci-dessous : si oui, choisis ce compte !
  * Sinon choisis le compte MCH2 le plus pertinent selon la nature de la dépense ou les règles/historique ci-dessous :
${chunkAccounts}

Règles fournisseurs apprises :
${rulesText}

Derniers libellés comptables enregistrés :
${recentLabelsText}${continuitySection}`;

    const numCtx = computeAdaptiveNumCtx(systemPrompt.length + pagesBlock.length);

    const progressPct = 62 + Math.round(((cIdx + 0.5) / Math.max(1, chunks.length)) * 30);
    report?.(
      progressPct,
      `Analyse Ollama CPU (lot ${cIdx + 1}/${chunks.length})`,
      `Pages ${chunkStartPage}–${chunkEndPage} via ${model} (contexte ${numCtx} tokens, timeout ${Math.round(chunkTimeoutMs / 60000)} min)…`,
    );

    const chunkStartedAt = Date.now();
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          keep_alive: '15m',
          options: {
            temperature: 0,
            num_ctx: numCtx,
            num_predict: 6144,
          },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: pagesBlock },
          ],
        }),
        // Règle 23 : timeout conséquent (30 min par lot par défaut) pour CPU et gros fichiers
        signal: AbortSignal.timeout(chunkTimeoutMs),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'connexion refusée';
      logError('OLLAMA', `Erreur réseau/timeout sur le lot ${cIdx + 1}/${chunks.length}`, err);
      throw new Error(
        `Impossible de joindre le serveur Ollama local (${baseUrl}) : ${detail}. Vérifiez qu'Ollama tourne ou choisissez le mode "Extraction directe sans IA" dans Paramètres.`,
      );
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      logError('OLLAMA', `Statut HTTP ${res.status} pour modèle "${model}" : ${errText}`);
      throw new Error(
        `Erreur Ollama (${res.status}) sur le modèle "${model}" : ${errText || res.statusText}. Vérifiez que le modèle est installé (Paramètres > Télécharger le modèle).`,
      );
    }

    const payload = (await res.json()) as {
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };
    const rawContent = (payload.message?.content || '').trim();

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawContent);
    } catch {
      logWarn('OLLAMA', `Lot ${cIdx + 1} : JSON brut non valide retourné par ${model}, tentative d'extraction partielle`);
      const braceMatch = /\{[\s\S]*\}/.exec(rawContent);
      if (braceMatch) {
        parsedJson = JSON.parse(braceMatch[0]);
      } else {
        throw new Error(`Le modèle local "${model}" n'a pas retourné un JSON exploitable sur les pages ${chunkStartPage}–${chunkEndPage}.`);
      }
    }

    const rawArray = Array.isArray(parsedJson)
      ? parsedJson
      : Array.isArray((parsedJson as { invoices?: unknown[] })?.invoices)
        ? (parsedJson as { invoices: unknown[] }).invoices
        : [];

    logInfo(
      'OLLAMA',
      `Lot ${cIdx + 1}/${chunks.length} (p.${chunkStartPage}–${chunkEndPage}, num_ctx=${numCtx}) analysé en ${Date.now() - chunkStartedAt} ms -> ${rawArray.length} facture(s) (tokens in=${payload.prompt_eval_count ?? '?'}, out=${payload.eval_count ?? '?'})`,
    );

    for (const entry of rawArray) {
      if (entry && typeof entry === 'object') {
        allRawEntries.push(entry as Record<string, unknown>);
      }
    }

    const lastEntry = rawArray[rawArray.length - 1] as Record<string, unknown> | undefined;
    if (lastEntry) {
      previousLotContext = `Dernière facture du lot précédent : ${String(lastEntry.supplierName || 'Inconnu')} (pages ${String(lastEntry.pageStart || chunkEndPage)}–${String(lastEntry.pageEnd || chunkEndPage)}, ${String(lastEntry.amount || 0)} ${String(lastEntry.currency || 'CHF')}).`;
    }
  }

  if (allRawEntries.length === 0) {
    throw new Error(`Aucune facture identifiée par "${model}" dans ce document.`);
  }

  report?.(95, 'Post-traitement & libellés Crésus', 'Vérification IBAN/QRR, synchronisation date comptable et génération des libellés…');

  return allRawEntries.map((item, idx) => {
    const pageStart = Math.max(1, Math.min(params.totalPages, Number(item.pageStart) || 1));
    const pageEnd = Math.max(pageStart, Math.min(params.totalPages, Number(item.pageEnd) || pageStart));

    // Recouper l'IBAN et la référence avec le texte OCR exact et le QR-code décodé de ces pages
    const slicePages = pages.filter((p) => p.pageNumber >= pageStart && p.pageNumber <= pageEnd);
    const sliceText = slicePages.map((p) => p.text).join('\n');
    const sliceQr = slicePages.find((p) => p.qrData)?.qrData || null;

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

    const detRef = extractPaymentReferenceFromText(sliceText, isQrIban);
    if (isQrIban && (refType !== 'QRR' || paymentReference.length !== 27) && detRef.referenceType === 'QRR') {
      refType = 'QRR';
      paymentReference = detRef.paymentReference;
    } else if (!paymentReference && detRef.paymentReference) {
      refType = detRef.referenceType;
      paymentReference = detRef.paymentReference;
    }

    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(item.dueDate || ''))
      ? String(item.dueDate)
      : chosenPaymentDate;

    const supplierName = sliceQr?.creditorName || String(item.supplierName || `Fournisseur ${idx + 1}`).trim();
    const natureHint = String(
      item.naturePrestation || item.description || sliceQr?.unstructuredMessage || '',
    ).trim();

    const normSupplier = supplierName.trim().toUpperCase();
    const previousInvoice = (params.recentInvoices || []).find((rec) => {
      const recName = rec.supplierName.trim().toUpperCase();
      if (recName === normSupplier) return true;
      if (finalIban && normalizeIban(rec.supplierIban) === normalizeIban(finalIban) && recName && normSupplier) {
        const firstWord = normSupplier.split(/\s+/)[0];
        return firstWord.length >= 3 && recName.includes(firstWord);
      }
      return false;
    });

    // Règle 21 : appliquer le format de libellé déterministe / adaptation récurrente
    const labelInfo = buildCresusAccountingLabel({
      supplierNameBvr: supplierName,
      pageText: sliceText,
      previousInvoice,
      natureHint: natureHint || undefined,
    });

    const mch2Resolution = resolveMch2DebitAccount({
      supplierName,
      text: sliceText,
      iban: finalIban,
      mch2Accounts: params.mch2Accounts,
      supplierRules: params.supplierRules,
      previousInvoice,
      isRecurringOrPeriod: labelInfo.isRecurringOrPeriod,
      llmSuggestedCode: String(item.debitAccount || '').trim(),
    });

    const llmCresusLabel = String(item.cresusLabel || '').trim();
    const finalCresusLabel =
      labelInfo.adaptedFromPrevious
        ? labelInfo.cresusLabel
        : llmCresusLabel && llmCresusLabel.includes(' - ')
          ? llmCresusLabel.slice(0, 120)
          : labelInfo.cresusLabel;

    const debitAccount = mch2Resolution.code;
    const parsedAmount = sliceQr?.amount ?? Number(Number(item.amount || 0).toFixed(2));
    const finalCurrency =
      sliceQr?.currency || (String(item.currency || 'CHF').toUpperCase() === 'EUR' ? 'EUR' : 'CHF');
    const shortFileDescription = buildFileShortDescription({
      cresusLabel: finalCresusLabel,
      amount: parsedAmount,
      currency: finalCurrency,
    });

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
      // Règle 12 & 17 : date de paiement == date comptable
      invoiceDate: chosenPaymentDate,
      dueDate,
      executionDate: chosenPaymentDate,
      amount: parsedAmount,
      currency: finalCurrency,
      description: shortFileDescription,
      debitAccount,
      creditAccount: params.settings.defaultCreditAccount || '9101',
      cresusLabel: finalCresusLabel,
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: `OCR 300 DPI + Ollama (${model}) · ${mch2Resolution.reason}.${
        labelInfo.adaptedFromPrevious ? ' Libellé adapté de la facture précédente.' : ''
      }`,
    };
  });
}
