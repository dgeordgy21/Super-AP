import { GoogleGenAI, Type } from '@google/genai';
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

export async function analyzeMultiInvoicePdfWithGemini(params: {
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
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "Clé API Gemini manquante (GEMINI_API_KEY). Configurez la variable d'environnement sur le serveur pour analyser vos PDF.",
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const activeAccounts = params.mch2Accounts
    .filter((a) => a.active)
    .map((a) => `${a.code}: ${a.label}`)
    .join('\n');

  const rulesText =
    params.supplierRules.length > 0
      ? params.supplierRules
          .map((r) => `- ${r.supplierName} (${r.supplierKey}) -> compte ${r.debitAccount} (${r.defaultDescription})`)
          .join('\n')
      : 'Aucune règle fournisseur enregistrée pour le moment.';

  const todayIso = new Date().toISOString().slice(0, 10);

  const systemInstruction = `Tu es un expert-comptable suisse spécialisé en comptabilité publique vaudoise (MCH2, Crésus Comptabilité) et en paiements suisses ISO 20022 (OPAE PostFinance pain.001, QR-factures suisses).
On te fournit un PDF unique contenant une ou plusieurs factures fournisseurs adressées à la commune (${params.settings.communeName}).
Le PDF contient exactement ${params.totalPages} page(s) numérotées de 1 à ${params.totalPages}.

Ta mission :
1. Identifier chaque facture distincte et sa plage exacte de pages (pageStart à pageEnd, sans chevauchement ni oubli).
2. Extraire avec une précision absolue les données de paiement suisse (QR-facture ou IBAN classique) :
   - supplierName, supplierStreet, supplierPostalCode, supplierCity
   - supplierIban (sans espaces, 21 caractères pour CH/LI)
   - referenceType : 'QRR' si QR-IBAN (IID 30000-31999) + référence à 27 chiffres ; 'SCOR' si référence commençant par RF ; 'NON' sinon.
   - paymentReference : les 27 chiffres pour QRR, le code RF... pour SCOR, ou le motif/n° facture court pour NON.
3. Extraire les données comptables :
   - invoiceNumber, invoiceDate (YYYY-MM-DD), dueDate (YYYY-MM-DD), amount (nombre décimal), currency ('CHF' ou 'EUR'), vatRate, vatAmount.
   - description : description courte (3-6 mots max) adaptée au nommage du fichier PDF.
   - cresusLabel : libellé comptable concis pour Crésus (ex: "Fournisseur - Objet").
   - debitAccount : choisir le meilleur code MCH2 parmi le plan comptable ci-dessous (en priorité d'après les règles fournisseurs apprises).

Plan comptable MCH2 de la commune :
${activeAccounts}

Règles fournisseurs apprises :
${rulesText}`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: 'application/pdf',
            data: params.pdfBuffer.toString('base64'),
          },
        },
        {
          text: `Analyse ce PDF de ${params.totalPages} page(s), découpe toutes les factures et retourne le JSON structuré.`,
        },
      ],
    },
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            pageStart: { type: Type.INTEGER, description: 'Première page de la facture (1-indexed)' },
            pageEnd: { type: Type.INTEGER, description: 'Dernière page de la facture (1-indexed)' },
            supplierName: { type: Type.STRING },
            supplierStreet: { type: Type.STRING },
            supplierPostalCode: { type: Type.STRING },
            supplierCity: { type: Type.STRING },
            supplierIban: { type: Type.STRING },
            referenceType: { type: Type.STRING, description: 'QRR, SCOR ou NON' },
            paymentReference: { type: Type.STRING },
            invoiceNumber: { type: Type.STRING },
            invoiceDate: { type: Type.STRING, description: 'YYYY-MM-DD' },
            dueDate: { type: Type.STRING, description: 'YYYY-MM-DD' },
            amount: { type: Type.NUMBER },
            currency: { type: Type.STRING, description: 'CHF ou EUR' },
            vatRate: { type: Type.NUMBER },
            vatAmount: { type: Type.NUMBER },
            description: { type: Type.STRING },
            debitAccount: { type: Type.STRING },
            cresusLabel: { type: Type.STRING },
            confidenceNote: { type: Type.STRING },
          },
          required: [
            'pageStart',
            'pageEnd',
            'supplierName',
            'supplierIban',
            'referenceType',
            'amount',
            'description',
            'debitAccount',
          ],
        },
      },
    },
  });

  const rawText = (response.text ?? '[]').trim();
  let parsed: Array<Record<string, unknown>> = [];
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Réponse d'analyse invalide retournée par le modèle Gemini.");
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Aucune facture n'a pu être identifiée dans ce document PDF.");
  }

  return parsed.map((item, idx) => {
    const pageStart = Math.max(1, Math.min(params.totalPages, Number(item.pageStart) || 1));
    const pageEnd = Math.max(pageStart, Math.min(params.totalPages, Number(item.pageEnd) || pageStart));
    const iban = normalizeIban(String(item.supplierIban || ''));
    const ibanInfo = validateIban(iban);

    let refType: PaymentReferenceType = 'NON';
    const rawRefType = String(item.referenceType || '').toUpperCase();
    if (rawRefType === 'QRR' || rawRefType === 'SCOR' || rawRefType === 'NON') {
      refType = rawRefType;
    } else if (ibanInfo.isQrIban) {
      refType = 'QRR';
    }

    let paymentReference = String(item.paymentReference || '').trim();
    if (refType === 'QRR') {
      paymentReference = normalizeQrReference(paymentReference);
    }

    const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(item.invoiceDate || ''))
      ? String(item.invoiceDate)
      : todayIso;
    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(item.dueDate || ''))
      ? String(item.dueDate)
      : invoiceDate;

    const supplierName = String(item.supplierName || `Fournisseur ${idx + 1}`).trim();
    const description = String(item.description || 'Facture fournisseur').trim();

    // Appliquer les règles apprises si l'IBAN correspond
    const matchedRule = params.supplierRules.find(
      (r) => r.supplierKey === iban || r.supplierName.toUpperCase() === supplierName.toUpperCase(),
    );

    const debitAccount = String(matchedRule?.debitAccount || item.debitAccount || '3130').trim();
    const cresusLabel = String(item.cresusLabel || `${supplierName} - ${description}`).trim();

    return {
      id: `inv-${Date.now()}-${idx + 1}`,
      pageStart,
      pageEnd,
      supplierName,
      supplierStreet: String(item.supplierStreet || '').trim(),
      supplierPostalCode: String(item.supplierPostalCode || '').trim(),
      supplierCity: String(item.supplierCity || '').trim(),
      supplierIban: iban,
      referenceType: refType,
      paymentReference,
      invoiceNumber: String(item.invoiceNumber || `F-${idx + 1}`).trim(),
      invoiceDate,
      dueDate,
      executionDate: dueDate >= todayIso ? dueDate : todayIso,
      amount: Number(Number(item.amount || 0).toFixed(2)),
      currency: String(item.currency || 'CHF').toUpperCase() === 'EUR' ? 'EUR' : 'CHF',
      vatRate: item.vatRate !== undefined && item.vatRate !== null ? Number(item.vatRate) : null,
      vatAmount: item.vatAmount !== undefined && item.vatAmount !== null ? Number(item.vatAmount) : null,
      description,
      debitAccount,
      creditAccount: params.settings.defaultCreditAccount || '2000',
      cresusLabel,
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: String(item.confidenceNote || '').trim(),
    };
  });
}
