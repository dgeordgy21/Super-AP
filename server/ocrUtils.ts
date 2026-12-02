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

function cropRgbaRegion(
  png: PNG,
  startX: number,
  startY: number,
  cropWidth: number,
  cropHeight: number,
): Uint8ClampedArray {
  const { width, data } = png;
  const out = new Uint8ClampedArray(cropWidth * cropHeight * 4);
  for (let row = 0; row < cropHeight; row++) {
    const srcStart = ((startY + row) * width + startX) * 4;
    const dstStart = row * cropWidth * 4;
    out.set(data.subarray(srcStart, srcStart + cropWidth * 4), dstStart);
  }
  return out;
}

function tryScanQrWithVariants(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): SwissQrBillData | null {
  // 1. Passe directe RGBA
  const direct = scanQrFn(rgba, width, height, { inversionAttempts: 'attemptBoth' });
  if (direct?.data) {
    const parsed = parseSwissQrCodePayload(direct.data);
    if (parsed) return parsed;
  }

  // 2. Passes binarisées (seuils de luminance) pour supprimer trames, fonds gris et bruit de scan
  for (const threshold of [140, 110, 170]) {
    const bin = new Uint8ClampedArray(rgba.length);
    for (let i = 0; i < rgba.length; i += 4) {
      const lum = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
      const v = lum < threshold ? 0 : 255;
      bin[i] = v;
      bin[i + 1] = v;
      bin[i + 2] = v;
      bin[i + 3] = 255;
    }
    const res = scanQrFn(bin, width, height, { inversionAttempts: 'dontInvert' });
    if (res?.data) {
      const parsed = parseSwissQrCodePayload(res.data);
      if (parsed) return parsed;
    }
  }

  // 3. Passe sous-échantillonnée 2x (lisse les artefacts 300 DPI / tramage papier)
  if (width >= 160 && height >= 160) {
    const dw = Math.floor(width / 2);
    const dh = Math.floor(height / 2);
    const down = new Uint8ClampedArray(dw * dh * 4);
    for (let y = 0; y < dh; y++) {
      for (let x = 0; x < dw; x++) {
        const s00 = ((y * 2) * width + x * 2) * 4;
        const s01 = ((y * 2) * width + x * 2 + 1) * 4;
        const s10 = ((y * 2 + 1) * width + x * 2) * 4;
        const s11 = ((y * 2 + 1) * width + x * 2 + 1) * 4;
        const dIdx = (y * dw + x) * 4;
        down[dIdx] = (rgba[s00] + rgba[s01] + rgba[s10] + rgba[s11]) >> 2;
        down[dIdx + 1] = (rgba[s00 + 1] + rgba[s01 + 1] + rgba[s10 + 1] + rgba[s11 + 1]) >> 2;
        down[dIdx + 2] = (rgba[s00 + 2] + rgba[s01 + 2] + rgba[s10 + 2] + rgba[s11 + 2]) >> 2;
        down[dIdx + 3] = 255;
      }
    }
    const downRes = scanQrFn(down, dw, dh, { inversionAttempts: 'attemptBoth' });
    if (downRes?.data) {
      const parsed = parseSwissQrCodePayload(downRes.data);
      if (parsed) return parsed;
    }
  }

  return null;
}

