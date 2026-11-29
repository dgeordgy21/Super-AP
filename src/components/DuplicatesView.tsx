import React, { useState } from 'react';
import { Search, Trash2, ShieldCheck } from 'lucide-react';
import type { ProcessedInvoiceRecord } from '../lib/types';

interface DuplicatesViewProps {
  records: ProcessedInvoiceRecord[];
  onDeleteRecord: (id: number) => Promise<void>;
  onClearAll: () => Promise<void>;
}

export function DuplicatesView({ records, onDeleteRecord, onClearAll }: DuplicatesViewProps) {
  const [query, setQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const filtered = records.filter((rec) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      rec.supplierName.toLowerCase().includes(q) ||
      rec.invoiceNumber.toLowerCase().includes(q) ||
      rec.supplierIban.toLowerCase().includes(q) ||
      rec.description.toLowerCase().includes(q) ||
      rec.batchRef.toLowerCase().includes(q)
    );
  });

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Registre anti-doublons (empreintes légères)
          </h1>
          <p className="mt-1 text-sm text-slate-600 max-w-2xl">
            Seules les empreintes de contrôle (IBAN, référence QR, numéro de facture, montant et date) sont
            conservées dans SQLite pour bloquer les doubles saisies. Aucun fichier PDF n’est stocké sur le serveur.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!confirmClear ? (
            <button
              type="button"
              disabled={records.length === 0}
              onClick={() => setConfirmClear(true)}
              className="px-3.5 py-2 text-xs font-medium text-red-800 bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-40 rounded-md cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              Vider le registre
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  await onClearAll();
                  setConfirmClear(false);
                }}
                className="px-3 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer whitespace-nowrap"
              >
                Confirmer la suppression
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md cursor-pointer"
              >
                Annuler
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
            <ShieldCheck className="w-4 h-4 text-emerald-800" aria-hidden="true" />
            <span className="tabular-nums">{records.length} empreinte(s) enregistrée(s) · 0 PDF stocké</span>
          </div>

          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" aria-hidden="true" />
            <input
              type="search"
              aria-label="Rechercher dans le registre des doublons"
              placeholder="Rechercher fournisseur, IBAN, n° facture…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-md">
            Aucune empreinte ne correspond à votre recherche.
          </div>
        ) : (
          <div className="border border-slate-200 rounded-md overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">Traitée le</th>
                  <th className="py-2.5 px-3 font-semibold">Fournisseur</th>
                  <th className="py-2.5 px-3 font-semibold">N° Facture</th>
                  <th className="py-2.5 px-3 font-semibold">Date facture</th>
                  <th className="py-2.5 px-3 font-semibold">MCH2</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Montant</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filtered.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                      {rec.processedAt.slice(0, 10)}
                      <span className="block text-[11px] text-slate-400">{rec.batchRef}</span>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="font-medium text-slate-900 block">{rec.supplierName}</span>
                      <span className="text-xs text-slate-500 font-mono">{rec.supplierIban}</span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-xs text-slate-800">{rec.invoiceNumber}</td>
                    <td className="py-2.5 px-3 font-mono text-xs tabular-nums text-slate-700">
                      {rec.invoiceDate}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-xs text-slate-700">
                      {rec.debitAccount} → {rec.creditAccount}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold tabular-nums text-right text-slate-900 whitespace-nowrap">
                      {Number(rec.amount).toFixed(2)} {rec.currency}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        aria-label={`Supprimer l’empreinte ${rec.invoiceNumber}`}
                        onClick={() => onDeleteRecord(rec.id)}
                        className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
