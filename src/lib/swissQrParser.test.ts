import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSwissQrCodePayload } from './swissQrParser';

test('parseSwissQrCodePayload decodes structured (S) Swiss QR-bill with QRR reference', () => {
  const payload = [
    'SPC',
    '0200',
    '1',
    'CH4431999123000889012',
    'S',
    'Romande Energie SA',
    'Rue de Lausanne',
    '53',
    '1110',
    'Morges',
    'CH',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '1845.60',
    'CHF',
    'S',
    'Commune de Mont-sur-Vaud',
    'Place de la Maison de Commune',
    '1',
    '1110',
    'Morges',
    'CH',
    'QRR',
    '210000000003139471430009017',
    'Eclairage public T3',
    'EPD',
  ].join('\n');

  const qr = parseSwissQrCodePayload(payload);
  assert.ok(qr);
  assert.equal(qr.iban, 'CH4431999123000889012');
  assert.equal(qr.isQrIban, true);
  assert.equal(qr.creditorName, 'Romande Energie SA');
  assert.equal(qr.creditorStreet, 'Rue de Lausanne 53');
  assert.equal(qr.creditorPostalCode, '1110');
  assert.equal(qr.creditorCity, 'Morges');
  assert.equal(qr.amount, 1845.6);
  assert.equal(qr.currency, 'CHF');
  assert.equal(qr.referenceType, 'QRR');
  assert.equal(qr.paymentReference, '210000000003139471430009017');
  assert.equal(qr.unstructuredMessage, 'Eclairage public T3');
});

test('parseSwissQrCodePayload decodes combined (K) Swiss QR-bill with SCOR reference', () => {
  const payload = [
    'SPC',
    '0200',
    '1',
    'CH5809000000100045678',
    'K',
    'Garage du Leman Sarl',
    'Route Suisse 18',
    '1180 Rolle',
    '',
    '',
    'CH',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '942.50',
    'CHF',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    'SCOR',
    'RF18539007547034',
    'Service vehicule voirie',
    'EPD',
  ].join('\n');

  const qr = parseSwissQrCodePayload(payload);
  assert.ok(qr);
  assert.equal(qr.iban, 'CH5809000000100045678');
  assert.equal(qr.isQrIban, false);
  assert.equal(qr.creditorPostalCode, '1180');
  assert.equal(qr.creditorCity, 'Rolle');
  assert.equal(qr.referenceType, 'SCOR');
  assert.equal(qr.paymentReference, 'RF18539007547034');
});

test('parseSwissQrCodePayload rejects non-Swiss-QR payloads', () => {
  assert.equal(parseSwissQrCodePayload('https://example.com'), null);
});