/**
 * Décode un éventuel QR-code suisse (SPC 0200) depuis un buffer PNG.
 * Explore : 1) la zone carrée du QR-code suisse (bas-centre, variantes binarisées et 2x),
 * 2) la zone élargie du bulletin, 3) le tiers inférieur complet, 4) la page entière.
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

  const cropZones: Array<[number, number, number, number]> = [
    [0.24, 0.58, 0.40, 0.40], // Zone standard du QR-code suisse (46x46mm en bas-centre)
    [0.18, 0.48, 0.54, 0.50], // Zone élargie si scan légèrement décalé ou recadré
  ];

  for (const [fx, fy, fw, fh] of cropZones) {
    const qrX = Math.max(0, Math.floor(width * fx));
    const qrY = Math.max(0, Math.floor(height * fy));
    const qrW = Math.min(width - qrX, Math.floor(width * fw));
    const qrH = Math.min(height - qrY, Math.floor(height * fh));
    if (qrW > 80 && qrH > 80) {
      const qrRegion = cropRgbaRegion(png, qrX, qrY, qrW, qrH);
      const parsed = tryScanQrWithVariants(qrRegion, qrW, qrH);
      if (parsed) return parsed;
    }
  }

  // Zone inférieure complète (bulletin de versement QR suisse)
  const startY = Math.max(0, Math.floor(height * 0.48));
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

  // Fallback page complète (si document pivoté ou mise en page non standard)
  const fullPixels = new Uint8ClampedArray(data.buffer, data.byteOffset, width * height * 4);
  const fullQr = scanQrFn(fullPixels, width, height, {
    inversionAttempts: 'attemptBoth',
  });
  if (fullQr?.data) {
    return parseSwissQrCodePayload(fullQr.data);
  }

  return null;
}

/**
 * Rend toutes les pages du PDF en PNG 300 DPI par lots de 15 pages afin d'éviter tout timeout
 * sur de très gros documents (50–200+ pages).
 */
