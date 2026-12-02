import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MCH2_ACCOUNTS } from './mch2Defaults';
import { findMch2AccountBySupplierInLabel, resolveMch2DebitAccount } from './mch2Matcher';
import type { Mch2Account } from './types';

test('findMch2AccountBySupplierInLabel matches supplier included in custom MCH2 account label', () => {
  const customAccounts: Mch2Account[] = [
    ...DEFAULT_MCH2_ACCOUNTS,
    { code: '3120.01', label: 'Romande Energie SA - Eclairage public', category: '31', active: true },
    { code: '3158.02', label: 'Swisscom (Suisse) SA - Téléphonie', category: '31', active: true },
    { code: '3144.05', label: 'Nettoyage Bâtiment par Vaud Nettoyage', category: '31', active: true },
  ];

  const match1 = findMch2AccountBySupplierInLabel('ROMANDE ENERGIE SA', customAccounts);
  assert.equal(match1?.code, '3120.01');

  const match2 = findMch2AccountBySupplierInLabel('Swisscom SA', customAccounts);
  assert.equal(match2?.code, '3158.02');

  const match3 = findMch2AccountBySupplierInLabel('Vaud Nettoyage Sàrl', customAccounts);
  assert.equal(match3?.code, '3144.05');

  const noMatch = findMch2AccountBySupplierInLabel('Boulangerie du Village Sàrl', customAccounts);
  assert.equal(noMatch, null);
});

test('resolveMch2DebitAccount prioritizes MCH2 label supplier match over generic keyword or LLM suggestion', () => {
  const customAccounts: Mch2Account[] = [
    ...DEFAULT_MCH2_ACCOUNTS,
    { code: '3158.09', label: 'Abonnement téléphonie Swisscom', category: '31', active: true },
  ];

  const res = resolveMch2DebitAccount({
    supplierName: 'Swisscom (Suisse) SA',
    text: 'Facture mensuelle téléphonie et internet mairie',
    iban: 'CH9300762011623852957',
    mch2Accounts: customAccounts,
    supplierRules: [],
    llmSuggestedCode: '3130',
  });

  assert.equal(res.code, '3158.09');
  assert.ok(res.reason.includes('3158.09'));
});
