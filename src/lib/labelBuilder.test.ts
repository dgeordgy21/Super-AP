import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCresusAccountingLabel, buildFileShortDescription } from './labelBuilder';

test('buildCresusAccountingLabel adapts previous invoice label for recurring period/acompte', () => {
  const res = buildCresusAccountingLabel({
    supplierNameBvr: 'Romande Energie SA',
    pageText: `ROMANDE ENERGIE SA
Facture N° RE-2026-9912
Objet : Consommation éclairage public du 01.10.2026 au 31.12.2026
Total CHF 1845.60
Section paiement
Compte / Payable à : CH4431999123000889012`,
    previousInvoice: {
      debitAccount: '3120',
      description: 'Eclairage public du 01.07.2026 au 30.09.2026',
      cresusLabel: 'Romande Energie SA - Eclairage public du 01.07.2026 au 30.09.2026',
    },
    amount: 1845.6,
    currency: 'CHF',
  });

  assert.equal(res.adaptedFromPrevious, true);
  assert.equal(
    res.cresusLabel,
    'Romande Energie SA - Eclairage public du 01.10.2026 au 31.12.2026',
  );
  assert.equal(
    res.description,
    'Romande Energie SA - Eclairage public du 01.10.2026 au 31.12.2026 CHF 1845.60',
  );
});

test('buildCresusAccountingLabel applies BVR supplier + middle body pattern for non-recurring invoice', () => {
  const res = buildCresusAccountingLabel({
    supplierNameBvr: 'Garage du Léman Sàrl',
    pageText: `GARAGE DU LEMAN SARL
Route Suisse 18, 1180 Rolle
Facture N° GL-2026-4410
Objet : Service complet et changement pneus véhicule voirie
Total à payer : CHF 942.50
Section paiement
Compte / Payable à : CH5809000000100045678`,
    previousInvoice: null,
    amount: 942.5,
    currency: 'CHF',
  });

  assert.equal(res.adaptedFromPrevious, false);
  assert.equal(
    res.cresusLabel,
    'Garage du Léman Sàrl - Service complet et changement pneus véhicule voirie',
  );
  assert.ok(res.description.includes('Garage du Léman Sàrl'));
  assert.ok(res.description.endsWith('CHF 942.50'));
});

test('buildFileShortDescription derives main label elements + CHF amount cleanly', () => {
  assert.equal(
    buildFileShortDescription({
      cresusLabel: 'Romande Energie SA - Eclairage public T3',
      amount: 1845.6,
      currency: 'CHF',
    }),
    'Romande Energie SA - Eclairage public T3 CHF 1845.60',
  );
});

test('buildCresusAccountingLabel never leaks === QR-FACTURE SUISSE DECODEE === into labels', () => {
  const res = buildCresusAccountingLabel({
    supplierNameBvr: 'FBF Facilities Services SA',
    pageText: `=== QR-FACTURE SUISSE DECODEE ===
Payable à : FBF Facilities Services SA
Rue : Rue Edouard-Verdan 2
NPA Localité : 1400 Yverdon-les-Bains
IBAN : CH0730767000H55537777
--- PAGE ---
FBF Facilities Services SA
Nettoyage locaux communaux octobre 2026
Total CHF 194.60`,
    natureHint: '=== QR-FACTURE SUISSE DECODEE ===',
    amount: 194.6,
    currency: 'CHF',
  });

  assert.doesNotMatch(res.cresusLabel, /QR-FACTURE SUISSE/i);
  assert.doesNotMatch(res.description, /QR-FACTURE SUISSE/i);
  assert.ok(res.cresusLabel.includes('Nettoyage locaux communaux'));
});
