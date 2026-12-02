import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInvoicesFromPageTexts } from './localPdfParser';
import { DEFAULT_COMMUNE_SETTINGS, DEFAULT_MCH2_ACCOUNTS } from './mch2Defaults';
import { computeMod10CheckDigit } from './swissValidation';

function makeQrRef(prefix26: string): string {
  const padded = prefix26.padStart(26, '0').slice(0, 26);
  return padded + String(computeMod10CheckDigit(padded));
}

test('parseInvoicesFromPageTexts groups multi-page invoice and extracts Swiss QR/IBAN/MCH2 fields', () => {
  const qrr1 = makeQrRef('21000000000313947143000901');
  const pages = [
    {
      pageNumber: 1,
      text: [
        'ROMANDE ENERGIE SA',
        'Rue de Lausanne 53, 1110 Morges',
        'FACTURE N° RE-2026-8841 (Page 1 / 2)',
        'Date de facture : 15.11.2026 | Echeance : 15.12.2026',
        'Objet : Consommation electrique eclairage public T3',
        'TOTAL FACTURE : CHF 1 845.60',
      ].join('\n'),
    },
    {
      pageNumber: 2,
      text: [
        'ROMANDE ENERGIE SA — Suite facture RE-2026-8841 (Page 2 / 2)',
        'Section paiement — Swiss QR-facture',
        'CH44 3199 9123 0008 8901 2',
        qrr1,
        'CHF 1 845.60',
      ].join('\n'),
    },
    {
      pageNumber: 3,
      text: [
        'GARAGE DU LEMAN SARL',
        'Route de Lausanne 18, 1028 Preverenges',
        'FACTURE N° GL-2026-309',
        'Date de facture : 18.11.2026 | Echeance : 18.12.2026',
        'Service annuel & pneus hiver vehicule voirie VD 148202',
        'TOTAL A PAYER : CHF 942.50',
        'CH93 0076 2011 6238 5295 7',
        'RF18539007547034',
      ].join('\n'),
    },
  ];

  const invoices = parseInvoicesFromPageTexts({
    pages,
    settings: DEFAULT_COMMUNE_SETTINGS,
    mch2Accounts: DEFAULT_MCH2_ACCOUNTS,
    supplierRules: [],
    paymentDate: '2026-12-05',
  });

  assert.equal(invoices.length, 2);

  assert.equal(invoices[0].pageStart, 1);
  assert.equal(invoices[0].pageEnd, 2);
  assert.equal(invoices[0].supplierIban, 'CH4431999123000889012');
  assert.equal(invoices[0].referenceType, 'QRR');
  assert.equal(invoices[0].paymentReference, qrr1);
  assert.equal(invoices[0].invoiceNumber, 'RE-2026-8841');
  assert.equal(invoices[0].invoiceDate, '2026-12-05');
  assert.equal(invoices[0].executionDate, '2026-12-05');
  assert.equal(invoices[0].amount, 1845.6);
  assert.equal(invoices[0].debitAccount, '3120');
  assert.ok(invoices[0].cresusLabel.includes('ROMANDE ENERGIE SA -'));

  assert.equal(invoices[1].pageStart, 3);
  assert.equal(invoices[1].pageEnd, 3);
  assert.equal(invoices[1].supplierIban, 'CH9300762011623852957');
  assert.equal(invoices[1].referenceType, 'SCOR');
  assert.equal(invoices[1].paymentReference, 'RF18539007547034');
  assert.equal(invoices[1].invoiceDate, '2026-12-05');
  assert.equal(invoices[1].executionDate, '2026-12-05');
  assert.equal(invoices[1].amount, 942.5);
  assert.equal(invoices[1].debitAccount, '3151');
  assert.ok(invoices[1].cresusLabel.includes('GARAGE DU LEMAN SARL -'));
});

test('parseInvoicesFromPageTexts selects custom MCH2 account when supplier name is included in MCH2 label', () => {
  const customAccounts = [
    ...DEFAULT_MCH2_ACCOUNTS,
    {
      code: '3158.04',
      label: 'Swisscom (Suisse) SA - Téléphonie administration',
      category: '31 - Charges de biens et services',
      active: true,
    },
  ];
  const pages = [
    {
      pageNumber: 1,
      text: [
        'Swisscom (Suisse) SA',
        'Alte Tiefenaustrasse 6, 3050 Berne',
        'FACTURE N° SC-2026-4410',
        'Objet : Abonnement téléphonie fixe commune du 01.11.2026 au 30.11.2026',
        'TOTAL A PAYER : CHF 215.40',
        'CH93 0076 2011 6238 5295 7',
      ].join('\n'),
    },
  ];

  const invoices = parseInvoicesFromPageTexts({
    pages,
    settings: DEFAULT_COMMUNE_SETTINGS,
    mch2Accounts: customAccounts,
    supplierRules: [],
    paymentDate: '2026-12-10',
  });

  assert.equal(invoices.length, 1);
  assert.equal(invoices[0].debitAccount, '3158.04');
  assert.ok(invoices[0].cresusLabel.includes('Swisscom (Suisse) SA -'));
  assert.ok(invoices[0].cresusLabel.includes('du 01.11.2026 au 30.11.2026'));
});

test('parseInvoicesFromPageTexts ignores invoice header and debtor address in favor of Payable à creditor block', () => {
  const qrr = makeQrRef('10444322539206932950681840');
  const pages = [
    {
      pageNumber: 1,
      text: [
        '2 N° Facture 3214876',
        'Commune de Vugelles-La Mothe',
        '1er étage Gauche',
        '1431 Vugelies-La Mothe',
        'Entretien installation chauffage bâtiment communal octobre 2026',
        'Total CHF 59.00',
        'Section paiement',
        'Compte / Payable à',
        'CH60 3076 7000 S526 9780 9',
        'Chauffage Nord Vaudois Sàrl',
        'Rue du Lac 14',
        '1400 Yverdon-les-Bains',
        'Référence',
        qrr,
        'Payable par',
        'Commune de Vugelles-La Mothe',
        '1431 Vugelles-La Mothe',
      ].join('\n'),
    },
  ];

  const invoices = parseInvoicesFromPageTexts({
    pages,
    settings: DEFAULT_COMMUNE_SETTINGS,
    mch2Accounts: DEFAULT_MCH2_ACCOUNTS,
    supplierRules: [],
    paymentDate: '2026-12-02',
  });

  assert.equal(invoices.length, 1);
  assert.equal(invoices[0].supplierName, 'Chauffage Nord Vaudois Sàrl');
  assert.equal(invoices[0].supplierStreet, 'Rue du Lac 14');
  assert.equal(invoices[0].supplierPostalCode, '1400');
  assert.equal(invoices[0].supplierCity, 'Yverdon-les-Bains');
  assert.equal(invoices[0].invoiceNumber, '3214876');
});
