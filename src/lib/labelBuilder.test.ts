import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCresusAccountingLabel } from './labelBuilder';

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
  });

  assert.equal(res.adaptedFromPrevious, true);
  assert.equal(
    res.cresusLabel,
    'Romande Energie SA - Eclairage public du 01.10.2026 au 31.12.2026',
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
  });

  assert.equal(res.adaptedFromPrevious, false);
  assert.equal(
    res.cresusLabel,
    'Garage du Léman Sàrl - Service complet et changement pneus véhicule voirie',
  );
});
