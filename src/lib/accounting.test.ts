import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInvoicePdfFilename,
  computeInvoiceFingerprints,
  computeMod10CheckDigit,
  getInvoiceValidationErrors,
  validateIban,
  validateQrReference,
  validateScorReference,
} from './swissValidation';
import { generateCresusImportTxt } from './cresusExport';
import { generateOpaePain001Xml } from './opaeXml';
import { DEFAULT_COMMUNE_SETTINGS } from './mch2Defaults';
import type { ExtractedInvoice } from './types';

function makeValidQrReference(prefix26: string): string {
  const padded = prefix26.padStart(26, '0').slice(0, 26);
  return padded + String(computeMod10CheckDigit(padded));
}

const SAMPLE_QR_IBAN = 'CH4431999123000889012'; // Official Swiss QR-bill spec QR-IBAN (IID 31999)
const SAMPLE_STD_IBAN = 'CH9300762011623852957'; // Official Swiss spec standard IBAN

test('validateIban validates standard Swiss IBAN and detects QR-IBAN range 30000-31999', () => {
  const qr = validateIban(SAMPLE_QR_IBAN);
  assert.equal(qr.valid, true);
  assert.equal(qr.isQrIban, true);

  const std = validateIban(SAMPLE_STD_IBAN);
  assert.equal(std.valid, true);
  assert.equal(std.isQrIban, false);

  const bad = validateIban('CH9300762011623852958');
  assert.equal(bad.valid, false);

  const def = validateIban(DEFAULT_COMMUNE_SETTINGS.iban);
  assert.equal(def.valid, true);
});

test('validateQrReference verifies 27-digit Modulo 10 recursive checksum', () => {
  const validRef = makeValidQrReference('21000000000313947143000901');
  const res = validateQrReference(validRef);
  assert.equal(res.valid, true);

  const broken = validRef.slice(0, 26) + String((Number(validRef[26]) + 1) % 10);
  assert.equal(validateQrReference(broken).valid, false);
});

test('validateScorReference verifies ISO 11649 RF reference', () => {
  assert.equal(validateScorReference('RF18539007547034').valid, true);
  assert.equal(validateScorReference('RF19539007547034').valid, false);
});

test('buildInvoicePdfFilename builds clean supplier_description_amount filename', () => {
  const name = buildInvoicePdfFilename({
    supplierName: 'Romande Énergie SA',
    description: 'Éclairage public T3 & bornes',
    amount: 1845.6,
    currency: 'CHF',
  });
  assert.equal(name, 'Romande_Energie_SA_Eclairage_public_T3_bornes_1845.60_CHF.pdf');
});

test('computeInvoiceFingerprints differentiates unique invoices and matches identical ones', () => {
  const ref = makeValidQrReference('21000000000313947143000901');
  const fp1 = computeInvoiceFingerprints({
    supplierIban: SAMPLE_QR_IBAN,
    invoiceNumber: 'F-2026-101',
    paymentReference: ref,
    referenceType: 'QRR',
    amount: 450.0,
    invoiceDate: '2026-11-10',
    supplierName: 'Papeterie Vaudoise',
  });
  const fp2 = computeInvoiceFingerprints({
    supplierIban: SAMPLE_QR_IBAN,
    invoiceNumber: 'F-2026-101',
    paymentReference: ref,
    referenceType: 'QRR',
    amount: 450.0,
    invoiceDate: '2026-11-10',
    supplierName: 'Papeterie Vaudoise',
  });
  assert.equal(fp1.exactKey, fp2.exactKey);
  assert.equal(fp1.secondaryKey, fp2.secondaryKey);
});

test('generateCresusImportTxt and generateOpaePain001Xml export only validated invoices accurately', () => {
  const validRef = makeValidQrReference('21000000000313947143000901');
  const invoices: ExtractedInvoice[] = [
    {
      id: 'inv-1',
      pageStart: 1,
      pageEnd: 2,
      supplierName: 'Romande Energie SA',
      supplierStreet: 'Rue de Lausanne 53',
      supplierPostalCode: '1110',
      supplierCity: 'Morges',
      supplierIban: SAMPLE_QR_IBAN,
      referenceType: 'QRR',
      paymentReference: validRef,
      invoiceNumber: 'RE-2026-8841',
      invoiceDate: '2026-11-15',
      dueDate: '2026-12-15',
      executionDate: '2026-11-30',
      amount: 1845.6,
      currency: 'CHF',
      description: 'Eclairage public T3',
      debitAccount: '3120',
      creditAccount: '2000',
      cresusLabel: 'Romande Energie - Eclairage public T3',
      status: 'validated',
      duplicateMatch: null,
      confidenceNote: '',
    },
    {
      id: 'inv-2',
      pageStart: 3,
      pageEnd: 3,
      supplierName: 'Fournisseur Doublon',
      supplierStreet: '',
      supplierPostalCode: '1000',
      supplierCity: 'Lausanne',
      supplierIban: SAMPLE_STD_IBAN,
      referenceType: 'NON',
      paymentReference: 'Facture doublon',
      invoiceNumber: 'DUP-1',
      invoiceDate: '2026-11-01',
      dueDate: '2026-11-30',
      executionDate: '2026-11-30',
      amount: 100.0,
      currency: 'CHF',
      description: 'Doublon ignore',
      debitAccount: '3100',
      creditAccount: '2000',
      cresusLabel: 'Doublon',
      status: 'excluded',
      duplicateMatch: null,
      confidenceNote: '',
    },
  ];

  assert.deepEqual(getInvoiceValidationErrors(invoices[0]), []);

  const txt = generateCresusImportTxt(invoices, DEFAULT_COMMUNE_SETTINGS);
  assert.equal(txt.trim(), '15.11.2026\t3120\t2000\tRE-2026-8841\tRomande Energie - Eclairage public T3\t1845.60');

  const xml = generateOpaePain001Xml(invoices, DEFAULT_COMMUNE_SETTINGS, {
    msgId: 'TEST-MSG-01',
    creationDateTime: '2026-11-29T10:00:00Z',
  });
  assert.match(xml, /pain\.001\.001\.09\.ch\.03\.xsd/);
  assert.match(xml, /<ReqdExctnDt>\s*<Dt>2026-11-30<\/Dt>\s*<\/ReqdExctnDt>/);
  assert.match(xml, /<BICFI>POFICHBEXXX<\/BICFI>/);
  assert.match(xml, /<NbOfTxs>1<\/NbOfTxs>/);
  assert.match(xml, /<CtrlSum>1845\.60<\/CtrlSum>/);
  assert.match(xml, /<Prtry>QRR<\/Prtry>/);
  assert.match(xml, new RegExp(`<Ref>${validRef}</Ref>`));
  assert.doesNotMatch(xml, /Fournisseur Doublon/);
});
