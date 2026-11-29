import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ChevronLeft, ChevronRight, Image as ImageIcon, ZoomIn, ZoomOut } from 'lucide-react';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfPageViewerProps {
  pdfBytes: Uint8Array | null;
  pageStart: number;
  pageEnd: number;
  totalPages: number;
}

export function PdfPageViewer({ pdfBytes, pageStart, pageEnd, totalPages }: PdfPageViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [currentPage, setCurrentPage] = useState(pageStart);
  const [zoomFactor, setZoomFactor] = useState(1.0);
  const [containerWidth, setContainerWidth] = useState(440);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [serverImageMode, setServerImageMode] = useState(false);
  const [serverImageUrl, setServerImageUrl] = useState<string | null>(null);
  const [serverImageLoading, setServerImageLoading] = useState(false);

  useEffect(() => {
    setCurrentPage(pageStart);
  }, [pageStart, pageEnd]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const available = Math.max(260, el.clientWidth - 24);
      setContainerWidth(available);
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let activeLoadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    if (!pdfBytes) {
      setPdfDoc(null);
      return;
    }

    const loadDoc = async () => {
      try {
        setRenderError(null);
        // Copier les octets car pdf.js peut détacher le buffer transféré au worker
        const copy = new Uint8Array(pdfBytes);
        const loadingTask = pdfjsLib.getDocument({
          data: copy,
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
          standardFontDataUrl: '/pdfjs/standard_fonts/',
          wasmUrl: '/pdfjs/wasm/',
          iccUrl: '/pdfjs/iccs/',
          disableFontFace: true,
        });
        activeLoadingTask = loadingTask;
        const doc = await loadingTask.promise;
        if (!cancelled) {
          setPdfDoc(doc);
        }
      } catch (err) {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : 'Erreur de lecture du PDF');
          setServerImageMode(true);
        }
      }
    };

    loadDoc();
    return () => {
      cancelled = true;
      if (activeLoadingTask) {
        void activeLoadingTask.destroy();
      }
    };
  }, [pdfBytes]);

  useEffect(() => {
    if (serverImageMode) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      if (!pdfDoc || !canvasRef.current) return;
      const safePage = Math.max(1, Math.min(pdfDoc.numPages, currentPage));
      try {
        setRenderError(null);
        const page = await pdfDoc.getPage(safePage);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const fitScale = containerWidth / baseViewport.width;
        const effectiveScale = fitScale * zoomFactor;
        const viewport = page.getViewport({ scale: effectiveScale });

        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');
        if (!context) return;

        const outputScale = Math.max(1.5, window.devicePixelRatio || 1);
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);

        const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;

        renderTask = page.render({
          canvas,
          viewport,
          transform,
          background: '#ffffff',
        });
        await renderTask.promise;
      } catch (err) {
        if (!cancelled && (err as { name?: string })?.name !== 'RenderingCancelledException') {
          setRenderError('Impossible d’afficher cette page PDF.');
        }
      }
    };

    renderPage();
    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, currentPage, zoomFactor, containerWidth, serverImageMode]);

  useEffect(() => {
    if (!serverImageMode || !pdfBytes) {
      setServerImageUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }

    let cancelled = false;
    const ctrl = new AbortController();
    const fetchPagePng = async () => {
      setServerImageLoading(true);
      setRenderError(null);
      try {
        const fd = new FormData();
        const safeCopy = new Uint8Array(pdfBytes);
        fd.append('pdf', new Blob([safeCopy], { type: 'application/pdf' }), 'preview.pdf');
        fd.append('page', String(currentPage));

        const res = await fetch('/api/pdf/render-page', {
          method: 'POST',
          body: fd,
          signal: ctrl.signal,
        });
        if (!res.ok) {
          throw new Error('Rendu image impossible');
        }
        const blob = await res.blob();
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        setServerImageUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      } catch (err) {
        if (!cancelled && (err as { name?: string })?.name !== 'AbortError') {
          setRenderError(err instanceof Error ? err.message : 'Erreur de rendu image.');
        }
      } finally {
        if (!cancelled) setServerImageLoading(false);
      }
    };

    fetchPagePng();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [serverImageMode, pdfBytes, currentPage]);

  const safeStart = Math.max(1, pageStart);
  const safeEnd = Math.max(safeStart, Math.min(totalPages || 1, pageEnd));

  return (
    <div className="bg-white border border-slate-200 rounded-lg flex flex-col h-full min-h-[560px]">
      <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50/70">
        <div className="text-xs font-medium text-slate-700 tabular-nums truncate">
          Page {currentPage} / {totalPages}{' '}
          <span className="text-slate-500">(découpe p. {safeStart}–{safeEnd})</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label="Page précédente"
            disabled={currentPage <= 1}
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            className="p-1.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Page suivante"
            disabled={currentPage >= (totalPages || 1)}
            onClick={() => setCurrentPage((p) => Math.min(totalPages || 1, p + 1))}
            className="p-1.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <span className="mx-1 text-slate-300" aria-hidden="true">|</span>
          <button
            type="button"
            aria-label="Zoom arrière"
            onClick={() => setZoomFactor((s) => Math.max(0.75, Number((s - 0.15).toFixed(2))))}
            className="p-1.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <span className="text-xs font-mono tabular-nums text-slate-600 w-10 text-center">
            {Math.round(zoomFactor * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom avant"
            onClick={() => setZoomFactor((s) => Math.min(1.75, Number((s + 0.15).toFixed(2))))}
            className="p-1.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title={serverImageMode ? 'Revenir au rendu PDF navigateur' : 'Forcer le rendu image haute compatibilité'}
            aria-label="Basculer le mode d’affichage PDF"
            onClick={() => setServerImageMode((m) => !m)}
            className={`ml-1 inline-flex items-center gap-1 px-2 py-1 text-xs rounded border cursor-pointer ${
              serverImageMode
                ? 'bg-emerald-900 text-white border-emerald-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden xl:inline">{serverImageMode ? 'Image' : 'HD'}</span>
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="flex-1 overflow-auto bg-slate-100 p-3 flex justify-center items-start"
      >
        {renderError ? (
          <div className="p-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md">
            {renderError}
          </div>
        ) : serverImageMode ? (
          serverImageLoading ? (
            <div className="p-8 text-xs text-slate-500">Rendu image de la page en cours…</div>
          ) : serverImageUrl ? (
            <img
              src={serverImageUrl}
              alt={`Aperçu de la page ${currentPage}`}
              style={{ width: `${Math.floor(containerWidth * zoomFactor)}px` }}
              className="bg-white border border-slate-300 shadow-xs max-w-none h-auto"
            />
          ) : null
        ) : (
          <canvas
            ref={canvasRef}
            data-testid="pdf-preview-canvas"
            className="bg-white border border-slate-300 shadow-xs"
          />
        )}
      </div>
    </div>
  );
}
