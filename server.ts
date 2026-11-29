import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import JSZip from 'jszip';
import { createServer as createViteServer } from 'vite';
import {
  clearProcessedInvoices,
  deleteMch2Account,
  deleteProcessedInvoice,
  detectDuplicatesForBatch,
  getCommuneSettings,
  getDb,
  listMch2Accounts,
  listProcessedInvoices,
  listSupplierRules,
  recordExportedBatch,
  updateCommuneSettings,
  upsertMch2Account,
} from './server/db';
import { analyzeMultiInvoicePdfWithGemini } from './server/geminiAnalyzer';
import { extractPdfPagesWithLocalOcr, renderSinglePdfPageToPng } from './server/ocrUtils';
import {
  analyzeMultiInvoicePdfWithOllama,
  checkOllamaStatus,
  pullOllamaModel,
} from './server/ollamaAnalyzer';
import { generateDemoBatchBundle, getPdfPageCount, splitPdfByRanges } from './server/pdfUtils';
import { generateCresusImportTxt } from './src/lib/cresusExport';
import { parseInvoicesFromPageTexts } from './src/lib/localPdfParser';
import { generateOpaePain001Xml } from './src/lib/opaeXml';
import { getInvoiceValidationErrors } from './src/lib/swissValidation';
import type { CommuneSettings, ExtractedInvoice, Mch2Account } from './src/lib/types';

// Initialiser SQLite au démarrage
getDb();

const app = express();
app.use(express.json({ limit: '10mb' }));

// Stockage strictement en mémoire : aucun PDF d'entrée n'est écrit sur disque
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 Mo max
  },
});

// Servir localement les ressources PDF.js (WASM JBIG2/JPEG2000, CMaps, polices standard) pour un rendu 100 % hors-ligne
const pdfjsDistDir = path.resolve(process.cwd(), 'node_modules', 'pdfjs-dist');
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const folderPath = path.join(pdfjsDistDir, folder);
  if (fs.existsSync(folderPath)) {
    app.use(`/pdfjs/${folder}`, express.static(folderPath));
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, geminiConfigured: Boolean(process.env.GEMINI_API_KEY) });
});

app.get('/api/settings', (_req, res) => {
  res.json(getCommuneSettings());
});

app.put('/api/settings', (req, res) => {
  const body = req.body as Partial<CommuneSettings>;
  if (!body.communeName || !body.iban) {
    res.status(400).json({ error: 'Le nom de la commune et son IBAN sont requis.' });
    return;
  }
  const current = getCommuneSettings();
  const updated = updateCommuneSettings({
    ...current,
    ...body,
  });
  res.json(updated);
});

app.get('/api/ollama/status', async (req, res) => {
  try {
    const settings = getCommuneSettings();
    const targetUrl =
      typeof req.query.url === 'string' && req.query.url.trim()
        ? req.query.url.trim()
        : settings.ollamaUrl;
    const status = await checkOllamaStatus(targetUrl);
    res.json(status);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'URL Ollama invalide.';
    res.status(400).json({ reachable: false, url: '', models: [], error: message });
  }
});

app.post('/api/ollama/pull', async (req, res) => {
  try {
    const settings = getCommuneSettings();
    const targetUrl =
      typeof req.body?.url === 'string' && req.body.url.trim()
        ? req.body.url.trim()
        : settings.ollamaUrl;
    const model =
      typeof req.body?.model === 'string' && req.body.model.trim()
        ? req.body.model.trim()
        : settings.ollamaModel;

    const result = await pullOllamaModel(targetUrl, model);
    const status = await checkOllamaStatus(targetUrl);
    res.json({ ...result, models: status.models });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Échec du téléchargement du modèle Ollama.';
    res.status(500).json({ error: message });
  }
});

app.get('/api/accounts', (_req, res) => {
  res.json(listMch2Accounts());
});

app.post('/api/accounts', (req, res) => {
  const body = req.body as Partial<Mch2Account>;
  if (!body.code || !body.label) {
    res.status(400).json({ error: 'Le numéro de compte et le libellé sont requis.' });
    return;
  }
  const list = upsertMch2Account({
    code: String(body.code),
    label: String(body.label),
    category: String(body.category || '3 - Charges communales'),
    active: body.active ?? true,
  });
  res.json(list);
});

