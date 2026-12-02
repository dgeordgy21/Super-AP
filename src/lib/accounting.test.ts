import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInvoicePdfFilename,
  computeInvoiceFingerprints,
  computeMod10CheckDigit,
  getInvoiceValidationErrors,
  validateDebtorSettingsForOpae,
  validateIban,
  validateQrReference,
  validateScorReference,
} from './swissValidation';
import { generateCresusImportTxt } from './cresusExport';
import { generateOpaePain001Xml, splitStreetAndBuildingNumber } from './opaeXml';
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

test('splitStreetAndBuildingNumber splits street and house number per SPS 2026', () => {
  assert.deepEqual(splitStreetAndBuildingNumber('Rue de Lausanne 53'), {
    strtNm: 'Rue de Lausanne',
    bldgNb: '53',
  });
  assert.deepEqual(splitStreetAndBuildingNumber('Case postale 120'), {
    strtNm: 'Case postale 120',
  });
});

test('generateCresusImportTxt and generateOpaePain001Xml comply with SPS 2026 pain.001.001.09.ch.03', () => {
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
      invoiceDate: '2026-11-30',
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
      invoiceDate: '2026-11-30',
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
  assert.deepEqual(validateDebtorSettingsForOpae(DEFAULT_COMMUNE_SETTINGS), []);

  assert.equal(DEFAULT_COMMUNE_SETTINGS.communeName, 'Commune de Vugelles-La Mothe');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.street, 'Rue des Trois Fontaines 20');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.postalCode, '1431');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.city, 'Vugelles-La Mothe');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.iban, 'CH2409000000100245819');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.bic, 'POFICHBEXXX');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.defaultCreditAccount, '9101');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.fiscalYear, new Date().getFullYear());
  assert.equal(DEFAULT_COMMUNE_SETTINGS.cresusSeparator, 'tab');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.cresusDateFormat, 'DD.MM.YYYY');
  assert.equal(DEFAULT_COMMUNE_SETTINGS.cresusIncludeHeader, true);
  assert.equal(DEFAULT_COMMUNE_SETTINGS.analysisProvider, 'local_rules');

  const txt = generateCresusImportTxt(invoices, DEFAULT_COMMUNE_SETTINGS);
  assert.equal(
    txt.trim(),
    'Date\tDébit\tCrédit\tPièce\tLibellé\tMontant\r\n30.11.2026\t3120\t2000\tRE-2026-8841\tRomande Energie - Eclairage public T3\t1845.60',
  );

  const syncedDescFilename = buildInvoicePdfFilename({
    supplierName: 'Romande Energie SA',
    description: 'Romande Energie SA - Eclairage public T3 CHF 1845.60',
    amount: 1845.6,
    currency: 'CHF',
  });
  assert.equal(syncedDescFilename, 'Romande_Energie_SA_Eclairage_public_T3_CHF_1845.60.pdf');

  const xmlDefault = generateOpaePain001Xml(invoices, DEFAULT_COMMUNE_SETTINGS, {
    msgId: 'TEST-MSG-01',
    creationDateTime: '2026-11-29T10:00:00Z',
  });
  assert.match(xmlDefault, /xmlns="urn:iso:std:iso:20022:tech:xsd:pain\.001\.001\.09"/);
  assert.match(
    xmlDefault,
    /xsi:schemaLocation="urn:iso:std:iso:20022:tech:xsd:pain\.001\.001\.09 pain\.001\.001\.09\.ch\.03\.xsd"/,
  );
  // Zéro avertissement GEFEG.FX SPS 2026 : pas d'UETR par défaut, pas de Dbtr/PstlAdr, un seul CtrlSum (GrpHdr)
  assert.doesNotMatch(xmlDefault, /<UETR>/);
  assert.doesNotMatch(xmlDefault, /<Dbtr>\s*<Nm>[^<]+<\/Nm>\s*<PstlAdr>/);
  assert.equal((xmlDefault.match(/<CtrlSum>/g) || []).length, 1);
  assert.match(
    xmlDefault,
    /<StrtNm>Rue de Lausanne<\/StrtNm>\s*<BldgNb>53<\/BldgNb>\s*<PstCd>1110<\/PstCd>\s*<TwnNm>Morges<\/TwnNm>\s*<Ctry>CH<\/Ctry>/,
  );
  assert.match(xmlDefault, /<ReqdExctnDt>\s*<Dt>2026-11-30<\/Dt>\s*<\/ReqdExctnDt>/);
  assert.match(xmlDefault, /<BICFI>POFICHBEXXX<\/BICFI>/);
  assert.match(xmlDefault, /<ChrgBr>SHAR<\/ChrgBr>/);
  assert.match(xmlDefault, /<NbOfTxs>1<\/NbOfTxs>/);
  assert.match(xmlDefault, /<CtrlSum>1845\.60<\/CtrlSum>/);
  assert.match(xmlDefault, /<Prtry>QRR<\/Prtry>/);
  assert.match(xmlDefault, new RegExp(`<Ref>${validRef}</Ref>`));
  assert.doesNotMatch(xmlDefault, /Fournisseur Doublon/);

  const xmlWithUetr = generateOpaePain001Xml(invoices, DEFAULT_COMMUNE_SETTINGS, {
    msgId: 'TEST-MSG-01',
    creationDateTime: '2026-11-29T10:00:00Z',
    uetrProvider: () => '11111111-2222-4333-8444-555555555555',
  });
  assert.match(xmlWithUetr, /<UETR>11111111-2222-4333-8444-555555555555<\/UETR>/);
});

test('getInvoiceValidationErrors blocks duplicate_blocked, missing city/NPA, mismatched dates and invalid calendar dates', () => {
  const validRef = makeValidQrReference('21000000000313947143000901');
  const invalidInv: ExtractedInvoice = {
    id: 'inv-bad',
    pageStart: 1,
    pageEnd: 1,
    supplierName: 'Fournisseur Test',
    supplierStreet: 'Rue du Lac 10',
    supplierPostalCode: '',
    supplierCity: '',
    supplierIban: SAMPLE_QR_IBAN,
    referenceType: 'QRR',
    paymentReference: validRef,
    invoiceNumber: 'F-10',
    invoiceDate: '2026-02-30', // date impossible
    dueDate: '2026-03-15',
    executionDate: '2026-02-28',
    amount: 120.5,
    currency: 'CHF',
    description: 'Test',
    debitAccount: '3120',
    creditAccount: '2000',
    cresusLabel: 'Fournisseur Test - Prestation',
    status: 'duplicate_blocked',
    duplicateMatch: null,
    confidenceNote: '',
  };

  const errs = getInvoiceValidationErrors(invalidInv);
  assert.ok(errs.some((e) => /Doublon bloquant/i.test(e)));
  assert.ok(errs.some((e) => /Localité du bénéficiaire obligatoire/i.test(e)));
  assert.ok(errs.some((e) => /NPA/i.test(e)));
  assert.ok(errs.some((e) => /Date comptable invalide/i.test(e)));
});

