import React, { useRef, useState } from 'react';
import { FileUp, Layers, ShieldCheck, FileArchive, Loader2, AlertCircle, Cpu } from 'lucide-react';
import type { AnalysisProvider } from '../lib/types';

interface PdfUploadZoneProps {
  communeName: string;
  analysisProvider: AnalysisProvider;
  ollamaModel: string;
  isAnalyzing: boolean;
  errorMessage: string | null;
  onUploadPdf: (file: File) => void;
  onLoadDemo: () => void;
  onOpenSettings: () => void;
}

export function PdfUploadZone({
  communeName,
  analysisProvider,
  ollamaModel,
  isAnalyzing,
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
      ? `100 % local · Ollama CPU (${ollamaModel || 'qwen2.5:3b'})`
      : analysisProvider === 'local_rules'
        ? '100 % local · Extraction directe QR/texte (sans IA)'
        : 'Cloud · Gemini API';

  return (
    <div className="max-w-[1120px] mx-auto px-4 sm:px-6 py-10">
      <div className="mb-8">
        <p className="text-xs font-medium text-slate-500 mb-2">
          {communeName} · Canton de Vaud · Crésus MCH2 &amp; PostFinance OPAE
        </p>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 max-w-3xl text-balance">
          Saisie automatisée des factures fournisseurs communales
        </h1>
        <p className="mt-3 text-base text-slate-600 max-w-2xl leading-relaxed">
          Importez votre PDF groupé contenant l’ensemble des factures scannées. L’outil découpe chaque pièce,
          détecte les doublons, prépare les écritures Crésus MCH2 et génère le fichier OPAE XML (ISO 20022
          pain.001) dans une archive ZIP unique.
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
            Configurer le moteur local / Ollama CPU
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

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        className={`bg-white border rounded-lg p-8 sm:p-12 transition-colors ${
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
          <div className="py-8 flex flex-col items-center text-center">
            <Loader2 className="w-8 h-8 text-emerald-900 animate-spin mb-4" aria-hidden="true" />
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Analyse et découpage du lot PDF en cours…
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 max-w-md">
              Identification des limites de pages, lecture des bulletins QR-facture suisses, imputation MCH2 et
              vérification des doublons.
            </p>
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
              Traitement en mémoire uniquement : aucun PDF n’est archivé sur le serveur ni envoyé dans le cloud en
              mode local.
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="px-5 py-2.5 text-sm font-medium text-white bg-emerald-900 hover:bg-emerald-950 rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                Sélectionner un PDF (.pdf)
              </button>
              <button
                type="button"
                onClick={onLoadDemo}
                className="px-4 py-2.5 text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-md transition-colors cursor-pointer whitespace-nowrap"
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
            <span>Découpage &amp; nommage automatique</span>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Chaque facture est isolée en 1 PDF distinct nommé selon le modèle{' '}
            <span className="font-mono text-xs text-slate-800">Fournisseur_Description_Montant.pdf</span>.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 mb-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-900" aria-hidden="true" />
            <span>Contrôle anti-doublons &amp; IBAN</span>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Vérification Modulo 97 des IBAN, Modulo 10 des références QRR et détection des factures déjà
            comptabilisées via SQLite.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 mb-1.5">
            <FileArchive className="w-4 h-4 text-emerald-900" aria-hidden="true" />
            <span>Archive ZIP complète prête à l’import</span>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Contient le fichier d’écritures Crésus (<span className="font-mono text-xs">.txt</span>), l’ordre
            PostFinance (<span className="font-mono text-xs">pain.001.xml</span>) et tous les PDF découpés.
          </p>
        </div>
      </div>
    </div>
  );
}