app.delete('/api/accounts/:code', (req, res) => {
  const list = deleteMch2Account(req.params.code);
  res.json(list);
});

app.get('/api/duplicates', (_req, res) => {
  res.json(listProcessedInvoices());
});

app.delete('/api/duplicates/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Identifiant invalide' });
    return;
  }
  deleteProcessedInvoice(id);
  res.json(listProcessedInvoices());
});

app.delete('/api/duplicates', (_req, res) => {
  clearProcessedInvoices();
  res.json([]);
});

app.post('/api/invoices/demo', async (_req, res) => {
  try {
    const settings = getCommuneSettings();
    const bundle = await generateDemoBatchBundle(settings.defaultCreditAccount);
    const checkedInvoices = detectDuplicatesForBatch(bundle.invoices);

    res.json({
      filename: 'Lot_Factures_Commune_Vaud_Demo.pdf',
      totalPages: await getPdfPageCount(bundle.pdfBuffer),
      pdfBase64: bundle.pdfBuffer.toString('base64'),
      invoices: checkedInvoices,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur lors de la génération du lot démo.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/invoices/analyze', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Aucun fichier PDF fourni.' });
      return;
    }

    if (req.file.mimetype !== 'application/pdf' && !req.file.originalname.toLowerCase().endsWith('.pdf')) {
      res.status(400).json({ error: 'Le fichier importé doit être au format PDF.' });
      return;
    }

    const totalPages = await getPdfPageCount(req.file.buffer);
    if (totalPages < 1) {
      res.status(400).json({ error: 'Le document PDF ne contient aucune page exploitable.' });
      return;
    }

    const settings = getCommuneSettings();
    const mch2Accounts = listMch2Accounts();
    const supplierRules = listSupplierRules();

    let extracted: ExtractedInvoice[];
    if (settings.analysisProvider === 'gemini') {
      extracted = await analyzeMultiInvoicePdfWithGemini({
        pdfBuffer: req.file.buffer,
        totalPages,
        settings,
        mch2Accounts,
        supplierRules,
      });
    } else if (settings.analysisProvider === 'local_rules') {
      const pages = await extractPdfPagesWithLocalOcr(req.file.buffer);
      const totalChars = pages.reduce((sum, p) => sum + p.text.trim().length, 0);
      const hasAnyQr = pages.some((p) => Boolean(p.qrData));
      if (totalChars < 10 && !hasAnyQr) {
        res.status(422).json({
          error:
            "Impossible de lire du texte ou un QR-code suisse dans ce PDF (document vide ou résolution insuffisante).",
        });
        return;
      }
      extracted = parseInvoicesFromPageTexts({
        pages,
        settings,
        mch2Accounts,
        supplierRules,
      });
    } else {
      extracted = await analyzeMultiInvoicePdfWithOllama({
        pdfBuffer: req.file.buffer,
        totalPages,
        settings,
        mch2Accounts,
        supplierRules,
      });
    }

    const checkedInvoices = detectDuplicatesForBatch(extracted);

    res.json({
      filename: req.file.originalname,
      totalPages,
      provider: settings.analysisProvider,
      invoices: checkedInvoices,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erreur lors de l'analyse du PDF.";
    const status = message.includes('GEMINI_API_KEY') ? 503 : 500;
    res.status(status).json({ error: message });
  }
});

app.post('/api/pdf/render-page', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Aucun fichier PDF fourni.' });
      return;
    }
    const pageNum = Number(req.body?.page || req.query?.page || 1);
    const pngBuffer = await renderSinglePdfPageToPng(req.file.buffer, pageNum);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pngBuffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur de rendu de la page PDF.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/invoices/check-duplicates', (req, res) => {
  const invoices = req.body?.invoices as ExtractedInvoice[] | undefined;
  if (!Array.isArray(invoices)) {
    res.status(400).json({ error: 'Liste de factures invalide.' });
    return;
  }
  res.json({ invoices: detectDuplicatesForBatch(invoices) });
});

