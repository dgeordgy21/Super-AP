import type { ProcessedInvoiceRecord } from './types';

export interface RecurringDetection {
  isRecurringOrPeriod: boolean;
  periodText: string | null;
  kindHint: 'acompte' | 'solde' | 'periode' | 'abonnement' | null;
  quarterMatch: string | null; // ex: T3 2026
  monthYearMatch: string | null; // ex: novembre 2026
  acompteNumber: string | null; // ex: 2
}

const MONTH_PATTERN =
  '(?:janvier|f[eé]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[eé]cembre)';

/**
 * Nettoie tout bloc synthétique interne (ex. === QR-FACTURE SUISSE DECODEE ===) avant analyse du texte.
 */
export function stripSyntheticQrMarkers(text: string): string {
  return (text || '')
    .replace(/===+\s*QR-FACTURE\s+SUISSE\s+DECODEE\s*===+[\s\S]*?(?=(?:---+\s*PAGE\s*---+|===+\s*PAGE\s+\d+\s*===+|$))/gi, '\n')
    .replace(/===+\s*PAGE\s+\d+\s*===+/gi, '\n')
    .replace(/---+\s*PAGE\s*---+/gi, '\n')
    .replace(/===+[^\n]{0,80}===+/g, ' ');
}

/**
 * Isole le corps central de la facture (entre l'en-tête/destinataire et le bulletin QR-facture en bas de page)
 * afin d'extraire précisément la nature de la prestation / l'article du milieu.
 */
export function extractInvoiceMiddleBody(fullText: string): string {
  if (!fullText) return '';
  const cleanedSource = stripSyntheticQrMarkers(fullText);

  // Couper avant la section paiement / QR-facture en bas de page (sans retomber sur fullText si la page commence par un bulletin)
  const splitParts = cleanedSource.split(
    /\bSection\s+paiement\b|\bR[eé]c[eé]piss[eé]\s*(?:\n|$)|\bCompte\s*\/\s*Payable|\bSwiss\s+QR\b/i,
  );
  const beforeQr = splitParts[0] || '';

  const lines = beforeQr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 2);

  // Ignorer les lignes techniques ou d'en-tête bancaire/communal
  const bodyLines = lines.filter(
    (l) =>
      !/^[=-]{2,}/.test(l) &&
      !/^(?:page\s+\d|ch\d{2}\s*\d|iban\b|monnaie\b|montant\b|total\s+tva|tva\s+\d)/i.test(l) &&
      !/^(?:payable\s+[àa]|rue|npa\s+localit[eé]|type\s+r[eé]f[eé]rence|r[eé]f[eé]rence|communication)\s*:/i.test(
        l,
      ) &&
      !/^commune\s+de\b/i.test(l),
  );

  return bodyLines.join('\n');
}

