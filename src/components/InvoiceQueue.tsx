import React from 'react';
import { CheckCircle2, AlertTriangle, Ban, Clock } from 'lucide-react';
import type { ExtractedInvoice } from '../lib/types';

interface InvoiceQueueProps {
  invoices: ExtractedInvoice[];
  selectedId: string;
  onSelect: (id: string) => void;
}

export function InvoiceQueue({ invoices, selectedId, onSelect }: InvoiceQueueProps) {
  return (
    <aside aria-label="Factures détectées dans le PDF" className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
        <h2 className="font-display text-sm font-semibold text-slate-900">
          Factures extraites ({invoices.length})
        </h2>
      </div>

      <ul className="divide-y divide-slate-200">
        {invoices.map((inv, idx) => {
          const isSelected = inv.id === selectedId;
          let statusIcon = <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />;
          let statusLabel = 'À vérifier';
          let statusTextClass = 'text-amber-700';

          if (inv.status === 'validated') {
            statusIcon = <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" aria-hidden="true" />;
            statusLabel = 'Validée';
            statusTextClass = 'text-emerald-800';
          } else if (inv.status === 'duplicate_blocked') {
            statusIcon = <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" aria-hidden="true" />;
            statusLabel = 'Doublon détecté';
            statusTextClass = 'text-red-700';
          } else if (inv.status === 'excluded') {
            statusIcon = <Ban className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
            statusLabel = 'Exclue';
            statusTextClass = 'text-slate-500';
          }

          return (
            <li key={inv.id}>
              <button
                type="button"
                onClick={() => onSelect(inv.id)}
                className={`w-full text-left px-4 py-3 transition-colors cursor-pointer block ${
                  isSelected ? 'bg-emerald-50/60' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900 truncate">
                    {idx + 1}. {inv.supplierName}
                  </span>
                  <span className="font-mono text-xs font-semibold tabular-nums text-slate-900 shrink-0">
                    {Number(inv.amount).toFixed(2)} {inv.currency}
                  </span>
                </div>

                <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span className="truncate">
                    p. {inv.pageStart === inv.pageEnd ? inv.pageStart : `${inv.pageStart}–${inv.pageEnd}`} ·{' '}
                    <span className="font-mono">Débit {inv.debitAccount || '—'}</span>
                  </span>
                  <span className={`inline-flex items-center gap-1 font-medium shrink-0 ${statusTextClass}`}>
                    {statusIcon}
                    <span>{statusLabel}</span>
                  </span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