async function renderPdfPagesToPngFiles(
  pdfPath: string,
  outDir: string,
  totalPages: number,
  dpi = 300,
  onBatchProgress?: (donePages: number) => void,
): Promise<Map<number, string>> {
  const pageFiles = new Map<number, string>();
  const hasPdftoppm = await commandExists('pdftoppm');
  const hasGs = hasPdftoppm ? false : await commandExists('gs');

  if (!hasPdftoppm && !hasGs) {
    throw new Error(
      "Aucun moteur de rendu PDF local (poppler-utils / Ghostscript) n'est installé sur cette machine pour exécuter l'OCR.",
    );
  }

  const batchSize = 15;
  for (let start = 1; start <= totalPages; start += batchSize) {
    const end = Math.min(totalPages, start + batchSize - 1);

    if (hasPdftoppm) {
      const prefix = path.join(outDir, 'page');
      logInfo('OCR', `Rendu PDF -> PNG ${dpi} DPI via pdftoppm (pages ${start}–${end}/${totalPages})`);
      await execFileAsync(
        'pdftoppm',
        ['-png', '-r', String(dpi), '-f', String(start), '-l', String(end), pdfPath, prefix],
        { timeout: 300_000 },
      );
    } else {
      const batchPattern = path.join(outDir, `batch-${start}-%04d.png`);
      logInfo('OCR', `Rendu PDF -> PNG ${dpi} DPI via Ghostscript (pages ${start}–${end}/${totalPages})`);
      await execFileAsync(
        'gs',
        [
          '-q',
          '-dNOPAUSE',
          '-dBATCH',
          '-sDEVICE=png16m',
          `-r${dpi}`,
          `-dFirstPage=${start}`,
          `-dLastPage=${end}`,
          `-sOutputFile=${batchPattern}`,
          pdfPath,
        ],
        { timeout: 300_000 },
      );
      // Renommer avec le numéro de page global
      const batchFiles = fs
        .readdirSync(outDir)
        .filter((f) => f.startsWith(`batch-${start}-`) && f.endsWith('.png'))
        .sort();
      for (let idx = 0; idx < batchFiles.length; idx++) {
        const globalPage = start + idx;
        fs.renameSync(
          path.join(outDir, batchFiles[idx]),
          path.join(outDir, `page-${String(globalPage).padStart(4, '0')}.png`),
        );
      }
    }

    onBatchProgress?.(end);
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

async function execTesseractArgs(args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('tesseract', args, {
      timeout: 90_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout || '';
  } catch {
    return '';
  }
}

/**
 * Exécute un OCR fin multi-passes avec Tesseract LSTM (300 DPI).
 * Si --psm 3 produit un texte trop pauvre, complète avec --psm 4 / --psm 6 et conserve la lecture la plus riche.
 */
async function runNativeTesseract(imagePath: string): Promise<string> {
  const primaryPasses = [
    [imagePath, 'stdout', '-l', 'fra+deu', '--oem', '1', '--psm', '3', '-c', 'preserve_interword_spaces=1'],
    [imagePath, 'stdout', '-l', 'fra', '--oem', '1', '--psm', '3', '-c', 'preserve_interword_spaces=1'],
  ];

  let bestText = '';
  for (const args of primaryPasses) {
    const out = (await execTesseractArgs(args)).trim();
    if (out.length > bestText.length) {
      bestText = out;
    }
    if (bestText.length >= 120) break;
  }

  // Passe complémentaire en colonnes / bloc uniforme si le texte principal semble fragmenté
  if (bestText.length < 120) {
    const secondaryPasses = [
      [imagePath, 'stdout', '-l', 'fra+deu', '--oem', '1', '--psm', '4', '-c', 'preserve_interword_spaces=1'],
      [imagePath, 'stdout', '-l', 'fra+deu', '--oem', '1', '--psm', '6'],
      [imagePath, 'stdout', '--psm', '6'],
    ];
    for (const args of secondaryPasses) {
      const out = (await execTesseractArgs(args)).trim();
      if (out.length > bestText.length) {
        bestText = out;
      }
      if (bestText.length >= 120) break;
    }
  }

  return bestText;
}

/**
 * Passe TOUTES les pages du PDF à l'OCR fin (300 DPI + décodage QR-facture suisse SPC 0200)
 * avant analyse, conformément au cahier des charges (point 22).
 * Aucun fichier temporaire n'est conservé sur disque (nettoyage systématique dans finally).
 */
export async function extractPdfPagesWithLocalOcr(
  pdfBuffer: Buffer,
  options?: {
    forceOcr?: boolean;
    onProgress?: OcrProgressCallback;
  },
): Promise<PageText[]> {
  const forceOcr = options?.forceOcr !== false; // true par défaut (règle 22)
  const report = options?.onProgress;

  report?.(5, 'Lecture structure PDF', 'Inspection du nombre de pages et des métadonnées…');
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
      10,
      'Rendu haute résolution (300 DPI)',
      `Conversion temporaire en mémoire de ${totalPages} page(s) pour lecture OCR fine et détection QR…`,
    );

    const renderedPages = await renderPdfPagesToPngFiles(
      pdfPath,
      tmpDir,
      totalPages,
      300,
      (donePages) => {
        const pct = 10 + Math.round((donePages / Math.max(1, totalPages)) * 12);
        report?.(
          pct,
          `Rendu 300 DPI (${donePages}/${totalPages})`,
          `${donePages} page(s) sur ${totalPages} rendue(s) en PNG haute définition…`,
        );
      },
    );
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
      const progressPct = 22 + Math.round(((i + 1) / Math.max(1, totalPages)) * 38);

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

      const qrTextBlock = qrData ? `\n${formatSwissQrAsText(qrData)}` : '';
      const cleanOcr = ocrText.trim();
      const embeddedText = page.text.trim();

      // Priorité à l'OCR fin (règle 22) en tête, avec le bloc QR structuré en fin de page pour ne pas polluer le corps central
      let combinedText = `${cleanOcr}${qrTextBlock}`.trim();
      if (cleanOcr.length < 40 && embeddedText.length > cleanOcr.length) {
        combinedText = `${embeddedText}${cleanOcr ? `\n${cleanOcr}` : ''}${qrTextBlock}`.trim();
      }

      const elapsedMs = Date.now() - pageStartMs;
      logInfo(
        'OCR',
        `Page ${page.pageNumber}/${totalPages} traitée en ${elapsedMs} ms (ocr=${cleanOcr.length} car., total=${combinedText.length} car., QR=${qrData ? 'oui' : 'non'})`,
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
