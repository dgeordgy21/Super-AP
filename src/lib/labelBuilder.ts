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
 * Isole le corps central de la facture (entre l'en-tête/destinataire et le bulletin QR-facture en bas de page)
 * afin d'extraire précisément la nature de la prestation / l'article du milieu.
 */
export function extractInvoiceMiddleBody(fullText: string): string {
  if (!fullText) return '';
  // Couper avant la section paiement / QR-facture en bas de page
  const withoutQr = fullText
    .split(/=== QR-FACTURE SUISSE DECODEE ===|Section\s+paiement|R[eé]c[eé]piss[eé]\s*\n|Compte\s*\/\s*Payable/i)[0] || fullText;

  const lines = withoutQr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 2);

  // Ignorer les toutes premières lignes si elles ne contiennent que le nom/adresse de l'expéditeur ou de la commune
  const bodyLines = lines.filter(
    (l) =>
      !/^(page\s+\d|ch\d{2}\s*\d|iban\b|monnaie\b|montant\b|total\s+tva|tva\s+\d)/i.test(l) &&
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
          !l.toUpperCase().includes(supplierName.toUpperCase()) &&
          !/^(facture|date|échéance|echeance|n°|no\.|total|montant|chf|eur|\d{4}\s)/i.test(l),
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
}): {
  cresusLabel: string;
  description: string;
  adaptedFromPrevious: boolean;
} {
  const supplier = (params.supplierNameBvr || 'Fournisseur').trim();
  const body = extractInvoiceMiddleBody(params.pageText);
  const detection = detectRecurringOrPeriodInfo(body);

  if (detection.isRecurringOrPeriod && params.previousInvoice) {
    const prevBase = (
      params.previousInvoice.cresusLabel ||
      `${supplier} - ${params.previousInvoice.description}`
    ).trim();
    const adaptedLabel = adaptPreviousLabel(prevBase, body, supplier, detection);
    const dashIdx = adaptedLabel.indexOf(' - ');
    const shortDesc =
      dashIdx >= 0 ? adaptedLabel.slice(dashIdx + 3).trim() : adaptedLabel;

    return {
      cresusLabel: adaptedLabel.slice(0, 120),
      description: shortDesc.slice(0, 60),
      adaptedFromPrevious: true,
    };
  }

  const bodyNature = extractNatureFromMiddleBody(body, supplier);
  const nature =
    bodyNature && bodyNature !== 'Prestation fournisseur'
      ? bodyNature
      : (params.natureHint || '').trim() || bodyNature;
  const fullLabel = `${supplier} - ${nature}`.replace(/\s+/g, ' ').trim();

  return {
    cresusLabel: fullLabel.slice(0, 120),
    description: nature.slice(0, 60),
    adaptedFromPrevious: false,
  };
}