export function detectRecurringOrPeriodInfo(text: string): RecurringDetection {
  const clean = (text || '').replace(/\s+/g, ' ');

  // 1. Période explicite "du DD.MM.YYYY au DD.MM.YYYY"
  const rangeMatch =
    /(?:p[eé]riode\s+)?du\s+(\d{1,2}[./]\d{1,2}[./]\d{2,4})\s+au\s+(\d{1,2}[./]\d{1,2}[./]\d{2,4})/i.exec(
      clean,
    );
  const periodText = rangeMatch ? `du ${rangeMatch[1]} au ${rangeMatch[2]}` : null;

  // 2. Trimestre (ex: T3 2026, 3e trimestre 2026)
  const qMatch =
    /\b(T[1-4](?:\s*20\d{2})?|[1-4](?:er|e|ème)?\s+trimestre(?:\s*20\d{2})?)\b/i.exec(clean);
  const quarterMatch = qMatch ? qMatch[1].trim() : null;

  // 3. Mois + année (ex: novembre 2026)
  const mRegex = new RegExp(`\\b(${MONTH_PATTERN}(?:\\s+20\\d{2})?)\\b`, 'i');
  const mMatch = mRegex.exec(clean);
  const monthYearMatch = mMatch ? mMatch[1].trim() : null;

  // 4. Acompte / Solde final
  const acompteMatch = /\b(?:(\d+)(?:er|e|ème)?\s+)?acompte(?:\s*(?:n°|no\.?|#)?\s*(\d+))?\b/i.exec(clean);
  const acompteNumber = acompteMatch ? acompteMatch[1] || acompteMatch[2] || '1' : null;
  const isSolde = /\bsolde\s+final\b|\bd[eé]compte\s+final\b/i.test(clean);

  const isSubscription = /\b(?:abonnement|forfait|redevance|mensuel|trimestriel|semestriel|annuel|entretien\s+r[eé]gulier|conciergerie|nettoyage)\b/i.test(
    clean,
  );

  let kindHint: RecurringDetection['kindHint'] = null;
  if (acompteMatch) kindHint = 'acompte';
  else if (isSolde) kindHint = 'solde';
  else if (periodText || quarterMatch || monthYearMatch) kindHint = 'periode';
  else if (isSubscription) kindHint = 'abonnement';

  const isRecurringOrPeriod = Boolean(
    periodText || quarterMatch || monthYearMatch || acompteMatch || isSubscription,
  );

  return {
    isRecurringOrPeriod,
    periodText,
    kindHint,
    quarterMatch,
    monthYearMatch,
    acompteNumber,
  };
}

function adaptPreviousLabel(
  previousLabel: string,
  currentBody: string,
  supplierName: string,
  detection: RecurringDetection,
): string {
  let adapted = previousLabel.trim();

  // S'assurer que le préfixe reste bien le nom du fournisseur si absent
  if (!adapted) {
    return `${supplierName} - Facture périodique`;
  }

  // Remplacer une plage "du XX.XX.XXXX au XX.XX.XXXX" par la nouvelle période
  if (detection.periodText) {
    if (/du\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}\s+au\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}/i.test(adapted)) {
      adapted = adapted.replace(
        /(?:p[eé]riode\s+)?du\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}\s+au\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}/i,
        detection.periodText,
      );
      return adapted.slice(0, 120);
    }
  }

  // Remplacer un trimestre (ex: T2 2026 -> T3 2026)
  if (detection.quarterMatch) {
    if (/\bT[1-4](?:\s*20\d{2})?\b|\b[1-4](?:er|e|ème)?\s+trimestre(?:\s*20\d{2})?\b/i.test(adapted)) {
      adapted = adapted.replace(
        /\bT[1-4](?:\s*20\d{2})?\b|\b[1-4](?:er|e|ème)?\s+trimestre(?:\s*20\d{2})?\b/i,
        detection.quarterMatch,
      );
      return adapted.slice(0, 120);
    }
  }

  // Remplacer un mois (ex: oct. 2026 / octobre 2026 -> novembre 2026)
  if (detection.monthYearMatch) {
    const monthRegex = new RegExp(`\\b${MONTH_PATTERN}(?:\\s+20\\d{2})?\\b`, 'i');
    if (monthRegex.test(adapted)) {
      adapted = adapted.replace(monthRegex, detection.monthYearMatch);
      return adapted.slice(0, 120);
    }
  }

  // Remplacer un numéro d'acompte (ex: Acompte 1 -> Acompte 2)
  if (detection.acompteNumber) {
    if (/\b(?:(\d+)(?:er|e|ème)?\s+)?acompte(?:\s*(?:n°|no\.?|#)?\s*\d+)?\b/i.test(adapted)) {
      adapted = adapted.replace(
        /\b(?:(\d+)(?:er|e|ème)?\s+)?acompte(?:\s*(?:n°|no\.?|#)?\s*\d+)?\b/i,
        `Acompte ${detection.acompteNumber}`,
      );
      return adapted.slice(0, 120);
    }
  }

  // Si la facture précédente était un acompte et que la nouvelle est le solde final
  if (
    detection.kindHint === 'solde' &&
    /\b(?:(\d+)(?:er|e|ème)?\s+)?acompte(?:\s*(?:n°|no\.?|#)?\s*\d+)?\b/i.test(adapted)
  ) {
    adapted = adapted.replace(
      /\b(?:(\d+)(?:er|e|ème)?\s+)?acompte(?:\s*(?:n°|no\.?|#)?\s*\d+)?\b/i,
      'Solde final',
    );
    return adapted.slice(0, 120);
  }

  // Si la facture précédente portait un libellé générique et la nouvelle indique une période/acompte précis
  const suffix =
    detection.periodText ||
    detection.quarterMatch ||
    detection.monthYearMatch ||
    (detection.acompteNumber ? `Acompte ${detection.acompteNumber}` : '') ||
    (detection.kindHint === 'solde' ? 'Solde final' : '');

  if (suffix && !adapted.toLowerCase().includes(suffix.toLowerCase())) {
    return `${adapted} (${suffix})`.slice(0, 120);
  }

  // Si aucune marque temporelle explicite trouvée mais corps contient une date/période courte
  void currentBody;
  return adapted.slice(0, 120);
}

export function extractNatureFromMiddleBody(bodyText: string, supplierName: string): string {
  const detection = detectRecurringOrPeriodInfo(bodyText);

  const explicitMatch =
    /(?:Objet|Prestation|Désignation|Description|Nature|Travaux|Article|Libellé)\s*[:\-]\s*([^\n]{4,90})/i.exec(
      bodyText,
    );
  let nature = explicitMatch ? explicitMatch[1].trim() : '';

  if (!nature) {
    const lines = bodyText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length >= 6 &&
          l.length <= 95 &&
          !/^[=-]{2,}/.test(l) &&
          !l.toUpperCase().includes(supplierName.toUpperCase()) &&
          !/^(facture|date|échéance|echeance|n°|no\.|total|montant|chf|eur|\d{4}\s|case\s+postale|cp\s+\d|t[eé]l|fax|e-?mail|www\.|http|che-\d|ide\s|uid\s|madame|monsieur|administration\s+communale|bourse\s+communale|payable\s+[àa]|payable\s+par|swiss\s+qr)/i.test(
            l,
          ),
      );
    nature = lines[0] || 'Prestation fournisseur';
  }

  // Nettoyer les montants en bout de ligne d'article (ex. "Service véhicule CHF 942.50")
  nature = nature
    .replace(/\s+(?:CHF|EUR)\s*[\d'’\s]+[.,]\d{2}.*$/i, '')
    .replace(/\s+[\d'’]+[.,]\d{2}\s*$/, '')
    .trim();

  if (detection.kindHint === 'solde' && !/solde/i.test(nature)) {
    nature = `Solde final - ${nature}`;
  } else if (detection.acompteNumber && !/acompte/i.test(nature)) {
    nature = `Acompte ${detection.acompteNumber} - ${nature}`;
  }

  if (detection.periodText && !nature.toLowerCase().includes(detection.periodText.toLowerCase())) {
    nature = `${nature} (${detection.periodText})`;
  } else if (
    detection.quarterMatch &&
    !nature.toLowerCase().includes(detection.quarterMatch.toLowerCase())
  ) {
    nature = `${nature} ${detection.quarterMatch}`;
  } else if (
    detection.monthYearMatch &&
    !nature.toLowerCase().includes(detection.monthYearMatch.toLowerCase())
  ) {
    nature = `${nature} (${detection.monthYearMatch})`;
  }

  return nature.slice(0, 85);
}

/**
 * Construit la « Description courte (pour nom de fichier) » en reprenant les éléments principaux
 * du libellé d'écriture Crésus Comptabilité suivis de « CHF <montant> » (point 27).
 */
export function buildFileShortDescription(params: {
  cresusLabel: string;
  amount?: number;
  currency?: string;
}): string {
  const ccy = (params.currency || 'CHF').trim().toUpperCase() === 'EUR' ? 'EUR' : 'CHF';
  const amountSuffix =
    typeof params.amount === 'number' && Number.isFinite(params.amount)
      ? `${ccy} ${params.amount.toFixed(2)}`
      : '';

  let base = (params.cresusLabel || '')
    .replace(/\s+(?:CHF|EUR)\s*[\d'’\s]+[.,]\d{2}\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!base) {
    return amountSuffix || 'Facture';
  }

  // Condenser les mots de remplissage si le libellé dépasse 72 caractères tout en gardant fournisseur + objet principal
  if (base.length > 72) {
    base = base
      .replace(/\b(?:Prestation|Consommation\s+[eé]lectrique|Frais\s+de|Facture\s+(?:de|pour))\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (base.length > 72) {
    const cut = base.slice(0, 72);
    const lastSpace = cut.lastIndexOf(' ');
    base = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim();
  }

  return amountSuffix ? `${base} ${amountSuffix}` : base;
}

/**
 * Construit le libellé d'écriture comptable selon le cahier des charges (point 21) :
 * - Si dépense récurrente / période / acompte et qu'une facture précédente existe pour ce fournisseur :
 *   copie et adapte le libellé de la dernière facture.
 * - Sinon : "<Nom du fournisseur sur le BVR> - <Nature de la prestation, achat, acompte, solde final ou période du.. au ..>"
 */
export function buildCresusAccountingLabel(params: {
  supplierNameBvr: string;
  pageText: string;
  previousInvoice?: Pick<ProcessedInvoiceRecord, 'description' | 'cresusLabel' | 'debitAccount'> | null;
  natureHint?: string;
  amount?: number;
  currency?: string;
}): {
  cresusLabel: string;
  description: string;
  adaptedFromPrevious: boolean;
  isRecurringOrPeriod: boolean;
} {
  const supplier = (params.supplierNameBvr || 'Fournisseur').trim();
  const body = extractInvoiceMiddleBody(params.pageText);
  const detection = detectRecurringOrPeriodInfo(body);

  if (detection.isRecurringOrPeriod && params.previousInvoice) {
    const prevBase = (
      params.previousInvoice.cresusLabel ||
      `${supplier} - ${params.previousInvoice.description}`
    ).trim();
    const adaptedLabel = adaptPreviousLabel(prevBase, body, supplier, detection).slice(0, 120);

    return {
      cresusLabel: adaptedLabel,
      description: buildFileShortDescription({
        cresusLabel: adaptedLabel,
        amount: params.amount,
        currency: params.currency,
      }),
      adaptedFromPrevious: true,
      isRecurringOrPeriod: true,
    };
  }

  const cleanNatureHint = stripSyntheticQrMarkers(params.natureHint || '').replace(/\s+/g, ' ').trim();
  const bodyNature = extractNatureFromMiddleBody(body, supplier);
  const nature =
    bodyNature && bodyNature !== 'Prestation fournisseur'
      ? bodyNature
      : cleanNatureHint || bodyNature;
  const fullLabel = `${supplier} - ${nature}`.replace(/\s+/g, ' ').trim().slice(0, 120);

  return {
    cresusLabel: fullLabel,
    description: buildFileShortDescription({
      cresusLabel: fullLabel,
      amount: params.amount,
      currency: params.currency,
    }),
    adaptedFromPrevious: false,
    isRecurringOrPeriod: detection.isRecurringOrPeriod,
  };
}
