import React from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
} from 'lucide-react';
import { buildFileShortDescription } from '../lib/labelBuilder';
import {
  buildInvoicePdfFilename,
  getInvoiceValidationErrors,
  validateIban,
  validateQrReference,
  validateScorReference,
} from '../lib/swissValidation';
import type { ExtractedInvoice, Mch2Account, PaymentReferenceType } from '../lib/types';

interface InvoiceEditorProps {
  invoice: ExtractedInvoice;
  index: number;
  totalCount: number;
  totalPages: number;
  accounts: Mch2Account[];
  onChange: (updated: ExtractedInvoice) => void;
  onValidateAndNext: () => void;
  onPrev: () => void;
  onNext: () => void;
}

export function InvoiceEditor({
  invoice,
  index,
  totalCount,
  totalPages,
  accounts,
  onChange,
  onValidateAndNext,
  onPrev,
  onNext,
}: InvoiceEditorProps) {
  const ibanCheck = validateIban(invoice.supplierIban);
  const qrrCheck = invoice.referenceType === 'QRR' ? validateQrReference(invoice.paymentReference) : null;
  const scorCheck = invoice.referenceType === 'SCOR' ? validateScorReference(invoice.paymentReference) : null;
  const validationErrors = getInvoiceValidationErrors(invoice);
  const pdfFilename = buildInvoicePdfFilename({
    supplierName: invoice.supplierName,
    description: invoice.description,
    amount: invoice.amount,
    currency: invoice.currency,
  });

  const updateField = <K extends keyof ExtractedInvoice>(field: K, value: ExtractedInvoice[K]) => {
    onChange({
      ...invoice,
      [field]: value,
    });
  };

  const updateWithSyncedDescription = (patch: Partial<ExtractedInvoice>) => {
    const prevAuto = buildFileShortDescription({
      cresusLabel: invoice.cresusLabel,
      amount: invoice.amount,
      currency: invoice.currency,
    });
    const nextInvoice = { ...invoice, ...patch };
    const wasSynced = !invoice.description.trim() || invoice.description.trim() === prevAuto;
    if (wasSynced) {
      nextInvoice.description = buildFileShortDescription({
        cresusLabel: nextInvoice.cresusLabel,
        amount: nextInvoice.amount,
        currency: nextInvoice.currency,
      });
    }
    onChange(nextInvoice);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-6">
      {/* En-tête de la facture active */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <p className="text-xs text-slate-500">
            Facture {index + 1} sur {totalCount} · Pages {invoice.pageStart}–{invoice.pageEnd} sur {totalPages}
          </p>
          <h2 className="font-display text-lg font-bold text-slate-900 mt-0.5">
            {invoice.supplierName || 'Fournisseur à renseigner'}
          </h2>
          {invoice.confidenceNote && (
            <p className="text-xs text-slate-600 mt-1">{invoice.confidenceNote}</p>
          )}
        </div>
      </div>

      {/* Alerte doublon */}
      {invoice.duplicateMatch && (
        <div
          role="alert"
          className="p-4 bg-red-50 border border-red-200 rounded-md text-sm text-red-900 space-y-2"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold">Doublon détecté — Vérification requise</p>
              <p className="text-xs text-red-800 mt-0.5">
                {invoice.duplicateMatch.reason} (saisie précédente du{' '}
                <span className="font-mono">{invoice.duplicateMatch.previousDate}</span> ·{' '}
                {invoice.duplicateMatch.previousBatch} ·{' '}
                <span className="font-mono">
                  {invoice.duplicateMatch.previousAmount.toFixed(2)} {invoice.currency}
                </span>
                ).
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pl-6">
            <button
              type="button"
              onClick={() => updateField('status', 'excluded')}
              className="px-3 py-1.5 text-xs font-medium bg-red-700 hover:bg-red-800 text-white rounded-md cursor-pointer"
            >
              Ignorer ce doublon (exclure du lot)
            </button>
            <button
              type="button"
              onClick={() => updateField('status', 'pending')}
              className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-red-100 text-red-900 border border-red-300 rounded-md cursor-pointer"
            >
              Forcer le traitement
            </button>
          </div>
        </div>
      )}

      {/* Section 1 : Découpage PDF & Nom du fichier généré */}
      <section aria-labelledby="sec-split" className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 id="sec-split" className="font-display text-sm font-semibold text-slate-900">
            01. Découpage PDF et nommage du fichier
          </h3>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label htmlFor="page-start" className="block text-xs font-medium text-slate-700 mb-1">
              Page début
            </label>
            <input
              id="page-start"
              type="number"
              min={1}
              max={totalPages}
              value={invoice.pageStart}
              onChange={(e) => {
                const val = Math.max(1, Math.min(totalPages, Number(e.target.value) || 1));
                onChange({
                  ...invoice,
                  pageStart: val,
                  pageEnd: Math.max(val, invoice.pageEnd),
                });
              }}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>

          <div>
            <label htmlFor="page-end" className="block text-xs font-medium text-slate-700 mb-1">
              Page fin
            </label>
            <input
              id="page-end"
              type="number"
              min={invoice.pageStart}
              max={totalPages}
              value={invoice.pageEnd}
              onChange={(e) => {
                const val = Math.max(invoice.pageStart, Math.min(totalPages, Number(e.target.value) || invoice.pageStart));
                updateField('pageEnd', val);
              }}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>

          <div className="col-span-2">
            <div className="flex items-center justify-between gap-2 mb-1">
              <label htmlFor="inv-description" className="block text-xs font-medium text-slate-700">
                Description courte (pour nom de fichier)
              </label>
              <button
                type="button"
                onClick={() =>
                  updateField(
                    'description',
                    buildFileShortDescription({
                      cresusLabel: invoice.cresusLabel,
                      amount: invoice.amount,
                      currency: invoice.currency,
                    }),
                  )
                }
                className="text-[11px] font-medium text-emerald-800 hover:underline cursor-pointer"
              >
                Reprendre libellé + {invoice.currency}
              </button>
            </div>
            <input
              id="inv-description"
              type="text"
              value={invoice.description}
              onChange={(e) => updateField('description', e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>
        </div>

        <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md flex items-center gap-2 text-xs text-slate-700">
          <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
          <span className="text-slate-500 shrink-0">PDF généré :</span>
          <span className="font-mono text-slate-900 truncate" title={pdfFilename}>
            {invoice.status === 'validated' ? 'factures_pdf' : 'factures_exclues'}/{pdfFilename}
          </span>
        </div>
      </section>

      {/* Section 2 : Écriture comptable Crésus MCH2 */}
      <section aria-labelledby="sec-cresus" className="space-y-3 pt-4 border-t border-slate-200">
        <h3 id="sec-cresus" className="font-display text-sm font-semibold text-slate-900">
          02. Écriture comptable Crésus (MCH2 Canton de Vaud)
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-4">
            <label htmlFor="inv-date" className="block text-xs font-medium text-slate-700 mb-1">
              Date comptable (= paiement)
            </label>
            <input
              id="inv-date"
              type="date"
              value={invoice.invoiceDate}
              onChange={(e) =>
                onChange({
                  ...invoice,
                  invoiceDate: e.target.value,
                  executionDate: e.target.value,
                })
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>

          <div className="sm:col-span-3">
            <label htmlFor="inv-number" className="block text-xs font-medium text-slate-700 mb-1">
              N° Pièce / Facture
            </label>
            <input
              id="inv-number"
              type="text"
              value={invoice.invoiceNumber}
              onChange={(e) => updateField('invoiceNumber', e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>

          <div className="sm:col-span-5 flex gap-2">
            <div className="flex-1 min-w-0">
              <label htmlFor="inv-amount" className="block text-xs font-medium text-slate-700 mb-1">
                Montant
              </label>
              <input
                id="inv-amount"
                type="number"
                step="0.05"
                min="0"
                value={invoice.amount}
                onChange={(e) => updateWithSyncedDescription({ amount: Number(e.target.value) || 0 })}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums text-right border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
              />
            </div>
            <div className="w-24 shrink-0">
              <label htmlFor="inv-ccy" className="block text-xs font-medium text-slate-700 mb-1">
                Devise
              </label>
              <select
                id="inv-ccy"
                value={invoice.currency}
                onChange={(e) =>
                  updateWithSyncedDescription({ currency: e.target.value === 'EUR' ? 'EUR' : 'CHF' })
                }
                className="w-full px-2.5 py-2 text-sm font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
              >
                <option value="CHF">CHF</option>
                <option value="EUR">EUR</option>
              </select>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="inv-debit" className="block text-xs font-medium text-slate-700 mb-1">
              Compte Débit MCH2 (Charge / Investissement)
            </label>
            <input
              id="inv-debit"
              list="mch2-accounts-datalist"
              type="text"
              value={invoice.debitAccount}
              onChange={(e) => updateField('debitAccount', e.target.value)}
              placeholder="ex: 3120"
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
            <datalist id="mch2-accounts-datalist">
              {accounts
                .filter((a) => a.active)
                .map((acc) => (
                  <option key={acc.code} value={acc.code}>
                    {acc.code} — {acc.label}
                  </option>
                ))}
            </datalist>
            <p className="text-xs text-slate-500 mt-1 truncate">
              {accounts.find((a) => a.code === invoice.debitAccount)?.label || 'Compte personnalisé'}
            </p>
          </div>

          <div>
            <label htmlFor="inv-credit" className="block text-xs font-medium text-slate-700 mb-1">
              Compte Crédit MCH2 (Créanciers / PostFinance)
            </label>
            <input
              id="inv-credit"
              list="mch2-accounts-datalist"
              type="text"
              value={invoice.creditAccount}
              onChange={(e) => updateField('creditAccount', e.target.value)}
              placeholder="ex: 2000 ou 1010"
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
            <p className="text-xs text-slate-500 mt-1 truncate">
              {accounts.find((a) => a.code === invoice.creditAccount)?.label || 'Compte de contrepartie'}
            </p>
          </div>
        </div>

        <div>
          <label htmlFor="inv-cresus-label" className="block text-xs font-medium text-slate-700 mb-1">
            Libellé d’écriture Crésus Comptabilité
          </label>
          <input
            id="inv-cresus-label"
            type="text"
            value={invoice.cresusLabel}
            onChange={(e) => updateWithSyncedDescription({ cresusLabel: e.target.value })}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
          />
        </div>
      </section>

      {/* Section 3 : Paiement OPAE ISO 20022 (pain.001) */}
      <section aria-labelledby="sec-opae" className="space-y-3 pt-4 border-t border-slate-200">
        <h3 id="sec-opae" className="font-display text-sm font-semibold text-slate-900">
          03. Paiement PostFinance OPAE (ISO 20022 pain.001)
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="inv-supplier" className="block text-xs font-medium text-slate-700 mb-1">
              Bénéficiaire (Fournisseur)
            </label>
            <input
              id="inv-supplier"
              type="text"
              value={invoice.supplierName}
              onChange={(e) => updateField('supplierName', e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>

          <div>
            <label htmlFor="inv-exec-date" className="block text-xs font-medium text-slate-700 mb-1">
              Date de paiement OPAE (= comptable)
            </label>
            <input
              id="inv-exec-date"
              type="date"
              value={invoice.executionDate}
              onChange={(e) =>
                onChange({
                  ...invoice,
                  executionDate: e.target.value,
                  invoiceDate: e.target.value,
                })
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="inv-street" className="block text-xs font-medium text-slate-700 mb-1">
              Rue / Adresse bénéficiaire
            </label>
            <input
              id="inv-street"
              type="text"
              value={invoice.supplierStreet}
              onChange={(e) => updateField('supplierStreet', e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            />
          </div>
          <div className="flex gap-2">
            <div className="w-24 shrink-0">
              <label htmlFor="inv-npa" className="block text-xs font-medium text-slate-700 mb-1">
                NPA *
              </label>
              <input
                id="inv-npa"
                type="text"
                value={invoice.supplierPostalCode}
                onChange={(e) => updateField('supplierPostalCode', e.target.value)}
                className={`w-full px-3 py-2 text-sm font-mono border rounded-md focus:outline-none focus:ring-2 ${
                  invoice.supplierPostalCode.trim()
                    ? 'border-slate-300 focus:ring-emerald-800/30 focus:border-emerald-800'
                    : 'border-amber-400 bg-amber-50/40 focus:ring-amber-500/30'
                }`}
              />
            </div>
            <div className="flex-1 min-w-0">
              <label htmlFor="inv-city" className="block text-xs font-medium text-slate-700 mb-1">
                Localité (SPS 2026) *
              </label>
              <input
                id="inv-city"
                type="text"
                value={invoice.supplierCity}
                onChange={(e) => updateField('supplierCity', e.target.value)}
                className={`w-full px-3 py-2 text-sm border rounded-md focus:outline-none focus:ring-2 ${
                  invoice.supplierCity.trim()
                    ? 'border-slate-300 focus:ring-emerald-800/30 focus:border-emerald-800'
                    : 'border-amber-400 bg-amber-50/40 focus:ring-amber-500/30'
                }`}
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label htmlFor="inv-iban" className="block text-xs font-medium text-slate-700 mb-1">
              IBAN ou QR-IBAN du bénéficiaire
            </label>
            <input
              id="inv-iban"
              type="text"
              value={invoice.supplierIban}
              onChange={(e) => updateField('supplierIban', e.target.value)}
              className={`w-full px-3 py-2 text-sm font-mono border rounded-md focus:outline-none focus:ring-2 ${
                ibanCheck.valid
                  ? 'border-slate-300 focus:ring-emerald-800/30 focus:border-emerald-800'
                  : 'border-red-400 bg-red-50/40 focus:ring-red-500/30'
              }`}
            />
            <p className={`text-xs mt-1 ${ibanCheck.valid ? 'text-emerald-800' : 'text-red-700'}`}>
              {ibanCheck.valid
                ? ibanCheck.isQrIban
                  ? 'QR-IBAN suisse valide (exige une référence QRR à 27 chiffres)'
                  : 'IBAN standard valide (Modulo 97)'
                : ibanCheck.error}
            </p>
          </div>

          <div>
            <label htmlFor="inv-reftype" className="block text-xs font-medium text-slate-700 mb-1">
              Type de référence
            </label>
            <select
              id="inv-reftype"
              value={invoice.referenceType}
              onChange={(e) => updateField('referenceType', e.target.value as PaymentReferenceType)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
            >
              <option value="QRR">QRR (QR-Référence 27 ch.)</option>
              <option value="SCOR">SCOR (ISO 11649 RF...)</option>
              <option value="NON">NON (Communication libre)</option>
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="inv-ref" className="block text-xs font-medium text-slate-700 mb-1">
            {invoice.referenceType === 'QRR'
              ? 'Référence QR (27 chiffres, Modulo 10)'
              : invoice.referenceType === 'SCOR'
                ? 'Référence créancier SCOR (RF...)'
                : 'Communication / motif de paiement (Ustrd)'}
          </label>
          <input
            id="inv-ref"
            type="text"
            value={invoice.paymentReference}
            onChange={(e) => updateField('paymentReference', e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800"
          />
          {qrrCheck && (
            <p className={`text-xs mt-1 ${qrrCheck.valid ? 'text-emerald-800' : 'text-red-700'}`}>
              {qrrCheck.valid ? 'Référence QR conforme (Modulo 10 vérifié)' : qrrCheck.error}
            </p>
          )}
          {scorCheck && (
            <p className={`text-xs mt-1 ${scorCheck.valid ? 'text-emerald-800' : 'text-red-700'}`}>
              {scorCheck.valid ? 'Référence SCOR conforme (ISO 11649)' : scorCheck.error}
            </p>
          )}
        </div>
      </section>

      {/* Contrôle de conformité obligatoire avant validation et passage à la facture suivante */}
      {invoice.status !== 'excluded' && (
        validationErrors.length > 0 ? (
          <div
            role="alert"
            className="p-3.5 bg-amber-50 border border-amber-300 rounded-md text-xs text-amber-950 space-y-1.5"
          >
            <p className="font-semibold">
              Vérification bloquante ({validationErrors.length} anomalie{validationErrors.length > 1 ? 's' : ''}) — Correction requise avant validation :
            </p>
            <ul className="list-disc pl-4 space-y-0.5">
              {validationErrors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-950 flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
              <span>Facture conforme avant validation :</span>
            </span>
            <span>Écriture Crésus MCH2 complète</span>
            <span>·</span>
            <span>OPAE pain.001.001.09.ch.03 (SPS 2026)</span>
            <span>·</span>
            <span>Anti-doublon vérifié</span>
          </div>
        )
      )}

      {/* Pied d'édition : navigation, exclusion et validation */}
      <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={index <= 0}
            onClick={onPrev}
            className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Précédente</span>
          </button>
          <button
            type="button"
            disabled={index >= totalCount - 1}
            onClick={onNext}
            className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <span>Suivante</span>
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => updateField('status', invoice.status === 'excluded' ? 'pending' : 'excluded')}
          className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
            invoice.status === 'excluded'
              ? 'bg-slate-800 text-white border-slate-800'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Ban className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{invoice.status === 'excluded' ? 'Exclue du lot' : 'Exclure'}</span>
        </button>

        <button
          type="button"
          disabled={validationErrors.length > 0}
          onClick={onValidateAndNext}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-900 hover:bg-emerald-950 disabled:bg-slate-300 disabled:text-slate-500 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
        >
          <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
          <span>
            {invoice.status === 'validated' ? 'Mettre à jour et suivante' : 'Valider cette facture'}
          </span>
        </button>
      </div>
    </div>
  );
}
