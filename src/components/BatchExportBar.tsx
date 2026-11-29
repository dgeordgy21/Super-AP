import React from 'react';
import { Download, Eye, RotateCcw, Loader2 } from 'lucide-react';
import type { ExtractedInvoice } from '../lib/types';

interface BatchExportBarProps {
  filename: string;
  invoices: ExtractedInvoice[];
  isExporting: boolean;
  onResetBatch: () => void;
  onOpenPreview: () => void;
  onExportZip: () => void;
}

export function BatchExportBar({
  filename,
  invoices,
  isExporting,
  onResetBatch,
  onOpenPreview,
  onExportZip,
}: BatchExportBarProps) {
  const validated = invoices.filter((i) => i.status === 'validated');
  const excludedCount = invoices.filter((i) => i.status === 'excluded').length;
  const pendingCount = invoices.length - validated.length - excludedCount;
  const totalChf = validated
    .filter((i) => i.currency === 'CHF')
    .reduce((sum, i) => sum + Number(i.amount || 0), 0);
  const totalEur = validated
    .filter((i) => i.currency === 'EUR')
    .reduce((sum, i) => sum + Number(i.amount || 0), 0);

  return (
    <div className="sticky bottom-0 z-20 bg-white border-t border-slate-200 px-4 sm:px-6 py-3">
      <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4 text-xs sm:text-sm">
          <span className="font-medium text-slate-900 truncate max-w-[240px]" title={filename}>
            {filename}
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="text-slate-700 tabular-nums">
            <strong className="font-semibold text-emerald-900">{validated.length}</strong> validée(s)
            {pendingCount > 0 ? ` · ${pendingCount} à vérifier` : ''}
            {excludedCount > 0 ? ` · ${excludedCount} exclue(s)` : ''}
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="font-mono font-semibold tabular-nums text-slate-900">
            Total OPAE : {totalChf.toFixed(2)} CHF
            {totalEur > 0 ? ` + ${totalEur.toFixed(2)} EUR` : ''}
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onResetBatch}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md transition-colors cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Nouveau PDF</span>
          </button>

          <button
            type="button"
            disabled={validated.length === 0}
            onClick={onOpenPreview}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 disabled:opacity-40 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Aperçu Crésus &amp; XML</span>
          </button>

          <button
            type="button"
            disabled={validated.length === 0 || isExporting}
            onClick={onExportZip}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-900 hover:bg-emerald-950 disabled:bg-slate-300 disabled:text-slate-500 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            {isExporting ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="w-4 h-4" aria-hidden="true" />
            )}
            <span>Exporter le lot (.zip)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
