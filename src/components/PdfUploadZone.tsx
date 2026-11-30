import React, { useRef, useState } from 'react';
import {
  FileUp,
  Layers,
  ShieldCheck,
  FileArchive,
  Loader2,
  AlertCircle,
  Cpu,
  Calendar,
  Terminal,
} from 'lucide-react';
import type { AnalysisProvider, AnalyzeProgressEvent } from '../lib/types';

interface PdfUploadZoneProps {
  communeName: string;
  analysisProvider: AnalysisProvider;
  ollamaModel: string;
  paymentDate: string;
  onChangePaymentDate: (date: string) => void;
  isAnalyzing: boolean;
  progressPercent: number;
  progressStep: string;
  progressLogs: AnalyzeProgressEvent[];
  errorMessage: string | null;
  onUploadPdf: (file: File) => void;
  onLoadDemo: () => void;
  onOpenSettings: () => void;
}

export function PdfUploadZone({
  communeName,
  analysisProvider,
  ollamaModel,
  paymentDate,
  onChangePaymentDate,
  isAnalyzing,
  progressPercent,
  progressStep,
  progressLogs,
  errorMessage,
  onUploadPdf,
  onLoadDemo,
  onOpenSettings,
}: PdfUploadZoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    onUploadPdf(file);
  };

  const providerLabel =
    analysisProvider === 'ollama'
      ? `100 % local · OCR 300 DPI + Ollama CPU (${ollamaModel || 'qwen2.5:1.5b'})`
      : '100 % local · OCR 300 DPI + extraction directe QR/texte (sans IA)';

  const isDateValid = /^\d{4}-\d{2}-\d{2}$/.test(paymentDate);

  return (
    <div className="max-w-[1120px] mx-auto px-4 sm:px-6 py-10">
      <div className="mb-8">
        <p className="text-xs font-medium text-slate-500 mb-2">
          {communeName} · Canton de Vaud · Crésus MCH2 &amp; PostFinance OPAE (pain.001.001.09.ch.03)
        </p>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 max-w-3xl text-balance">
          Saisie automatisée des factures fournisseurs communales
        </h1>
        <p className="mt-3 text-base text-slate-600 max-w-2xl leading-relaxed">
          Application 100 % auto-hébergée. Définissez la date de paiement (qui sert également de date comptable
          Crésus), puis importez votre PDF groupé : chaque page passe par l’OCR local avant découpage,
          contrôle des doublons et génération du lot ZIP.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-slate-700">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Cpu className="w-3.5 h-3.5 text-emerald-900" aria-hidden="true" />
            <span>Moteur actif : {providerLabel}</span>
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="text-emerald-900 hover:underline font-medium cursor-pointer"
          >
            Configurer le moteur local / plan comptable
          </button>
        </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg flex items-start gap-3 text-sm text-red-900"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Impossible d’analyser le document</p>
            <p className="mt-0.5 text-red-800">{errorMessage}</p>
          </div>
        </div>
      )}

      {/* Paramètre obligatoire préalable : Date de paiement OPAE = Date comptable */}
      <div className="mb-5 bg-white border border-slate-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-md bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0 mt-0.5">
            <Calendar className="w-4 h-4 text-emerald-900" aria-hidden="true" />
          </div>
          <div>
            <label htmlFor="batch-payment-date" className="block text-sm font-semibold text-slate-900">
              Date de paiement OPAE &amp; date comptable Crésus
            </label>
            <p className="text-xs text-slate-600 mt-0.5">
              Appliquée automatiquement à l’exécution bancaire (<span className="font-mono">ReqdExctnDt</span>) et
              aux écritures comptables Crésus de ce lot.
            </p>
          </div>
        </div>

        <div className="shrink-0">
          <input
            id="batch-payment-date"
            type="date"
            required
            disabled={isAnalyzing}
            value={paymentDate}
            onChange={(e) => onChangePaymentDate(e.target.value)}
            className="px-3.5 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-emerald-800/30 focus:border-emerald-800 disabled:opacity-60"
          />
        </div>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isAnalyzing) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (!isAnalyzing && isDateValid) handleFiles(e.dataTransfer.files);
        }}
        className={`bg-white border rounded-lg p-8 sm:p-10 transition-colors ${
          isDragging ? 'border-emerald-800 bg-emerald-50/40' : 'border-slate-200'
        }`}
      >
        <input
          ref={inputRef}
          id="pdf-batch-input"
          type="file"
          accept="application/pdf,.pdf"
          className="sr-only"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {isAnalyzing ? (
          <div className="py-4 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Loader2 className="w-6 h-6 text-emerald-900 animate-spin shrink-0" aria-hidden="true" />
                <div>
                  <h2 className="font-display text-base sm:text-lg font-semibold text-slate-900">
                    {progressStep || 'Analyse OCR et découpage du lot PDF en cours…'}
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Traitement 100 % local en mémoire — veuillez patienter pour les PDF volumineux.
                  </p>
                </div>
              </div>
              <span className="font-mono text-sm font-bold tabular-nums text-emerald-900 shrink-0">
                {Math.min(100, Math.max(0, progressPercent))} %
              </span>
            </div>

            {/* Barre de progression */}
            <div
              role="progressbar"
              aria-valuenow={progressPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200"
            >
              <div
                className="h-full bg-emerald-800 transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(2, progressPercent))}%` }}
              />
            </div>

            {/* Journal détaillé en temps réel */}
            <div className="bg-slate-900 text-slate-100 rounded-md border border-slate-800 p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-300 pb-2 mb-2 border-b border-slate-800">
                <Terminal className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                <span>Progression détaillée (OCR / QR / Ollama)</span>
              </div>
              <div className="max-h-48 overflow-y-auto space-y-1.5 font-mono text-xs">
                {progressLogs.length === 0 ? (
                  <p className="text-slate-400">Envoi du PDF au moteur local…</p>
                ) : (
                  progressLogs.map((entry, idx) => (
                    <div key={`${entry.timestamp || idx}-${idx}`} className="flex items-start gap-2.5">
                      <span className="text-emerald-400 shrink-0 tabular-nums">
                        [{String(entry.percent ?? 0).padStart(3, ' ')}%]
                      </span>
                      <span className="text-slate-300 shrink-0">{entry.step} :</span>
                      <span className="text-slate-100 break-words">{entry.detail}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center text-center">
            <div className="w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mb-4">
              <FileUp className="w-6 h-6 text-emerald-900" aria-hidden="true" />
            </div>

            <h2 className="font-display text-lg font-semibold text-slate-900">
              Déposez un fichier PDF multi-factures ici
            </h2>
            <p className="mt-1.5 text-sm text-slate-500 max-w-lg">
              Traitement en mémoire uniquement : aucune facture n’est stockée sur le serveur et aucune tâche
              n’est sous-traitée à un service tiers.
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={!isDateValid}
                onClick={() => inputRef.current?.click()}
                className="px-5 py-2.5 text-sm font-medium text-white bg-emerald-900 hover:bg-emerald-950 disabled:bg-slate-300 disabled:text-slate-500 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
              >
                Sélectionner un PDF (.pdf)
              </button>
              <button
                type="button"
                disabled={!isDateValid}
                onClick={onLoadDemo}
                className="px-4 py-2.5 text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
              >
                Charger un lot démo (4 factures Vaud)
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 mb-1.5">
            <Layers className="w-4 h-4 text-emerald-900" aria-hidden="true" />
            <span>OCR complet &amp; découpage PDF</span>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Chaque page passe par l’OCR local 300 DPI. Les pièces validées vont dans{' '}
            <span className="font-mono text-xs text-slate-800">factures_pdf/</span> et les exclues dans{' '}
            <span className="font-mono text-xs text-slate-800">factures_exclues/</span>.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 mb-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-900" aria-hidden="true" />
            <span>Libellés &amp; anti-doublons SQLite</span>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Adaptation automatique des factures périodiques/acomptes, contrôle Modulo 97 IBAN, Modulo 10 QRR et
            détection des doublons antérieurs.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 mb-1.5">
            <FileArchive className="w-4 h-4 text-emerald-900" aria-hidden="true" />
            <span>Archive ZIP Crésus &amp; OPAE ch.03</span>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Contient l’import Crésus (<span className="font-mono text-xs">.txt</span>), l’ordre PostFinance{' '}
            <span className="font-mono text-xs">pain.001.001.09.ch.03</span> et les PDF découpés.
          </p>
        </div>
      </div>
    </div>
  );
}
