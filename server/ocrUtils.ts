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
import { extractPdfPageTexts } from './ollamaAnalyzer';

const execFileAsync = promisify(execFile);

const scanQrFn =
  (jsQR as unknown as { default?: typeof jsQR }).default || jsQR;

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

  // 1. Zone inférieure gauche / inférieure (bulletin de versement QR suisse)
  const startY = Math.max(0, Math.floor(height * 0.52));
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
): Promise<Map<number, string>> {
  const pageFiles = new Map<number, string>();

  const hasPdftoppm = await commandExists('pdftoppm');
  if (hasPdftoppm) {
    const prefix = path.join(outDir, 'page');
    await execFileAsync('pdftoppm', ['-png', '-r', '200', pdfPath, prefix], {
      timeout: 120_000,
    });
  } else {
    const hasGs = await commandExists('gs');
    if (!hasGs) {
      throw new Error(
        "Aucun moteur de rendu PDF local (poppler-utils / Ghostscript) n'est installé sur cette machine pour lire les scans image.",
      );
    }
    const outPattern = path.join(outDir, 'page-%04d.png');
    await execFileAsync(
      'gs',
      ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r200', `-sOutputFile=${outPattern}`, pdfPath],
      { timeout: 120_000 },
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
  const attempts = [
    [imagePath, 'stdout', '-l', 'fra+deu', '--psm', '6'],
    [imagePath, 'stdout', '-l', 'fra', '--psm', '6'],
    [imagePath, 'stdout', '--psm', '6'],
  ];

  for (const args of attempts) {
    try {
      const { stdout } = await execFileAsync('tesseract', args, {
        timeout: 45_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout || '';
    } catch {
      // Essayer le jeu de langues suivant
    }
  }
  return '';
}

/**
 * Extrait le texte de chaque page d'un PDF.
 * Pour les pages sans couche texte (factures scannées), exécute localement sur CPU :
 *   1) Rendu PNG éphémère en mémoire/tmpfs nettoyé immédiatement
 *   2) Décodage exact des QR-factures suisses (SPC 0200)
 *   3) OCR CPU local (Tesseract natif en Docker ou tesseract.js en repli)
 */
export async function extractPdfPagesWithLocalOcr(pdfBuffer: Buffer): Promise<PageText[]> {
  const basePages = await extractPdfPageTexts(pdfBuffer);
  const pagesNeedingOcr = basePages.filter((p) => p.text.trim().length < 25);

  if (pagesNeedingOcr.length === 0) {
    return basePages;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bourse-ocr-'));
  let jsWorker: Awaited<ReturnType<typeof createWorker>> | null = null;

  try {
    const pdfPath = path.join(tmpDir, 'input.pdf');
    fs.writeFileSync(pdfPath, pdfBuffer);

    const renderedPages = await renderPdfPagesToPngFiles(pdfPath, tmpDir, basePages.length);
    const hasNativeTesseract = await commandExists('tesseract');

    if (!hasNativeTesseract) {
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

    for (const page of basePages) {
      if (page.text.trim().length >= 25) {
        enriched.push(page);
        continue;
      }

      const pngPath = renderedPages.get(page.pageNumber);
      if (!pngPath || !fs.existsSync(pngPath)) {
        enriched.push(page);
        continue;
      }

      const pngBuffer = fs.readFileSync(pngPath);
      const qrData = decodeSwissQrFromPng(pngBuffer);

      let ocrText = '';
      if (hasNativeTesseract) {
        ocrText = await runNativeTesseract(pngPath);
      } else if (jsWorker) {
        const res = await jsWorker.recognize(pngBuffer);
        ocrText = res.data?.text || '';
      }

      const qrTextBlock = qrData ? `${formatSwissQrAsText(qrData)}\n` : '';
      const combinedText = `${qrTextBlock}${ocrText}`.trim();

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
        "Aucun texte ni QR-code suisse n'a pu être lu dans ce scan PDF (page blanche ou qualité d'image insuffisante).",
      );
    }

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