app.post('/api/invoices/export-zip', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Le PDF source est requis en mémoire pour effectuer le découpage.' });
      return;
    }

    const rawInvoices = req.body?.invoices;
    if (typeof rawInvoices !== 'string') {
      res.status(400).json({ error: 'Données des factures manquantes.' });
      return;
    }

    const invoices = JSON.parse(rawInvoices) as ExtractedInvoice[];
    const validated = invoices.filter((inv) => inv.status === 'validated');

    if (validated.length === 0) {
      res.status(400).json({ error: 'Aucune facture validée à exporter dans ce lot.' });
      return;
    }

    for (const inv of validated) {
      const errs = getInvoiceValidationErrors(inv);
      if (errs.length > 0) {
        res.status(400).json({
          error: `Facture "${inv.supplierName}" invalide : ${errs[0]}`,
        });
        return;
      }
    }

    const settings = getCommuneSettings();
    const batchDate = new Date().toISOString().slice(0, 10);
    const batchRef = `LOT-${batchDate}-${String(Date.now()).slice(-4)}`;

    const zip = new JSZip();

    // 1. Écritures comptables Crésus Comptabilité (.txt)
    const cresusTxt = generateCresusImportTxt(validated, settings);
    zip.file('01_ecritures_cresus.txt', cresusTxt);

    // 2. Fichier OPAE XML ISO 20022 (pain.001.001.03.ch.02)
    const opaeXml = generateOpaePain001Xml(validated, settings, { msgId: batchRef });
    zip.file('02_paiement_opae_pain001.xml', opaeXml);

    // 3. Découpage PDF : 1 PDF renommé par facture validée
    const splitPdfs = await splitPdfByRanges(req.file.buffer, validated);
    const pdfFolder = zip.folder('factures_pdf');
    for (const item of splitPdfs) {
      pdfFolder?.file(item.filename, item.buffer);
    }

    // 4. Bordereau récapitulatif pour le boursier communal
    const excludedCount = invoices.length - validated.length;
    const totalChf = validated
      .filter((i) => i.currency === 'CHF')
      .reduce((sum, i) => sum + Number(i.amount), 0);
    const totalEur = validated
      .filter((i) => i.currency === 'EUR')
      .reduce((sum, i) => sum + Number(i.amount), 0);

    const summaryLines = [
      `BORDEREAU RECAPITULATIF — ${settings.communeName}`,
      `Lot : ${batchRef} | Date d'export : ${new Date().toLocaleString('fr-CH')}`,
      `Compte débiteur OPAE : ${settings.iban} (${settings.bic})`,
      `Factures validées : ${validated.length} | Factures exclues/ignorées : ${excludedCount}`,
      `Total CHF : ${totalChf.toFixed(2)} CHF` + (totalEur > 0 ? ` | Total EUR : ${totalEur.toFixed(2)} EUR` : ''),
      '',
      'DETAIL DES FACTURES VALIDEES :',
      ...validated.map((inv, idx) => {
        const pdfName = splitPdfs[idx]?.filename || '-';
        return `${idx + 1}. ${inv.supplierName} | Pièce: ${inv.invoiceNumber} | Débit: ${inv.debitAccount} -> Crédit: ${inv.creditAccount} | ${Number(inv.amount).toFixed(2)} ${inv.currency} | PDF: factures_pdf/${pdfName}`;
      }),
      '',
      'Note : Aucun PDF source ou découpé n’est conservé sur le serveur.',
    ];
    zip.file('00_bordereau_recapitulatif.txt', summaryLines.join('\r\n') + '\r\n');

    // Enregistrer uniquement les empreintes légères dans SQLite (zéro stockage PDF)
    recordExportedBatch(validated, batchRef);

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="Lot_Factures_${batchDate}.zip"`);
    res.send(zipBuffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erreur lors de la génération de l'archive ZIP.";
    res.status(500).json({ error: message });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const port = isProd ? Number(process.env.PORT || 3000) : 3000;

  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: process.env.DISABLE_HMR === 'true' ? null : undefined,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) {
          next();
          return;
        }
        const code = result.code.replace(
          /transport\.connect\(createHMRHandler\(handleMessage\)\);?/g,
          '/* HMR disabled */',
        );
        res.type('application/javascript').send(code);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Serveur Bourse Vaud prêt sur http://0.0.0.0:${port}`);
  });
}

startServer();
