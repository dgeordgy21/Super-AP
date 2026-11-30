import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMch2WindowsTabTxt } from './mch2Import';

test('parseMch2WindowsTabTxt parses CRLF UTF-8 BOM Windows tab files and skips header', () => {
  const txt =
    '\uFEFFCompte\tLibellé\r\n' +
    '3120\tEau, énergie et chauffage\r\n' +
    '3144\tEntretien bâtiments\t31 - Bâtiments\r\n' +
    '5040\tInvestissements scolaires\r\n';

  const accounts = parseMch2WindowsTabTxt(txt);
  assert.equal(accounts.length, 3);
  assert.deepEqual(accounts[0], {
    code: '3120',
    label: 'Eau, énergie et chauffage',
    category: '31 - Charges de biens et services',
    active: true,
  });
  assert.equal(accounts[1].category, '31 - Bâtiments');
  assert.equal(accounts[2].category, '5 - Dépenses d’investissement');
});

test('parseMch2WindowsTabTxt decodes Windows-1252 (ANSI) French accents cleanly', () => {
  // "3100\tMatériel & fournitures d'électricité\r\n" en Windows-1252 (é = 0xE9)
  const raw = Buffer.from([
    0x33, 0x31, 0x30, 0x30, 0x09, // 3100\t
    0x4d, 0x61, 0x74, 0xe9, 0x72, 0x69, 0x65, 0x6c, 0x20, 0xe9, 0x6c, 0x65, 0x63, // Matériel élec
    0x0d, 0x0a,
  ]);
  const accounts = parseMch2WindowsTabTxt(raw);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].code, '3100');
  assert.equal(accounts[0].label, 'Matériel élec');
});
