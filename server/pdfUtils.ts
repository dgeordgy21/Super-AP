import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { buildFileShortDescription } from '../src/lib/labelBuilder';
import {
  buildInvoicePdfFilename,
  computeMod10CheckDigit,
  formatIban,
  formatQrReference,
} from '../src/lib/swissValidation';
import type { ExtractedInvoice } from '../src/lib/types';

export async function getPdfPageCount(pdfBuffer: Buffer): Promise<number> {
  const doc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
  return doc.getPageCount();
}

export interface SplitPdfItem {
  invoiceId: string;
  filename: string;
  buffer: Buffer;
}

export async function splitPdfByRanges(
  pdfBuffer: Buffer,
  invoices: ExtractedInvoice[],
): Promise<{ validated: SplitPdfItem[]; excluded: SplitPdfItem[] }> {
  const srcDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const usedValidatedNames = new Map<string, number>();
  const usedExcludedNames = new Map<string, number>();
  const validated: SplitPdfItem[] = [];
  const excluded: SplitPdfItem[] = [];

  for (const inv of invoices) {
    const isValidated = inv.status === 'validated';
    const start = Math.max(1, Math.min(totalPages, inv.pageStart));
    const end = Math.max(start, Math.min(totalPages, inv.pageEnd));

    const newDoc = await PDFDocument.create();
    const pageIndices: number[] = [];
    for (let p = start; p <= end; p++) {
      pageIndices.push(p - 1);
    }

    const copiedPages = await newDoc.copyPages(srcDoc, pageIndices);
    for (const page of copiedPages) {
      newDoc.addPage(page);
    }

    const rawName = buildInvoicePdfFilename({
      supplierName: inv.supplierName,
      description: inv.description,
      amount: inv.amount,
      currency: inv.currency,
    });

    const map = isValidated ? usedValidatedNames : usedExcludedNames;
    const count = map.get(rawName) || 0;
    map.set(rawName, count + 1);
    const filename = count === 0 ? rawName : rawName.replace(/\.pdf$/i, `_${count + 1}.pdf`);

    const bytes = await newDoc.save();
    const entry: SplitPdfItem = {
      invoiceId: inv.id,
      filename,
      buffer: Buffer.from(bytes),
    };

    if (isValidated) {
      validated.push(entry);
    } else {
      excluded.push(entry);
    }
  }

  return { validated, excluded };
}

function makeQrRef(prefix26: string): string {
  const padded = prefix26.padStart(26, '0').slice(0, 26);
  return padded + String(computeMod10CheckDigit(padded));
}

export interface DemoBundleResult {
  pdfBuffer: Buffer;
  invoices: ExtractedInvoice[];
}

/**
 * Génère un vrai PDF multi-factures (5 pages, 4 factures communales vaudoises dont 1 multi-pages et 1 doublon)
 * pour tester immédiatement l'application sans dépendre de fichiers externes.
 */
