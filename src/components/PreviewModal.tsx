import React, { useState } from 'react';
import { X, Download } from 'lucide-react';
import { generateCresusImportTxt } from '../lib/cresusExport';
import { generateOpaePain001Xml } from '../lib/opaeXml';
import { buildInvoicePdfFilename, validateDebtorSettingsForOpae } from '../lib/swissValidation';
import type { CommuneSettings, ExtractedInvoice } from '../lib/types';

interface PreviewModalProps {
  isOpen: boolean;
  invoices: ExtractedInvoice[];
  settings: CommuneSettings;
  onClose: () => void;
  onExportZip: () => void;
}

export function PreviewModal({
  isOpen,
  invoices,
  settings,
  onClose,
  onExportZip,
}: PreviewModalProps) {
  const [tab, setTab] = useState<'cresus' | 'opae' | 'pdfs' | 'excluded'>('cresus');

  if (!isOpen) return null;

  const validated = invoices.filter((i) => i.status === 'validated');
  const excluded = invoices.filter((i) => i.status !== 'validated');
  const cresusTxt = generateCresusImportTxt(validated, settings);
  const opaeXml = generateOpaePain001Xml(validated, settings);
  const debtorErrors = validateDebtorSettingsForOpae(settings);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="preview-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
          <h2 id="preview-modal-title" className="font-display text-base font-bold text-slate-900">
            Aperçu des fichiers générés dans l’archive ZIP
          </h2>
          <button
            type="button"
            aria-label="Fermer l’aperçu"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="px-5 pt-3 border-b border-slate-200 flex items-center gap-2 bg-slate-50/70 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTab('cresus')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              tab === 'cresus'
                ? 'border-emerald-900 text-emerald-950'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            01_ecritures_cresus.txt
          </button>
          <button
            type="button"
            onClick={() => setTab('opae')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              tab === 'opae'
                ? 'border-emerald-900 text-emerald-950'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            02_paiement_opae_pain001.xml
          </button>
          <button
            type="button"
            onClick={() => setTab('pdfs')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              tab === 'pdfs'
                ? 'border-emerald-900 text-emerald-950'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            factures_pdf/ ({validated.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('excluded')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              tab === 'excluded'
                ? 'border-emerald-900 text-emerald-950'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            factures_exclues/ ({excluded.length})
          </button>
        </div>

        <div className="flex-1 overflow-auto p-5 bg-slate-50">
          {tab === 'cresus' && (
            <div className="space-y-2">
              <p className="text-xs text-slate-600">
                Format d’importation Crésus Comptabilité (colonnes : Date, Débit, Crédit, Pièce, Libellé,
                Montant).
              </p>
              <pre className="p-4 bg-white border border-slate-200 rounded-md text-xs font-mono text-slate-800 overflow-x-auto whitespace-pre">
                {cresusTxt || 'Aucune écriture validée.'}
              </pre>
            </div>
          )}

          {tab === 'opae' && (
            <div className="space-y-2">
              <p className="text-xs text-slate-600">
                Ordre de paiement PostFinance ISO 20022 conforme aux directives suisses{' '}
                <span className="font-mono">pain.001.001.09.ch.03</span> (SIX SPS 2026).
              </p>
              {debtorErrors.length > 0 && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900">
                  Attention (Paramètres commune) : {debtorErrors.join(' · ')}
                </div>
              )}
              <pre className="p-4 bg-white border border-slate-200 rounded-md text-xs font-mono text-slate-800 overflow-x-auto whitespace-pre">
                {opaeXml}
              </pre>
            </div>
          )}

          {tab === 'pdfs' && (
            <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold">Fichier PDF découpé</th>
                    <th className="py-2.5 px-3 font-semibold">Pages source</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Montant</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {validated.map((inv) => (
                    <tr key={inv.id}>
                      <td className="py-2.5 px-3 font-mono text-slate-900">
                        factures_pdf/{buildInvoicePdfFilename(inv)}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">
                        p. {inv.pageStart}–{inv.pageEnd}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-900">
                        {Number(inv.amount).toFixed(2)} {inv.currency}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'excluded' && (
            <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
              {excluded.length === 0 ? (
                <p className="p-4 text-xs text-slate-500">
                  Toutes les factures du lot sont validées — aucun dossier{' '}
                  <span className="font-mono">factures_exclues/</span> ne sera créé.
                </p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold">Fichier PDF exclu / non traité</th>
                      <th className="py-2.5 px-3 font-semibold">Pages</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Montant</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {excluded.map((inv) => (
                      <tr key={inv.id}>
                        <td className="py-2.5 px-3 font-mono text-slate-900">
                          factures_exclues/{buildInvoicePdfFilename(inv)}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">
                          p. {inv.pageStart}–{inv.pageEnd}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-900">
                          {Number(inv.amount).toFixed(2)} {inv.currency}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-end gap-3 bg-white">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
          >
            Fermer
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onExportZip();
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-emerald-900 hover:bg-emerald-950 rounded-md cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Télécharger le lot (.zip)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
