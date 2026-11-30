import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { createWorker } from 'tesseract.js';
import type { PageText } from '../src/lib/localPdfParser';
import {
  formatSwissQrAsText,
  parseSwissQrCodePayload,
  type SwissQrBillData,
} from '../src/lib/swissQrParser';
import { logError, logInfo, logWarn } from './logger';
import { extractPdfPageTexts } from './ollamaAnalyzer';

const execFileAsync = promisify(execFile);

const scanQrFn =
  (jsQR as unknown as { default?: typeof jsQR }).default || jsQR;

export type OcrProgressCallback = (percent: number, step: string, detail: string) => void;

async function commandExists(cmd: string): Promise<boolean> {
  try {
    await execFileAsync('which', [cmd], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Décode un éventuel QR-code suisse (SPC 0200) depuis un buffer PNG.
 * Explore d'abord le tiers inférieur (zone standard du bulletin QR suisse) puis la page entière.
 */
export function decodeSwissQrFromPng(pngBuffer: Buffer): SwissQrBillData | null {
  let png: PNG;
  try {
    png = PNG.sync.read(pngBuffer);
  } catch {
    return null;
  }

  const { width, height, data } = png;
  if (!width || !height) return null;

  // 1. Zone inférieure (bulletin de versement QR suisse)
  const startY = Math.max(0, Math.floor(height * 0.50));
  const bottomHeight = height - startY;
  if (bottomHeight > 60) {
    const sliceOffset = startY * width * 4;
    const bottomPixels = new Uint8ClampedArray(
      data.buffer,
      data.byteOffset + sliceOffset,
      bottomHeight * width * 4,
    );
    const bottomQr = scanQrFn(bottomPixels, width, bottomHeight, {
      inversionAttempts: 'attemptBoth',
    });
    if (bottomQr?.data) {
      const parsed = parseSwissQrCodePayload(bottomQr.data);
      if (parsed) return parsed;
    }
  }

  // 2. Fallback page complète (si document pivoté ou mise en page non standard)
  const fullPixels = new Uint8ClampedArray(data.buffer, data.byteOffset, width * height * 4);
  const fullQr = scanQrFn(fullPixels, width, height, {
    inversionAttempts: 'attemptBoth',
  });
  if (fullQr?.data) {
    return parseSwissQrCodePayload(fullQr.data);
  }

  return null;
}

async function renderPdfPagesToPngFiles(
  pdfPath: string,
  outDir: string,
  totalPages: number,
  dpi = 300,
): Promise<Map<number, string>> {
  const pageFiles = new Map<number, string>();

  const hasPdftoppm = await commandExists('pdftoppm');
  if (hasPdftoppm) {
    const prefix = path.join(outDir, 'page');
    logInfo('OCR', `Rendu PDF -> PNG ${dpi} DPI via pdftoppm (${totalPages} page(s))`);
    await execFileAsync('pdftoppm', ['-png', '-r', String(dpi), pdfPath, prefix], {
      timeout: 300_000,
    });
  } else {
    const hasGs = await commandExists('gs');
    if (!hasGs) {
      throw new Error(
        "Aucun moteur de rendu PDF local (poppler-utils / Ghostscript) n'est installé sur cette machine pour exécuter l'OCR.",
      );
    }
    const outPattern = path.join(outDir, 'page-%04d.png');
    logInfo('OCR', `Rendu PDF -> PNG ${dpi} DPI via Ghostscript (${totalPages} page(s))`);
    await execFileAsync(
      'gs',
      ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', `-r${dpi}`, `-sOutputFile=${outPattern}`, pdfPath],
      { timeout: 300_000 },
    );
  }

  const files = fs
    .readdirSync(outDir)
    .filter((f) => /^page-\d+\.png$/i.test(f))
    .sort((a, b) => {
      const na = Number(/(\d+)/.exec(a)?.[1] || 0);
      const nb = Number(/(\d+)/.exec(b)?.[1] || 0);
      return na - nb;
    });

  for (let i = 0; i < files.length && i < totalPages; i++) {
    const pageNum = Number(/(\d+)/.exec(files[i])?.[1] || i + 1);
    pageFiles.set(pageNum, path.join(outDir, files[i]));
  }

  return pageFiles;
}

export async function renderSinglePdfPageToPng(
  pdfBuffer: Buffer,
  pageNumber: number,
): Promise<Buffer> {
  const safePage = Math.max(1, Math.floor(pageNumber));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bourse-render-'));
  try {
    const pdfPath = path.join(tmpDir, 'input.pdf');
    fs.writeFileSync(pdfPath, pdfBuffer);

    const outPng = path.join(tmpDir, 'out.png');
    const hasPdftoppm = await commandExists('pdftoppm');
    if (hasPdftoppm) {
      const prefix = path.join(tmpDir, 'out');
      await execFileAsync(
        'pdftoppm',
        ['-png', '-r', '150', '-f', String(safePage), '-l', String(safePage), '-singlefile', pdfPath, prefix],
        { timeout: 30_000 },
      );
    } else {
      const hasGs = await commandExists('gs');
      if (!hasGs) {
        throw new Error('Aucun moteur de rendu PDF serveur disponible (poppler-utils / Ghostscript).');
      }
      await execFileAsync(
        'gs',
        [
          '-q',
          '-dNOPAUSE',
          '-dBATCH',
          '-sDEVICE=png16m',
          '-r150',
          `-dFirstPage=${safePage}`,
          `-dLastPage=${safePage}`,
          `-sOutputFile=${outPng}`,
          pdfPath,
        ],
        { timeout: 30_000 },
      );
    }

    if (!fs.existsSync(outPng)) {
      throw new Error(`Impossible de rendre la page ${safePage} du PDF.`);
    }
    return fs.readFileSync(outPng);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runNativeTesseract(imagePath: string): Promise<string> {
  // --oem 1 (LSTM neural), --psm 3 (segmentation complète de page), préservation des espaces colonnes
  const attempts = [
    [imagePath, 'stdout', '-l', 'fra+deu', '--oem', '1', '--psm', '3', '-c', 'preserve_interword_spaces=1'],
    [imagePath, 'stdout', '-l', 'fra', '--oem', '1', '--psm', '3', '-c', 'preserve_interword_spaces=1'],
    [imagePath, 'stdout', '-l', 'fra+deu', '--psm', '6'],
    [imagePath, 'stdout', '--psm', '6'],
  ];

  for (const args of attempts) {
    try {
      const { stdout } = await execFileAsync('tesseract', args, {
        timeout: 60_000,
        maxBuffer: 12 * 1024 * 1024,
      });
      if (stdout && stdout.trim().length > 0) {
        return stdout;
      }
    } catch {
      // Essayer la configuration suivante
    }
  }
  return '';
}

/**
 * Passe TOUTES les pages du PDF à l'OCR fin (300 DPI + décodage QR-facture suisse SPC 0200)
 * avant analyse, conformément au cahier des charges (point 23).
 * Aucun fichier temporaire n'est conservé sur disque (nettoyage systématique dans finally).
 */
export async function extractPdfPagesWithLocalOcr(
  pdfBuffer: Buffer,
  options?: {
    forceOcr?: boolean;
    onProgress?: OcrProgressCallback;
  },
): Promise<PageText[]> {
  const forceOcr = options?.forceOcr !== false; // true par défaut (règle 23)
  const report = options?.onProgress;

  report?.(6, 'Lecture structure PDF', 'Inspection du nombre de pages et des métadonnées…');
  const basePages = await extractPdfPageTexts(pdfBuffer);
  const totalPages = basePages.length;
  logInfo('OCR', `Démarrage analyse OCR locale (${totalPages} page(s), forceOcr=${forceOcr})`);

  const pagesToOcr = forceOcr
    ? basePages
    : basePages.filter((p) => p.text.trim().length < 25);

  if (pagesToOcr.length === 0) {
    report?.(55, 'Texte PDF extrait', `${totalPages} page(s) lue(s) directement.`);
    return basePages;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bourse-ocr-'));
  let jsWorker: Awaited<ReturnType<typeof createWorker>> | null = null;

  try {
    const pdfPath = path.join(tmpDir, 'input.pdf');
    fs.writeFileSync(pdfPath, pdfBuffer);

    report?.(
      12,
      'Rendu haute résolution (300 DPI)',
      `Conversion temporaire en mémoire de ${totalPages} page(s) pour lecture OCR fine et détection QR…`,
    );

    const renderedPages = await renderPdfPagesToPngFiles(pdfPath, tmpDir, totalPages, 300);
    const hasNativeTesseract = await commandExists('tesseract');

    if (!hasNativeTesseract) {
      logWarn('OCR', 'Binaire natif tesseract absent, utilisation du moteur tesseract.js local');
      try {
        jsWorker = await createWorker('fra+deu', 1, {
          cachePath: os.tmpdir(),
          logger: () => {},
        });
      } catch {
        jsWorker = await createWorker('fra', 1, {
          cachePath: os.tmpdir(),
          logger: () => {},
        });
      }
    }

    const enriched: PageText[] = [];

    for (let i = 0; i < basePages.length; i++) {
      const page = basePages[i];
      const pageStartMs = Date.now();
      const progressPct = 18 + Math.round(((i + 1) / Math.max(1, totalPages)) * 42);

      if (!forceOcr && page.text.trim().length >= 25) {
        enriched.push(page);
        continue;
      }

      const pngPath = renderedPages.get(page.pageNumber);
      if (!pngPath || !fs.existsSync(pngPath)) {
        logWarn('OCR', `PNG introuvable pour la page ${page.pageNumber}, utilisation couche texte PDF`);
        enriched.push(page);
        continue;
      }

      report?.(
        progressPct,
        `OCR & QR page ${page.pageNumber}/${totalPages}`,
        `Décodage QR-facture suisse et reconnaissance de texte fine sur la page ${page.pageNumber}…`,
      );

      const pngBuffer = fs.readFileSync(pngPath);
      const qrData = decodeSwissQrFromPng(pngBuffer);

      let ocrText = '';
      try {
        if (hasNativeTesseract) {
          ocrText = await runNativeTesseract(pngPath);
        } else if (jsWorker) {
          const res = await jsWorker.recognize(pngBuffer);
          ocrText = res.data?.text || '';
        }
      } catch (err) {
        logError('OCR', `Échec OCR page ${page.pageNumber}`, err);
      }

      const qrTextBlock = qrData ? `${formatSwissQrAsText(qrData)}\n` : '';
      const cleanOcr = ocrText.trim();
      const embeddedText = page.text.trim();

      // Priorité à l'OCR fin (règle 23), avec complément de la couche texte si l'OCR a produit très peu de texte
      let combinedText = `${qrTextBlock}${cleanOcr}`.trim();
      if (cleanOcr.length < 30 && embeddedText.length > cleanOcr.length) {
        combinedText = `${qrTextBlock}${embeddedText}${cleanOcr ? `\n${cleanOcr}` : ''}`.trim();
      }

      const elapsedMs = Date.now() - pageStartMs;
      logInfo(
        'OCR',
        `Page ${page.pageNumber}/${totalPages} traitée en ${elapsedMs} ms (${combinedText.length} car., QR=${qrData ? 'oui' : 'non'})`,
      );

      enriched.push({
        pageNumber: page.pageNumber,
        text: combinedText || page.text,
        qrData,
        ocrUsed: true,
      });
    }

    const totalDetected = enriched.reduce((sum, p) => sum + p.text.trim().length, 0);
    const hasAnyQr = enriched.some((p) => Boolean(p.qrData));

    if (totalDetected < 10 && !hasAnyQr) {
      throw new Error(
        "Aucun texte ni QR-code suisse n'a pu être lu dans ce PDF (page blanche ou qualité d'image insuffisante).",
      );
    }

    logInfo('OCR', `OCR complet terminé (${totalPages} page(s), ${totalDetected} caractères extraits)`);
    return enriched;
  } finally {
    if (jsWorker) {
      try {
        await jsWorker.terminate();
      } catch {
        // Ignorer les erreurs de fermeture worker
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
