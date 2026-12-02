import type { Mch2Account, ProcessedInvoiceRecord } from './types';

const LEGAL_SUFFIXES = new Set([
  'sa',
  'sarl',
  'gmbh',
  'ag',
  'snc',
  'scs',
  'cie',
  'co',
  'ltd',
  'inc',
  'ets',
  'etablissements',
  'maison',
  'entreprise',
  'bureau',
  'atelier',
  'groupe',
]);

const STOP_WORDS = new Set([
  'de',
  'du',
  'des',
  'la',
  'le',
  'les',
  'et',
  'ou',
  'en',
  'au',
  'aux',
  'sur',
  'sous',
  'par',
  'pour',
  'avec',
  'sans',
  'chez',
  'commune',
  'communal',
  'communale',
  'canton',
  'vaud',
  'suisse',
  'swiss',
  'romand',
  'romande',
  'services',
  'service',
  'fournitures',
  'fourniture',
  'divers',
  'diverses',
  'autres',
  'autre',
  'general',
  'generale',
]);

export const MCH2_KEYWORD_RULES: Array<{ pattern: RegExp; code: string; fallbackKeywords: string[] }> = [
  {
    pattern: /(?:eclairage|éclair|electric|électri|energie|énergie|chauffage|mazout|gaz|eau\s+potable|romande\s+energie|groupe\s+e|seic)/i,
    code: '3120',
    fallbackKeywords: ['energie', 'electricite', 'eau', 'chauffage', 'eclairage'],
  },
  {
    pattern: /(?:vehicule|véhicule|garage|pneu|vidange|carburant|voirie|tracteur|machine)/i,
    code: '3151',
    fallbackKeywords: ['vehicule', 'machine', 'voirie', 'entretien'],
  },
  {
    pattern: /(?:papeterie|papier|classeur|toner|fourniture|bureau|greffe)/i,
    code: '3100',
    fallbackKeywords: ['bureau', 'papeterie', 'fournitures'],
  },
  {
    pattern: /(?:imprim|publication|feuille\s+des\s+avis|annonce)/i,
    code: '3101',
    fallbackKeywords: ['imprime', 'publication'],
  },
  {
    pattern: /(?:logiciel|licence|abonnement\s+it|microsoft|cresus|cloud|saas)/i,
    code: '3118',
    fallbackKeywords: ['licence', 'logiciel', 'informatique'],
  },
  {
    pattern: /(?:informatique|ordinateur|imprimante|serveur|téléphonie|telephonie|maintenance\s+it|swisscom|sunrise|salt)/i,
    code: '3158',
    fallbackKeywords: ['informatique', 'telephonie', 'telephone'],
  },
  {
    pattern: /(?:nettoyage|conciergerie|college|collège|batiment|bâtiment|toiture|menuiserie|peinture)/i,
    code: '3144',
    fallbackKeywords: ['batiment', 'conciergerie', 'nettoyage', 'entretien'],
  },
  {
    pattern: /(?:route|enrobe|enrobé|deneigement|déneigement|trottoir|signalisation)/i,
    code: '3141',
    fallbackKeywords: ['route', 'voirie', 'genie civil'],
  },
  {
    pattern: /(?:egout|égout|epuration|épuration|canalisation|step)/i,
    code: '3143',
    fallbackKeywords: ['epuration', 'egout', 'canalisation'],
  },
  {
    pattern: /(?:honoraire|geometre|géomètre|architecte|ingenieur|ingénieur|avocat|fiduciaire|notaire|expert)/i,
    code: '3132',
    fallbackKeywords: ['honoraire', 'prestation', 'tiers', 'conseil'],
  },
  {
    pattern: /(?:assurance|eca|rc\s|responsabilite\s+civile)/i,
    code: '3134',
    fallbackKeywords: ['assurance', 'prime'],
  },
  {
    pattern: /(?:poste|affranchissement|timbre|port)/i,
    code: '3180',
    fallbackKeywords: ['poste', 'communication', 'port'],
  },
];