export async function generateDemoBatchBundle(
  defaultCreditAccount: string,
  paymentDate?: string,
): Promise<DemoBundleResult> {
  const effectiveDate =
    paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(paymentDate)
      ? paymentDate
      : new Date().toISOString().slice(0, 10);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const qrr1 = makeQrRef('21000000000313947143000901');
  const qrr3 = makeQrRef('30000000000845210099110452');

  const drawSwissQrSection = (
    page: ReturnType<typeof doc.addPage>,
    iban: string,
    creditor: string,
    address: string,
    refLabel: string,
    refValue: string,
    amountStr: string,
  ) => {
    const yTop = 285;
    page.drawLine({
      start: { x: 30, y: yTop },
      end: { x: 565, y: yTop },
      thickness: 0.75,
      color: rgb(0.4, 0.45, 0.5),
      dashArray: [4, 3],
    });
    page.drawText('Section paiement — Swiss QR-facture', {
      x: 35,
      y: yTop - 18,
      size: 10,
      font: bold,
      color: rgb(0.08, 0.12, 0.18),
    });

    // Carré QR stylisé (visuel de repère sur la facture démo)
    page.drawRectangle({
      x: 205,
      y: 120,
      width: 98,
      height: 98,
      borderColor: rgb(0.1, 0.1, 0.1),
      borderWidth: 1.5,
      color: rgb(0.96, 0.97, 0.98),
    });
    page.drawRectangle({
      x: 245,
      y: 160,
      width: 18,
      height: 18,
      color: rgb(0.08, 0.08, 0.08),
    });
    page.drawText('+', { x: 250, y: 164, size: 13, font: bold, color: rgb(1, 1, 1) });
    page.drawText('QR-FACTURE CH', { x: 215, y: 130, size: 8, font: bold, color: rgb(0.25, 0.3, 0.35) });

    // Récépissé à gauche
    page.drawText('Compte / Payable a', { x: 35, y: 245, size: 7, font: bold, color: rgb(0.35, 0.4, 0.45) });
    page.drawText(formatIban(iban), { x: 35, y: 233, size: 8.5, font, color: rgb(0.1, 0.1, 0.1) });
    page.drawText(creditor, { x: 35, y: 221, size: 8.5, font, color: rgb(0.1, 0.1, 0.1) });
    page.drawText(address, { x: 35, y: 210, size: 8, font, color: rgb(0.2, 0.25, 0.3) });

    page.drawText('Monnaie', { x: 35, y: 80, size: 7, font: bold, color: rgb(0.35, 0.4, 0.45) });
    page.drawText('CHF', { x: 35, y: 67, size: 10, font: bold, color: rgb(0.1, 0.1, 0.1) });
    page.drawText('Montant', { x: 95, y: 80, size: 7, font: bold, color: rgb(0.35, 0.4, 0.45) });
    page.drawText(amountStr, { x: 95, y: 67, size: 10, font: bold, color: rgb(0.1, 0.1, 0.1) });

    // Détails à droite
    page.drawText('Compte / Payable a', { x: 325, y: 245, size: 8, font: bold, color: rgb(0.35, 0.4, 0.45) });
    page.drawText(formatIban(iban), { x: 325, y: 232, size: 9, font, color: rgb(0.1, 0.1, 0.1) });
    page.drawText(creditor, { x: 325, y: 220, size: 9, font, color: rgb(0.1, 0.1, 0.1) });
    page.drawText(address, { x: 325, y: 208, size: 8.5, font, color: rgb(0.2, 0.25, 0.3) });

    page.drawText(refLabel, { x: 325, y: 185, size: 8, font: bold, color: rgb(0.35, 0.4, 0.45) });
    page.drawText(refValue, { x: 325, y: 172, size: 8.5, font, color: rgb(0.1, 0.1, 0.1) });

    page.drawText('Payable par', { x: 325, y: 145, size: 8, font: bold, color: rgb(0.35, 0.4, 0.45) });
    page.drawText('Commune de Vugelles-La Mothe', { x: 325, y: 132, size: 9, font, color: rgb(0.1, 0.1, 0.1) });
    page.drawText('1431 Vugelles-La Mothe', { x: 325, y: 120, size: 8.5, font, color: rgb(0.2, 0.25, 0.3) });
  };

  // Page 1 : Facture 1 (Romande Energie SA - Page 1/2)
  const p1 = doc.addPage([595, 842]);
  p1.drawText('ROMANDE ENERGIE SA', { x: 45, y: 785, size: 16, font: bold, color: rgb(0.08, 0.32, 0.18) });
  p1.drawText('Rue de Lausanne 53, 1110 Morges', { x: 45, y: 768, size: 9.5, font, color: rgb(0.35, 0.4, 0.45) });
  p1.drawText('FACTURE N° RE-2026-8841 (Page 1 / 2)', { x: 45, y: 720, size: 13, font: bold, color: rgb(0.08, 0.12, 0.18) });
  p1.drawText('Date de facture : 15.11.2026   |   Echeance : 15.12.2026', { x: 45, y: 700, size: 10, font, color: rgb(0.2, 0.25, 0.3) });
  p1.drawText('Objet : Consommation electrique eclairage public T3 & bornes communales', { x: 45, y: 665, size: 10, font: bold, color: rgb(0.1, 0.1, 0.1) });
  p1.drawText('Compteur 01 - Secteur Village : 6 420 kWh ............ CHF 1 120.40', { x: 45, y: 635, size: 10, font, color: rgb(0.15, 0.2, 0.25) });
  p1.drawText('Compteur 02 - Place de la Gare : 3 310 kWh .......... CHF   586.92', { x: 45, y: 616, size: 10, font, color: rgb(0.15, 0.2, 0.25) });
  p1.drawText('TVA 8.1% incluse (CHF 138.28)', { x: 45, y: 590, size: 9.5, font, color: rgb(0.35, 0.4, 0.45) });
  p1.drawText('TOTAL FACTURE : CHF 1 845.60 (voir bulletin QR en page 2)', { x: 45, y: 550, size: 11, font: bold, color: rgb(0.08, 0.12, 0.18) });

  // Page 2 : Facture 1 (Romande Energie SA - Page 2/2 avec QR-facture)
  const p2 = doc.addPage([595, 842]);
  p2.drawText('ROMANDE ENERGIE SA — Suite facture RE-2026-8841 (Page 2 / 2)', {
    x: 45,
    y: 785,
    size: 12,
    font: bold,
    color: rgb(0.08, 0.32, 0.18),
  });
  p2.drawText('Relevé détaillé des points de fourniture communaux — Canton de Vaud.', {
    x: 45,
    y: 755,
    size: 10,
    font,
    color: rgb(0.25, 0.3, 0.35),
  });
  drawSwissQrSection(
    p2,
    'CH4431999123000889012',
    'Romande Energie SA',
    'Rue de Lausanne 53, 1110 Morges',
    'Reference QR (QRR)',
    formatQrReference(qrr1),
    '1 845.60',
  );

  // Page 3 : Facture 2 (Garage du Léman Sàrl)
  const p3 = doc.addPage([595, 842]);
  p3.drawText('GARAGE DU LEMAN SARL', { x: 45, y: 785, size: 16, font: bold, color: rgb(0.12, 0.22, 0.38) });
  p3.drawText('Route de Lausanne 18, 1028 Preverenges', { x: 45, y: 768, size: 9.5, font, color: rgb(0.35, 0.4, 0.45) });
  p3.drawText('FACTURE N° GL-2026-309', { x: 45, y: 720, size: 13, font: bold, color: rgb(0.08, 0.12, 0.18) });
  p3.drawText('Date de facture : 18.11.2026   |   Echeance : 18.12.2026', { x: 45, y: 700, size: 10, font, color: rgb(0.2, 0.25, 0.3) });
  p3.drawText('Service annuel & pneus hiver vehicule voirie VD 148202', { x: 45, y: 660, size: 10.5, font: bold, color: rgb(0.1, 0.1, 0.1) });
  p3.drawText('TOTAL A PAYER : CHF 942.50', { x: 45, y: 615, size: 11, font: bold, color: rgb(0.08, 0.12, 0.18) });
  drawSwissQrSection(
    p3,
    'CH9300762011623852957',
    'Garage du Leman Sarl',
    'Route de Lausanne 18, 1028 Preverenges',
    'Reference creancier (SCOR)',
    'RF18539007547034',
    '942.50',
  );

  // Page 4 : Facture 3 (Papeterie & Informatique Morges SA)
  const p4 = doc.addPage([595, 842]);
  p4.drawText('PAPETERIE & IT MORGES SA', { x: 45, y: 785, size: 16, font: bold, color: rgb(0.15, 0.25, 0.32) });
  p4.drawText('Grand-Rue 42, 1110 Morges', { x: 45, y: 768, size: 9.5, font, color: rgb(0.35, 0.4, 0.45) });
  p4.drawText('FACTURE N° PI-2026-1194', { x: 45, y: 720, size: 13, font: bold, color: rgb(0.08, 0.12, 0.18) });
  p4.drawText('Date de facture : 21.11.2026   |   Echeance : 21.12.2026', { x: 45, y: 700, size: 10, font, color: rgb(0.2, 0.25, 0.3) });
  p4.drawText('Ramettes papier A4, classeurs archives & toners greffe municipal', { x: 45, y: 660, size: 10.5, font: bold, color: rgb(0.1, 0.1, 0.1) });
  p4.drawText('TOTAL A PAYER : CHF 318.90', { x: 45, y: 615, size: 11, font: bold, color: rgb(0.08, 0.12, 0.18) });
  drawSwissQrSection(
    p4,
    'CH4431999123000889012',
    'Papeterie & IT Morges SA',
    'Grand-Rue 42, 1110 Morges',
    'Reference QR (QRR)',
    formatQrReference(qrr3),
    '318.90',
  );

  // Page 5 : Facture 4 (Doublon intentionnel de la facture déjà saisie le 02.11.2026)
  const p5 = doc.addPage([595, 842]);
  p5.drawText('VAUD NETTOYAGE SARL', { x: 45, y: 785, size: 16, font: bold, color: rgb(0.65, 0.18, 0.18) });
  p5.drawText('Avenue de la Gare 12, 1003 Lausanne', { x: 45, y: 768, size: 9.5, font, color: rgb(0.35, 0.4, 0.45) });
  p5.drawText('FACTURE N° VN-2026-0412 (RAPPEL / COPIE)', { x: 45, y: 720, size: 13, font: bold, color: rgb(0.65, 0.12, 0.12) });
  p5.drawText('Date de facture : 28.10.2026   |   Echeance : 27.11.2026', { x: 45, y: 700, size: 10, font, color: rgb(0.2, 0.25, 0.3) });
  p5.drawText('Nettoyage college communal octobre 2026', { x: 45, y: 660, size: 10.5, font: bold, color: rgb(0.1, 0.1, 0.1) });
  p5.drawText('TOTAL A PAYER : CHF 680.00', { x: 45, y: 615, size: 11, font: bold, color: rgb(0.08, 0.12, 0.18) });
  drawSwissQrSection(
    p5,
    'CH9300762011623852957',
    'Vaud Nettoyage Sarl',
    'Avenue de la Gare 12, 1003 Lausanne',
    'Communication',
    'Facture VN-2026-0412 Nettoyage',
    '680.00',
  );

  const bytes = await doc.save();

  const invoices: ExtractedInvoice[] = [
    {
      id: 'demo-1',
      pageStart: 1,
      pageEnd: 2,
      supplierName: 'Romande Energie SA',
      supplierStreet: 'Rue de Lausanne 53',
      supplierPostalCode: '1110',
      supplierCity: 'Morges',
      supplierIban: 'CH4431999123000889012',
      referenceType: 'QRR',
      paymentReference: qrr1,
      invoiceNumber: 'RE-2026-8841',
      invoiceDate: effectiveDate,
      dueDate: '2026-12-15',
      executionDate: effectiveDate,
      amount: 1845.6,
      currency: 'CHF',
      description: buildFileShortDescription({
        cresusLabel: 'Romande Energie SA - Eclairage public T3',
        amount: 1845.6,
        currency: 'CHF',
      }),
      debitAccount: '3120',
      creditAccount: defaultCreditAccount,
      cresusLabel: 'Romande Energie SA - Eclairage public T3',
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: 'Facture multi-pages (p. 1–2) avec QR-IBAN et référence QRR vérifiée.',
    },
    {
      id: 'demo-2',
      pageStart: 3,
      pageEnd: 3,
      supplierName: 'Garage du Léman Sàrl',
      supplierStreet: 'Route de Lausanne 18',
      supplierPostalCode: '1028',
      supplierCity: 'Préverenges',
      supplierIban: 'CH9300762011623852957',
      referenceType: 'SCOR',
      paymentReference: 'RF18539007547034',
      invoiceNumber: 'GL-2026-309',
      invoiceDate: effectiveDate,
      dueDate: '2026-12-18',
      executionDate: effectiveDate,
      amount: 942.5,
      currency: 'CHF',
      description: buildFileShortDescription({
        cresusLabel: 'Garage du Léman Sàrl - Service véhicule voirie VD 148202',
        amount: 942.5,
        currency: 'CHF',
      }),
      debitAccount: '3151',
      creditAccount: defaultCreditAccount,
      cresusLabel: 'Garage du Léman Sàrl - Service véhicule voirie VD 148202',
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: 'IBAN standard avec référence créancier SCOR ISO 11649 valide.',
    },
    {
      id: 'demo-3',
      pageStart: 4,
      pageEnd: 4,
      supplierName: 'Papeterie & IT Morges SA',
      supplierStreet: 'Grand-Rue 42',
      supplierPostalCode: '1110',
      supplierCity: 'Morges',
      supplierIban: 'CH4431999123000889012',
      referenceType: 'QRR',
      paymentReference: qrr3,
      invoiceNumber: 'PI-2026-1194',
      invoiceDate: effectiveDate,
      dueDate: '2026-12-21',
      executionDate: effectiveDate,
      amount: 318.9,
      currency: 'CHF',
      description: buildFileShortDescription({
        cresusLabel: 'Papeterie & IT Morges SA - Fournitures bureau greffe',
        amount: 318.9,
        currency: 'CHF',
      }),
      debitAccount: '3100',
      creditAccount: defaultCreditAccount,
      cresusLabel: 'Papeterie & IT Morges SA - Fournitures bureau greffe',
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: 'Imputation proposée sur compte 3100 (Fournitures de bureau).',
    },
    {
      id: 'demo-4',
      pageStart: 5,
      pageEnd: 5,
      supplierName: 'Vaud Nettoyage Sàrl',
      supplierStreet: 'Avenue de la Gare 12',
      supplierPostalCode: '1003',
      supplierCity: 'Lausanne',
      supplierIban: 'CH9300762011623852957',
      referenceType: 'NON',
      paymentReference: 'Facture VN-2026-0412 Nettoyage',
      invoiceNumber: 'VN-2026-0412',
      invoiceDate: effectiveDate,
      dueDate: '2026-11-27',
      executionDate: effectiveDate,
      amount: 680.0,
      currency: 'CHF',
      description: buildFileShortDescription({
        cresusLabel: 'Vaud Nettoyage Sàrl - Nettoyage collège communal oct. 2026',
        amount: 680.0,
        currency: 'CHF',
      }),
      debitAccount: '3144',
      creditAccount: defaultCreditAccount,
      cresusLabel: 'Vaud Nettoyage Sàrl - Nettoyage collège communal oct. 2026',
      status: 'pending',
      duplicateMatch: null,
      confidenceNote: 'Copie/rappel détectée — vérifier doublon avant validation.',
    },
  ];

  return { pdfBuffer: Buffer.from(bytes), invoices };
}
