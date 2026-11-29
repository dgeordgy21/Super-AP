import type { CommuneSettings, CresusDateFormat, ExtractedInvoice } from './types';

export function formatDateForCresus(isoDate: string, format: CresusDateFormat): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((isoDate || '').trim());
  if (!match) return isoDate || '';
  const [, yyyy, mm, dd] = match;
  if (format === 'DD.MM.YYYY') return `${dd}.${mm}.${yyyy}`;
  if (format === 'DD/MM/YYYY') return `${dd}/${mm}/${yyyy}`;
  return `${yyyy}-${mm}-${dd}`;
}

function sanitizeCresusCell(value: string): string {
  return (value || '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Génère le fichier texte d'importation pour Crésus Comptabilité
 * selon https://support.cresus.ch/manuels/cresus-comptabilite/importer-des-donnees-236/
 * Colonnes standard : Date, Débit, Crédit, Pièce, Libellé, Montant
 */
export function generateCresusImportTxt(
  invoices: ExtractedInvoice[],
  settings: CommuneSettings,
): string {
  const sep = settings.cresusSeparator === 'semicolon' ? ';' : '\t';
  const lines: string[] = [];

  if (settings.cresusIncludeHeader) {
    lines.push(['Date', 'Débit', 'Crédit', 'Pièce', 'Libellé', 'Montant'].join(sep));
  }

  const activeInvoices = invoices.filter((inv) => inv.status === 'validated');

  for (const inv of activeInvoices) {
    const dateStr = formatDateForCresus(inv.invoiceDate, settings.cresusDateFormat);
    const debit = sanitizeCresusCell(inv.debitAccount);
    const credit = sanitizeCresusCell(inv.creditAccount || settings.defaultCreditAccount);
    const piece = sanitizeCresusCell(inv.invoiceNumber || inv.id);
    const labelBase = sanitizeCresusCell(inv.cresusLabel || `${inv.supplierName} - ${inv.description}`);
    const label = settings.cresusSeparator === 'semicolon' ? labelBase.replace(/;/g, ',') : labelBase;
    const amount = Number(inv.amount).toFixed(2);

    lines.push([dateStr, debit, credit, piece, label, amount].join(sep));
  }

  return lines.join('\r\n') + (lines.length > 0 ? '\r\n' : '');
}
