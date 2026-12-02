import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { TopBar, type ActiveTab } from './components/TopBar';
import { PdfUploadZone } from './components/PdfUploadZone';
import { InvoiceQueue } from './components/InvoiceQueue';
import { PdfPageViewer } from './components/PdfPageViewer';
import { InvoiceEditor } from './components/InvoiceEditor';
import { BatchExportBar } from './components/BatchExportBar';
import { PreviewModal } from './components/PreviewModal';
import { SettingsView } from './components/SettingsView';
import { DuplicatesView } from './components/DuplicatesView';
import { DockerModal } from './components/DockerModal';
import { DEFAULT_COMMUNE_SETTINGS, DEFAULT_MCH2_ACCOUNTS } from './lib/mch2Defaults';
import {
  getInvoiceValidationErrors,
  validateDebtorSettingsForOpae,
} from './lib/swissValidation';
import type {
  AnalyzeProgressEvent,
  CommuneSettings,
  ExtractedInvoice,
  Mch2Account,
  ProcessedInvoiceRecord,
} from './lib/types';

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('workbench');
  const [settings, setSettings] = useState<CommuneSettings>(DEFAULT_COMMUNE_SETTINGS);
  const [accounts, setAccounts] = useState<Mch2Account[]>(DEFAULT_MCH2_ACCOUNTS);
  const [duplicates, setDuplicates] = useState<ProcessedInvoiceRecord[]>([]);

  const [paymentDate, setPaymentDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfFilename, setPdfFilename] = useState<string>('');
  const [totalPages, setTotalPages] = useState<number>(0);
  const [invoices, setInvoices] = useState<ExtractedInvoice[]>([]);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string>('');

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressStep, setProgressStep] = useState('');
  const [progressLogs, setProgressLogs] = useState<AnalyzeProgressEvent[]>([]);

  const [isExporting, setIsExporting] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isDockerModalOpen, setIsDockerModalOpen] = useState(false);

  const loadInitialData = useCallback(async () => {
    try {
      const [sRes, aRes, dRes] = await Promise.all([
        fetch('/api/settings'),
        fetch('/api/accounts'),
        fetch('/api/duplicates'),
      ]);
      if (sRes.ok) setSettings(await sRes.json());
      if (aRes.ok) setAccounts(await aRes.json());
      if (dRes.ok) setDuplicates(await dRes.json());
    } catch {
      // Fallback silencieux si serveur indisponible au premier rendu
    }
  }, []);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const refreshDuplicates = async () => {
    const res = await fetch('/api/duplicates');
    if (res.ok) setDuplicates(await res.json());
  };

  const handleUploadPdf = async (file: File) => {
    setAnalyzeError(null);
    setExportNotice(null);
    setIsAnalyzing(true);
    setProgressPercent(2);
    setProgressStep('Chargement du PDF en mémoire');
    setProgressLogs([
      {
        type: 'progress',
        percent: 2,
        step: 'Téléversement local',
        detail: `Lecture de "${file.name}" (${Math.round(file.size / 1024)} Ko), date de paiement ${paymentDate}…`,
        timestamp: new Date().toISOString(),
      },
    ]);

    try {
      const buffer = new Uint8Array(await file.arrayBuffer());
      const formData = new FormData();
      formData.append('pdf', file);
      formData.append('paymentDate', paymentDate);

      const res = await fetch('/api/invoices/analyze?stream=1', {
        method: 'POST',
        body: formData,
      });

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok && !contentType.includes('ndjson')) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Erreur lors de l'analyse du fichier PDF.");
      }

      if (res.body && contentType.includes('ndjson')) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let lineBuffer = '';
        let finalPayload: AnalyzeProgressEvent['payload'] | null = null;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          lineBuffer += decoder.decode(value, { stream: true });
          const lines = lineBuffer.split('\n');
          lineBuffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            const evt = JSON.parse(trimmed) as AnalyzeProgressEvent;
            if (evt.type === 'progress') {
              if (typeof evt.percent === 'number') setProgressPercent(evt.percent);
              if (evt.step) setProgressStep(evt.step);
              setProgressLogs((prev) => [...prev.slice(-80), evt]);
            } else if (evt.type === 'error') {
              throw new Error(evt.error || "Erreur lors de l'analyse du fichier PDF.");
            } else if (evt.type === 'result' && evt.payload) {
              finalPayload = evt.payload;
            }
          }
        }

        if (lineBuffer.trim()) {
          const evt = JSON.parse(lineBuffer.trim()) as AnalyzeProgressEvent;
          if (evt.type === 'error') {
            throw new Error(evt.error || "Erreur lors de l'analyse du fichier PDF.");
          }
          if (evt.type === 'result' && evt.payload) {
            finalPayload = evt.payload;
          }
        }

        if (!finalPayload) {
          throw new Error("Réponse d'analyse incomplète du serveur local.");
        }

        setPdfBytes(buffer);
        setPdfFilename(finalPayload.filename || file.name);
        setTotalPages(finalPayload.totalPages || 1);
        setInvoices(finalPayload.invoices || []);
        setSelectedInvoiceId(finalPayload.invoices?.[0]?.id || '');
      } else {
        const data = await res.json();
        setPdfBytes(buffer);
        setPdfFilename(data.filename || file.name);
        setTotalPages(data.totalPages || 1);
        setInvoices(data.invoices || []);
        setSelectedInvoiceId(data.invoices?.[0]?.id || '');
      }
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : "Erreur lors de l'analyse du document.");
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleLoadDemo = async () => {
    setAnalyzeError(null);
    setExportNotice(null);
    setIsAnalyzing(true);
    setProgressPercent(25);
    setProgressStep('Génération du lot de démonstration Vaud');
    setProgressLogs([
      {
        type: 'progress',
        percent: 25,
        step: 'Lot démo',
        detail: `Création d'un PDF multi-factures avec date de paiement/comptable ${paymentDate}…`,
        timestamp: new Date().toISOString(),
      },
    ]);
    try {
      const res = await fetch('/api/invoices/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentDate }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erreur lors du chargement du lot démo.');
      }

      const bytes = base64ToUint8Array(data.pdfBase64);
      setPdfBytes(bytes);
      setPdfFilename(data.filename);
      setTotalPages(data.totalPages);
      setInvoices(data.invoices);
      setSelectedInvoiceId(data.invoices?.[0]?.id || '');
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Erreur lors du chargement du lot démo.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleUpdateInvoice = (updated: ExtractedInvoice) => {
    setInvoices((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  };

  const handleValidateAndNext = () => {
    const currentIndex = invoices.findIndex((i) => i.id === selectedInvoiceId);
    if (currentIndex === -1) return;

    const current = invoices[currentIndex];
    const errors = getInvoiceValidationErrors(current);
    if (errors.length > 0) {
      setExportNotice({
        type: 'error',
        text: `Validation bloquée pour "${current.supplierName || 'facture courante'}" : ${errors[0]}`,
      });
      return;
    }

    setExportNotice(null);
    const nextInvoices = invoices.map((item, idx) =>
      idx === currentIndex ? { ...item, status: 'validated' as const } : item,
    );
    setInvoices(nextInvoices);

    // Aller automatiquement à la prochaine facture non validée/exclue
    const nextPendingAfter = nextInvoices.find(
      (item, idx) => idx > currentIndex && item.status !== 'validated' && item.status !== 'excluded',
    );
    const firstRemainingPending = nextInvoices.find(
      (item) => item.status !== 'validated' && item.status !== 'excluded',
    );
    if (nextPendingAfter) {
      setSelectedInvoiceId(nextPendingAfter.id);
    } else if (firstRemainingPending) {
      setSelectedInvoiceId(firstRemainingPending.id);
    } else if (currentIndex < nextInvoices.length - 1) {
      setSelectedInvoiceId(nextInvoices[currentIndex + 1].id);
    }
  };

  const handleResetBatch = () => {
    setPdfBytes(null);
    setPdfFilename('');
    setTotalPages(0);
    setInvoices([]);
    setSelectedInvoiceId('');
    setAnalyzeError(null);
    setExportNotice(null);
    setProgressLogs([]);
    setProgressPercent(0);
    setProgressStep('');
  };

  const handleExportZip = async () => {
    if (!pdfBytes) return;
    const debtorErrors = validateDebtorSettingsForOpae(settings);
    if (debtorErrors.length > 0) {
      setExportNotice({
        type: 'error',
        text: `Paramètres communaux incomplets pour OPAE SPS 2026 : ${debtorErrors[0]} (onglet Paramètres).`,
      });
      return;
    }
    setIsExporting(true);
    setExportNotice(null);
    try {
      const formData = new FormData();
      const copyBuffer = new Uint8Array(pdfBytes).buffer;
      const pdfBlob = new Blob([copyBuffer], { type: 'application/pdf' });
      formData.append('pdf', pdfBlob, pdfFilename || 'factures.pdf');
      formData.append('invoices', JSON.stringify(invoices));

      const res = await fetch('/api/invoices/export-zip', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Erreur lors de l'exportation du fichier ZIP.");
      }

      const zipBlob = await res.blob();
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Lot_Factures_${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      await refreshDuplicates();
      setExportNotice({
        type: 'success',
        text: 'Archive ZIP exportée (Crésus .txt, OPAE pain.001.001.09.ch.03, factures_pdf/ et factures_exclues/). Les empreintes ont été enregistrées dans le registre anti-doublons.',
      });
    } catch (err) {
      setExportNotice({
        type: 'error',
        text: err instanceof Error ? err.message : "Erreur lors de l'exportation ZIP.",
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleSaveSettings = async (updated: CommuneSettings) => {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erreur de sauvegarde');
    setSettings(data);
  };

  const handleAddAccount = async (acc: Mch2Account) => {
    const res = await fetch('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(acc),
    });
    if (res.ok) setAccounts(await res.json());
  };

  const handleDeleteAccount = async (code: string) => {
    const res = await fetch(`/api/accounts/${encodeURIComponent(code)}`, { method: 'DELETE' });
    if (res.ok) setAccounts(await res.json());
  };

  const handleDeleteDuplicate = async (id: number) => {
    const res = await fetch(`/api/duplicates/${id}`, { method: 'DELETE' });
    if (res.ok) setDuplicates(await res.json());
  };

  const handleClearDuplicates = async () => {
    const res = await fetch('/api/duplicates', { method: 'DELETE' });
    if (res.ok) setDuplicates([]);
  };

  const selectedIndex = invoices.findIndex((i) => i.id === selectedInvoiceId);
  const selectedInvoice = selectedIndex >= 0 ? invoices[selectedIndex] : null;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenDockerModal={() => setIsDockerModalOpen(true)}
      />

      <main className="flex-1">
        {activeTab === 'workbench' && !pdfBytes && (
          <PdfUploadZone
            communeName={settings.communeName}
            analysisProvider={settings.analysisProvider}
            ollamaModel={settings.ollamaModel}
            paymentDate={paymentDate}
            onChangePaymentDate={setPaymentDate}
            isAnalyzing={isAnalyzing}
            progressPercent={progressPercent}
            progressStep={progressStep}
            progressLogs={progressLogs}
            errorMessage={analyzeError}
            onUploadPdf={handleUploadPdf}
            onLoadDemo={handleLoadDemo}
            onOpenSettings={() => setActiveTab('settings')}
          />
        )}

        {activeTab === 'workbench' && pdfBytes && selectedInvoice && (
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-5 space-y-4">
            {exportNotice && (
              <div
                role="status"
                className={`p-3.5 rounded-lg border text-sm flex items-start gap-2.5 ${
                  exportNotice.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                {exportNotice.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <span>{exportNotice.text}</span>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-3">
                <InvoiceQueue
                  invoices={invoices}
                  selectedId={selectedInvoice.id}
                  onSelect={setSelectedInvoiceId}
                />
              </div>

              <div className="lg:col-span-4 lg:sticky lg:top-[72px]">
                <PdfPageViewer
                  pdfBytes={pdfBytes}
                  pageStart={selectedInvoice.pageStart}
                  pageEnd={selectedInvoice.pageEnd}
                  totalPages={totalPages}
                />
              </div>

              <div className="lg:col-span-5">
                <InvoiceEditor
                  invoice={selectedInvoice}
                  index={selectedIndex}
                  totalCount={invoices.length}
                  totalPages={totalPages}
                  accounts={accounts}
                  onChange={handleUpdateInvoice}
                  onValidateAndNext={handleValidateAndNext}
                  onPrev={() => {
                    if (selectedIndex > 0) setSelectedInvoiceId(invoices[selectedIndex - 1].id);
                  }}
                  onNext={() => {
                    if (selectedIndex < invoices.length - 1) {
                      setSelectedInvoiceId(invoices[selectedIndex + 1].id);
                    }
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {activeTab === 'settings' && (
          <SettingsView
            settings={settings}
            accounts={accounts}
            onSaveSettings={handleSaveSettings}
            onAddAccount={handleAddAccount}
            onDeleteAccount={handleDeleteAccount}
            onImportAccounts={setAccounts}
          />
        )}

        {activeTab === 'duplicates' && (
          <DuplicatesView
            records={duplicates}
            onDeleteRecord={handleDeleteDuplicate}
            onClearAll={handleClearDuplicates}
          />
        )}
      </main>

      {activeTab === 'workbench' && pdfBytes && invoices.length > 0 && (
        <BatchExportBar
          filename={pdfFilename}
          invoices={invoices}
          isExporting={isExporting}
          onResetBatch={handleResetBatch}
          onOpenPreview={() => setIsPreviewOpen(true)}
          onExportZip={handleExportZip}
        />
      )}

      <PreviewModal
        isOpen={isPreviewOpen}
        invoices={invoices}
        settings={settings}
        onClose={() => setIsPreviewOpen(false)}
        onExportZip={handleExportZip}
      />

      <DockerModal
        isOpen={isDockerModalOpen}
        onClose={() => setIsDockerModalOpen(false)}
      />
    </div>
  );
}
