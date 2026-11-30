import type { Mch2Account } from './types';

function inferMch2Category(code: string): string {
  const clean = code.trim();
  if (clean.startsWith('1')) return '1 - Actifs';
  if (clean.startsWith('2')) return '2 - Passifs (Dettes)';
  if (clean.startsWith('30')) return '30 - Charges de personnel';
  if (clean.startsWith('31')) return '31 - Charges de biens et services';
  if (clean.startsWith('36')) return '36 - Transferts';
  if (clean.startsWith('3')) return '3 - Charges communales';
  if (clean.startsWith('4')) return '4 - Revenus';
  if (clean.startsWith('5')) return '5 - Dépenses d’investissement';
  if (clean.startsWith('6')) return '6 - Recettes d’investissement';
  return 'Plan comptable personnalisé';
}

export function decodeWindowsOrUtf8Buffer(raw: Uint8Array | Buffer): string {
  // Retirer éventuel BOM UTF-8
  let bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bytes = bytes.slice(3);
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Repli automatique sur l'encodage Windows-1252 (ANSI) des exports Crésus / Excel Windows
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * Analyse un fichier texte à tabulation Windows (CRLF, UTF-8 ou Windows-1252)
 * contenant le plan comptable personnalisé de la commune :
 * Format attendu : <Numéro de compte>\t<Libellé>[\t<Catégorie>]
 */
export function parseMch2WindowsTabTxt(input: Uint8Array | Buffer | string): Mch2Account[] {
  const text = typeof input === 'string' ? input.replace(/^\uFEFF/, '') : decodeWindowsOrUtf8Buffer(input);
  const lines = text.split(/\r\n|\n|\r/);
  const accountsMap = new Map<string, Mch2Account>();

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    // Séparateur prioritaire : tabulation Windows (\t)
    let cols = rawLine.split('\t').map((c) => c.trim().replace(/^"|"$/g, ''));
    if (cols.length < 2 && rawLine.includes(';')) {
      cols = rawLine.split(';').map((c) => c.trim().replace(/^"|"$/g, ''));
    }
    if (cols.length < 2) continue;

    const code = cols[0];
    const label = cols[1];
    const category = cols[2] || '';

    if (!code || !label) continue;

    // Ignorer la ligne d'en-tête éventuelle
    if (
      i === 0 &&
      /^(compte|n°|no\.?|num[eé]ro|code)/i.test(code) &&
      /^(libell[eé]|intitul[eé]|d[eé]signation|nom|label)/i.test(label)
    ) {
      continue;
    }

    // Nettoyer le code (autoriser chiffres, points, lettres ex: 3120 ou 3120.01)
    if (!/^[A-Za-z0-9._-]{2,20}$/.test(code)) continue;

    accountsMap.set(code, {
      code,
      label,
      category: category || inferMch2Category(code),
      active: true,
    });
  }

  return Array.from(accountsMap.values());
}