export function normalizeSearchText(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripSwissLegalSuffix(supplierName: string): string {
  const tokens = normalizeSearchText(supplierName)
    .split(' ')
    .filter((t) => t.length > 0 && !LEGAL_SUFFIXES.has(t));
  return tokens.join(' ').trim();
}

function getDistinctiveTokens(text: string): string[] {
  return normalizeSearchText(text)
    .split(' ')
    .filter((t) => t.length >= 3 && !LEGAL_SUFFIXES.has(t) && !STOP_WORDS.has(t));
}

/**
 * Recherche dans le plan comptable MCH2 si un libellé de compte inclut le nom du fournisseur
 * (ex: "3120.01 Romande Energie - Eclairage", "3158.02 Swisscom SA", "3144.10 Vaud Nettoyage").
 */
export function findMch2AccountBySupplierInLabel(
  supplierName: string,
  mch2Accounts: Mch2Account[],
): Mch2Account | null {
  const cleanSupplier = stripSwissLegalSuffix(supplierName);
  if (cleanSupplier.length < 3) return null;

  const supplierTokens = getDistinctiveTokens(cleanSupplier);
  const activeAccounts = mch2Accounts.filter((a) => a.active);

  let bestAccount: Mch2Account | null = null;
  let bestScore = 0;

  for (const acc of activeAccounts) {
    const cleanLabel = normalizeSearchText(acc.label);
    if (!cleanLabel) continue;

    let score = 0;

    // 1. Correspondance directe du nom complet du fournisseur (sans SA/Sàrl) dans le libellé MCH2
    const escapedFull = cleanSupplier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fullWordRegex = new RegExp(`(?:^|\\s)${escapedFull}(?:\\s|$)`);
    if (fullWordRegex.test(cleanLabel)) {
      score = 200 + cleanSupplier.length;
    } else if (cleanSupplier.length >= 5 && cleanLabel.includes(cleanSupplier)) {
      score = 150 + cleanSupplier.length;
    } else if (supplierTokens.length > 0) {
      // 2. Correspondance par mots distinctifs du fournisseur présents en mots entiers dans le libellé MCH2
      const labelTokens = new Set(cleanLabel.split(' '));
      const matchedTokens = supplierTokens.filter((t) => labelTokens.has(t));

      if (supplierTokens.length === 1 && matchedTokens.length === 1 && matchedTokens[0].length >= 4) {
        score = 90 + matchedTokens[0].length;
      } else if (supplierTokens.length >= 2 && matchedTokens.length >= 2) {
        const ratio = matchedTokens.length / supplierTokens.length;
        score = Math.round(70 + ratio * 50 + matchedTokens.join('').length);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestAccount = acc;
    }
  }

  return bestScore >= 90 ? bestAccount : null;
}

/**
 * Sélectionne les comptes MCH2 les plus pertinents pour le prompt Ollama
 * sans dépasser la fenêtre de contexte, en garantissant l'inclusion des comptes
 * dont le libellé mentionne un fournisseur ou des mots-clés du lot OCR.
 */
export function selectRelevantMch2AccountsForPrompt(
  mch2Accounts: Mch2Account[],
  pagesText: string,
  maxCount = 180,
): Mch2Account[] {
  const active = mch2Accounts.filter((a) => a.active);
  if (active.length <= maxCount) return active;

  const normPages = normalizeSearchText(pagesText);
  const pageWordSet = new Set(normPages.split(' ').filter((w) => w.length >= 4 && !STOP_WORDS.has(w)));

  const scored = active.map((acc) => {
    const labelTokens = getDistinctiveTokens(acc.label);
    let score = 0;
    for (const tok of labelTokens) {
      if (tok.length >= 4 && pageWordSet.has(tok)) {
        score += 30;
      }
    }
    if (acc.code.startsWith('31') || acc.code.startsWith('30') || acc.code.startsWith('5')) {
      score += 10;
    } else if (acc.code.startsWith('3')) {
      score += 5;
    }
    return { acc, score };
  });

  scored.sort((a, b) => b.score - a.score || a.acc.code.localeCompare(b.acc.code));
  return scored.slice(0, maxCount).map((s) => s.acc);
}

/**
 * Détermine le compte de débit MCH2 avec la hiérarchie métier vaudoise :
 * 1) Règle fournisseur apprise (supplierRules)
 * 2) Fournisseur explicitement inclus dans un libellé du plan comptable MCH2
 * 3) Compte utilisé lors de la facture précédente (si dépense récurrente / période / acompte)
 * 4) Suggestion valide du modèle Ollama (si présente et active)
 * 5) Règles mots-clés MCH2 standard + correspondance lexicale sur les libellés MCH2 personnalisés
 * 6) Compte par défaut (3130 ou premier compte de charges 31xx/3xxx)
 */
export function resolveMch2DebitAccount(params: {
  supplierName: string;
  text: string;
  iban: string;
  mch2Accounts: Mch2Account[];
  supplierRules: Array<{
    supplierKey: string;
    supplierName: string;
    debitAccount: string;
    defaultDescription: string;
  }>;
  previousInvoice?: Pick<ProcessedInvoiceRecord, 'debitAccount'> | null;
  isRecurringOrPeriod?: boolean;
  llmSuggestedCode?: string;
}): { code: string; reason: string; descriptionHint?: string } {
  const activeAccounts = params.mch2Accounts.filter((a) => a.active);
  const activeMap = new Map(activeAccounts.map((a) => [a.code, a]));

  // 1. Règle fournisseur apprise
  const normSupplier = params.supplierName.trim().toUpperCase();
  const matchedRule = params.supplierRules.find((r) => {
    const ruleName = r.supplierName.trim().toUpperCase();
    if (ruleName === normSupplier) return true;
    if (params.iban && r.supplierKey === params.iban && normSupplier && ruleName) {
      const firstWord = normSupplier.split(/\s+/)[0];
      return firstWord.length >= 3 && ruleName.includes(firstWord);
    }
    return false;
  });
  if (matchedRule && (activeMap.size === 0 || activeMap.has(matchedRule.debitAccount))) {
    return {
      code: matchedRule.debitAccount,
      reason: `Règle fournisseur enregistrée (${matchedRule.debitAccount})`,
      descriptionHint: matchedRule.defaultDescription,
    };
  }

  // 2. Nom du fournisseur inclus dans le libellé d'un compte MCH2 (règle 21)
  const labelMatchedAccount = findMch2AccountBySupplierInLabel(params.supplierName, activeAccounts);
  if (labelMatchedAccount) {
    return {
      code: labelMatchedAccount.code,
      reason: `Fournisseur reconnu dans le libellé MCH2 (${labelMatchedAccount.code} — ${labelMatchedAccount.label})`,
    };
  }

  // 3. Réutilisation du compte de la dernière facture si dépense récurrente / période / acompte
  if (
    params.isRecurringOrPeriod &&
    params.previousInvoice?.debitAccount &&
    activeMap.has(params.previousInvoice.debitAccount)
  ) {
    return {
      code: params.previousInvoice.debitAccount,
      reason: `Reprise du compte de la facture précédente (${params.previousInvoice.debitAccount})`,
    };
  }

  // 4. Suggestion valide d'Ollama si active dans le plan comptable
  const cleanLlmCode = (params.llmSuggestedCode || '').trim();
  if (cleanLlmCode && activeMap.has(cleanLlmCode)) {
    return {
      code: cleanLlmCode,
      reason: `Compte suggéré par Ollama (${cleanLlmCode})`,
    };
  }

  // 5. Mots-clés MCH2 standard ou correspondance lexicale avec le plan comptable importé
  const combined = `${params.supplierName} ${params.text}`;
  for (const rule of MCH2_KEYWORD_RULES) {
    if (rule.pattern.test(combined)) {
      if (activeMap.has(rule.code)) {
        return {
          code: rule.code,
          reason: `Imputation MCH2 standard (${rule.code})`,
        };
      }
      // Si le plan comptable personnalisé utilise d'autres numéros, chercher par mots-clés dans ses libellés
      const customMatch = activeAccounts.find((acc) => {
        const lbl = normalizeSearchText(acc.label);
        return rule.fallbackKeywords.some((kw) => lbl.includes(kw));
      });
      if (customMatch) {
        return {
          code: customMatch.code,
          reason: `Imputation via libellé MCH2 (${customMatch.code} — ${customMatch.label})`,
        };
      }
    }
  }

  // 6. Correspondance lexicale générale entre texte de la facture et libellés MCH2 (comptes de charges 3xxx/5xxx)
  const textTokens = new Set(getDistinctiveTokens(combined).filter((t) => t.length >= 5));
  let bestLexAccount: Mch2Account | null = null;
  let bestLexScore = 0;
  for (const acc of activeAccounts) {
    if (!acc.code.startsWith('3') && !acc.code.startsWith('5')) continue;
    const accTokens = getDistinctiveTokens(acc.label).filter((t) => t.length >= 5);
    const matches = accTokens.filter((t) => textTokens.has(t)).length;
    if (matches > bestLexScore) {
      bestLexScore = matches;
      bestLexAccount = acc;
    }
  }
  if (bestLexAccount && bestLexScore >= 2) {
    return {
      code: bestLexAccount.code,
      reason: `Imputation par libellé MCH2 (${bestLexAccount.code} — ${bestLexAccount.label})`,
    };
  }

  // Fallback
  const fallback =
    (activeMap.has('3130') ? '3130' : undefined) ||
    activeAccounts.find((a) => a.code.startsWith('31'))?.code ||
    activeAccounts[0]?.code ||
    '3130';
  return {
    code: fallback,
    reason: `Compte par défaut (${fallback})`,
  };
}
