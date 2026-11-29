import React, { useEffect, useState } from 'react';
import { Check, Plus, Trash2, Search } from 'lucide-react';
import { validateIban } from '../lib/swissValidation';
import type { CommuneSettings, Mch2Account } from '../lib/types';

interface SettingsViewProps {
  settings: CommuneSettings;
  accounts: Mch2Account[];
  onSaveSettings: (updated: CommuneSettings) => Promise<void>;
  onAddAccount: (acc: Mch2Account) => Promise<void>;
  onDeleteAccount: (code: string) => Promise<void>;
}

export function SettingsView({
  settings,
  accounts,
  onSaveSettings,
  onAddAccount,
  onDeleteAccount,
}: SettingsViewProps) {
  const [form, setForm] = useState<CommuneSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [accountQuery, setAccountQuery] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newCategory, setNewCategory] = useState('31 - Charges de biens et services');

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const ibanCheck = validateIban(form.iban);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    setSavedBanner(false);
    try {
      await onSaveSettings(form);
      setSavedBanner(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Erreur lors de la sauvegarde');
    } finally {
      setSaving(false);
    }
  };

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCode.trim() || !newLabel.trim()) return;
    await onAddAccount({
      code: newCode.trim(),
      label: newLabel.trim(),
      category: newCategory,
      active: true,
    });
    setNewCode('');
    setNewLabel('');
  };

  const filteredAccounts = accounts.filter((acc) => {
    const q = accountQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      acc.code.toLowerCase().includes(q) ||
      acc.label.toLowerCase().includes(q) ||
      acc.category.toLowerCase().includes(q)
    );
  });

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-8 space-y-8">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">
          Paramètres communaux, Crésus &amp; Plan comptable MCH2
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Ces paramètres sont conservés dans la base SQLite locale pour pré-remplir vos ordres PostFinance OPAE et
          vos écritures Crésus Comptabilité.
        </p>
      </div>

      {/* Formulaire Commune & Crésus */}
      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Identité de la commune &amp; compte PostFinance
            </h2>

            <div>
              <label htmlFor="cfg-commune" className="block text-xs font-medium text-slate-700 mb-1">
                Nom officiel de la commune
              </label>
              <input
                id="cfg-commune"
                type="text"
                required
                value={form.communeName}
                onChange={(e) => setForm({ ...form, communeName: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
              />
            </div>

            <div>
              <label htmlFor="cfg-street" className="block text-xs font-medium text-slate-700 mb-1">
                Adresse de l’administration communale
              </label>
              <input
                id="cfg-street"
                type="text"
                value={form.street}
                onChange={(e) => setForm({ ...form, street: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label htmlFor="cfg-npa" className="block text-xs font-medium text-slate-700 mb-1">
                  NPA
                </label>
                <input
                  id="cfg-npa"
                  type="text"
                  value={form.postalCode}
                  onChange={(e) => setForm({ ...form, postalCode: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
                />
              </div>
              <div className="col-span-2">
                <label htmlFor="cfg-city" className="block text-xs font-medium text-slate-700 mb-1">
                  Localité (Vaud)
                </label>
                <input
                  id="cfg-city"
                  type="text"
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="cfg-iban" className="block text-xs font-medium text-slate-700 mb-1">
                  IBAN débiteur PostFinance (OPAE)
                </label>
                <input
                  id="cfg-iban"
                  type="text"
                  required
                  value={form.iban}
                  onChange={(e) => setForm({ ...form, iban: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
                />
                <p className={`text-xs mt-1 ${ibanCheck.valid ? 'text-emerald-800' : 'text-amber-700'}`}>
                  {ibanCheck.valid ? 'IBAN débiteur valide' : ibanCheck.error}
                </p>
              </div>
              <div>
                <label htmlFor="cfg-bic" className="block text-xs font-medium text-slate-700 mb-1">
                  BIC / SWIFT
                </label>
                <input
                  id="cfg-bic"
                  type="text"
                  value={form.bic}
                  onChange={(e) => setForm({ ...form, bic: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
                />
              </div>
            </div>
          </div>

          <div className="space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Format d’import Crésus Comptabilité (.txt)
            </h2>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="cfg-credit" className="block text-xs font-medium text-slate-700 mb-1">
                  Compte crédit par défaut
                </label>
                <input
                  id="cfg-credit"
                  type="text"
                  value={form.defaultCreditAccount}
                  onChange={(e) => setForm({ ...form, defaultCreditAccount: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
                />
                <p className="text-xs text-slate-500 mt-1">
                  Ex. 2000 (Créanciers) ou 1010 (PostFinance)
                </p>
              </div>

              <div>
                <label htmlFor="cfg-year" className="block text-xs font-medium text-slate-700 mb-1">
                  Exercice comptable
                </label>
                <input
                  id="cfg-year"
                  type="number"
                  value={form.fiscalYear}
                  onChange={(e) => setForm({ ...form, fiscalYear: Number(e.target.value) || 2026 })}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="cfg-sep" className="block text-xs font-medium text-slate-700 mb-1">
                  Séparateur de colonnes Crésus
                </label>
                <select
                  id="cfg-sep"
                  value={form.cresusSeparator}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      cresusSeparator: e.target.value === 'semicolon' ? 'semicolon' : 'tab',
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
                >
                  <option value="tab">Tabulation (\t) — Crésus</option>
                  <option value="semicolon">Point-virgule (;) — CSV</option>
                </select>
              </div>

              <div>
                <label htmlFor="cfg-datefmt" className="block text-xs font-medium text-slate-700 mb-1">
                  Format des dates
                </label>
                <select
                  id="cfg-datefmt"
                  value={form.cresusDateFormat}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      cresusDateFormat: e.target.value as CommuneSettings['cresusDateFormat'],
                    })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
                >
                  <option value="DD.MM.YYYY">JJ.MM.AAAA (Suisse)</option>
                  <option value="DD/MM/YYYY">JJ/MM/AAAA</option>
                  <option value="YYYY-MM-DD">AAAA-MM-JJ</option>
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-sm text-slate-700 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={form.cresusIncludeHeader}
                onChange={(e) => setForm({ ...form, cresusIncludeHeader: e.target.checked })}
                className="w-4 h-4 rounded border-slate-300 text-emerald-900 focus:ring-emerald-800"
              />
              <span>Inclure une ligne d’en-tête (Date, Débit, Crédit, Pièce, Libellé, Montant)</span>
            </label>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            {savedBanner && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-800">
                <Check className="w-4 h-4" aria-hidden="true" />
                <span>Paramètres enregistrés dans la base locale.</span>
              </span>
            )}
            {saveError && <span className="text-xs font-medium text-red-700">{saveError}</span>}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-sm font-medium text-white bg-emerald-900 hover:bg-emerald-950 rounded-md transition-colors cursor-pointer whitespace-nowrap"
          >
            {saving ? 'Enregistrement…' : 'Enregistrer les paramètres'}
          </button>
        </div>
      </form>

      {/* Plan comptable MCH2 */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Plan comptable MCH2 ({accounts.length} comptes)
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Utilisé par l’analyse automatique et l’autocomplétion lors de la validation des factures.
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" aria-hidden="true" />
            <input
              type="search"
              aria-label="Rechercher un compte MCH2"
              placeholder="Filtrer par n° ou libellé…"
              value={accountQuery}
              onChange={(e) => setAccountQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>
        </div>

        <form onSubmit={handleAddAccount} className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2">
          <div className="sm:col-span-2">
            <label htmlFor="acc-code" className="sr-only">
              Numéro de compte MCH2
            </label>
            <input
              id="acc-code"
              type="text"
              placeholder="N° (ex. 3145)"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
            />
          </div>
          <div className="sm:col-span-5">
            <label htmlFor="acc-label" className="sr-only">
              Libellé du compte
            </label>
            <input
              id="acc-label"
              type="text"
              placeholder="Libellé du compte communal…"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>
          <div className="sm:col-span-3">
            <label htmlFor="acc-cat" className="sr-only">
              Catégorie MCH2
            </label>
            <select
              id="acc-cat"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="1 - Actifs (Trésorerie)">1 - Actifs</option>
              <option value="2 - Passifs (Dettes)">2 - Passifs</option>
              <option value="31 - Charges de biens et services">31 - Biens et services</option>
              <option value="36 - Transferts">36 - Transferts</option>
              <option value="5 - Dépenses d’investissement">5 - Investissements</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Ajouter</span>
            </button>
          </div>
        </form>

        <div className="border border-slate-200 rounded-md overflow-hidden max-h-[420px] overflow-y-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
              <tr>
                <th className="py-2.5 px-3 font-semibold">Compte</th>
                <th className="py-2.5 px-3 font-semibold">Libellé MCH2</th>
                <th className="py-2.5 px-3 font-semibold">Catégorie</th>
                <th className="py-2.5 px-3 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredAccounts.map((acc) => (
                <tr key={acc.code} className="hover:bg-slate-50">
                  <td className="py-2 px-3 font-mono font-medium text-slate-900">{acc.code}</td>
                  <td className="py-2 px-3 text-slate-800">{acc.label}</td>
                  <td className="py-2 px-3 text-xs text-slate-500">{acc.category}</td>
                  <td className="py-2 px-3 text-right">
                    <button
                      type="button"
                      aria-label={`Supprimer le compte ${acc.code}`}
                      onClick={() => onDeleteAccount(acc.code)}
                      className="p-1 text-slate-400 hover:text-red-700 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
