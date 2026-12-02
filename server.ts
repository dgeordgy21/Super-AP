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
  importMch2AccountsBatch,
  listMch2Accounts,
  listProcessedInvoices,
  listSupplierRules,
  recordExportedBatch,
  updateCommuneSettings,
  upsertMch2Account,
} from './server/db';
import { logError, logInfo, logWarn } from './server/logger';
import { extractPdfPagesWithLocalOcr, renderSinglePdfPageToPng } from './server/ocrUtils';
import {
  analyzeMultiInvoicePdfWithOllama,
  checkOllamaStatus,
  pullOllamaModel,
} from './server/ollamaAnalyzer';
import { generateDemoBatchBundle, getPdfPageCount, splitPdfByRanges } from './server/pdfUtils';
import { generateCresusImportTxt } from './src/lib/cresusExport';
import { parseInvoicesFromPageTexts } from './src/lib/localPdfParser';
import { parseMch2WindowsTabTxt } from './src/lib/mch2Import';
import { generateOpaePain001Xml } from './src/lib/opaeXml';
import {
  getInvoiceValidationErrors,
  validateDebtorSettingsForOpae,
} from './src/lib/swissValidation';
import type {
  AnalyzeProgressEvent,
  CommuneSettings,
  ExtractedInvoice,
  Mch2Account,
} from './src/lib/types';

// Initialiser SQLite au démarrage
getDb();
logInfo('INIT', 'Base SQLite locale initialisée (mode 100 % auto-hébergé, sans stockage PDF).');

const app = express();
app.use(express.json({ limit: '10mb' }));

// Stockage strictement en mémoire : aucun PDF d'entrée n'est écrit sur disque
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 150 * 1024 * 1024, // 150 Mo max pour gros lots scannés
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
  res.json({ ok: true, selfHosted: true });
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
  logInfo(
    'SETTINGS',
    `Paramètres mis à jour (commune="${updated.communeName}", moteur=${updated.analysisProvider}, modèle=${updated.ollamaModel})`,
  );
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
    logInfo('OLLAMA', `Test connexion ${targetUrl} -> reachable=${status.reachable}, modèles=${status.models.length}`);
    res.json(status);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'URL Ollama invalide.';
    logWarn('OLLAMA', `Test connexion échoué : ${message}`);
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
    logError('OLLAMA', 'Erreur téléchargement modèle', err);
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
  logInfo('MCH2', `Compte ${body.code} ajouté/mis à jour (${list.length} comptes au total)`);
  res.json(list);
});

app.post('/api/accounts/import', upload.single('file'), (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Aucun fichier texte de plan comptable fourni.' });
      return;
    }

    const replaceExisting =
      req.body?.replaceExisting === 'true' || req.body?.replaceExisting === true;
    const parsedAccounts = parseMch2WindowsTabTxt(req.file.buffer);
    if (parsedAccounts.length === 0) {
      res.status(400).json({
        error:
          'Aucun compte valide trouvé dans ce fichier. Format attendu : colonnes séparées par tabulation (Numéro [TAB] Libellé).',
      });
      return;
    }

    const updatedAccounts = importMch2AccountsBatch(parsedAccounts, replaceExisting);
    logInfo(
      'MCH2',
      `Import plan comptable "${req.file.originalname}" : ${parsedAccounts.length} comptes importés, replace=${replaceExisting}`,
    );

    res.json({
      accounts: updatedAccounts,
      importedCount: parsedAccounts.length,
      skippedCount: 0,
      encoding: 'UTF-8 / Windows-1252',
      replaceExisting,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erreur lors de l'importation du plan comptable.";
    logError('MCH2', "Échec de l'import du plan comptable", err);
    res.status(500).json({ error: message });
  }
});

app.delete('/api/accounts/:code', (req, res) => {
  const list = deleteMch2Account(req.params.code);
  logInfo('MCH2', `Compte ${req.params.code} supprimé`);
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
  logInfo('DUPLICATES', `Empreinte #${id} supprimée du registre`);
  res.json(listProcessedInvoices());
});

app.delete('/api/duplicates', (_req, res) => {
  clearProcessedInvoices();
  logInfo('DUPLICATES', 'Registre anti-doublons vidé');
  res.json([]);
});

app.post('/api/invoices/demo', async (req, res) => {
  try {
    const rawDate = typeof req.body?.paymentDate === 'string' ? req.body.paymentDate : undefined;
    const paymentDate =
      rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : new Date().toISOString().slice(0, 10);

    const settings = getCommuneSettings();
    const bundle = await generateDemoBatchBundle(settings.defaultCreditAccount, paymentDate);
    const checkedInvoices = detectDuplicatesForBatch(bundle.invoices);

    logInfo('DEMO', `Lot démo généré (date paiement/comptable=${paymentDate}, ${checkedInvoices.length} factures)`);

    res.json({
      filename: 'Lot_Factures_Commune_Vaud_Demo.pdf',
      totalPages: await getPdfPageCount(bundle.pdfBuffer),
      paymentDate,
      pdfBase64: bundle.pdfBuffer.toString('base64'),
      invoices: checkedInvoices,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur lors de la génération du lot démo.';
    logError('DEMO', 'Erreur génération lot démo', err);
    res.status(500).json({ error: message });
  }
});

app.post('/api/invoices/analyze', upload.single('pdf'), async (req, res) => {
  // Désactiver les timeouts HTTP pour les très gros PDF + Ollama CPU (règle 24)
  req.setTimeout(0);
  res.setTimeout(0);

  const isStreaming = req.query.stream === '1';

  const emitEvent = (event: AnalyzeProgressEvent) => {
    if (!isStreaming || res.writableEnded) return;
    res.write(`${JSON.stringify(event)}\n`);
  };

  try {
    if (!req.file) {
      res.status(400).json({ error: 'Aucun fichier PDF fourni.' });
      return;
    }

    if (req.file.mimetype !== 'application/pdf' && !req.file.originalname.toLowerCase().endsWith('.pdf')) {
      res.status(400).json({ error: 'Le fichier importé doit être au format PDF.' });
      return;
    }

    const rawPaymentDate =
      typeof req.body?.paymentDate === 'string' ? req.body.paymentDate.trim() : '';
    const paymentDate = /^\d{4}-\d{2}-\d{2}$/.test(rawPaymentDate)
      ? rawPaymentDate
      : new Date().toISOString().slice(0, 10);

    const totalPages = await getPdfPageCount(req.file.buffer);
    if (totalPages < 1) {
      res.status(400).json({ error: 'Le document PDF ne contient aucune page exploitable.' });
      return;
    }

    if (isStreaming) {
      res.status(200);
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
    }

    const settings = getCommuneSettings();
    const mch2Accounts = listMch2Accounts();
    const supplierRules = listSupplierRules();
    const recentInvoices = listProcessedInvoices();

    logInfo(
      'ANALYZE',
      `Début traitement "${req.file.originalname}" (${totalPages} page(s), ${(req.file.size / 1024).toFixed(0)} Ko, datePaiement=${paymentDate}, moteur=${settings.analysisProvider})`,
    );

    const onProgress = (percent: number, step: string, detail: string) => {
      emitEvent({
        type: 'progress',
        percent,
        step,
        detail,
        timestamp: new Date().toISOString(),
      });
    };

    onProgress(
      2,
      'Initialisation',
      `Document "${req.file.originalname}" chargé en mémoire (${totalPages} page(s), date de paiement & comptable : ${paymentDate}).`,
    );

    let extracted: ExtractedInvoice[];
    if (settings.analysisProvider === 'local_rules') {
      // Règle 23 : passage systématique par l'OCR fin avant l'extraction
      const pages = await extractPdfPagesWithLocalOcr(req.file.buffer, {
        forceOcr: true,
        onProgress,
      });

      const totalChars = pages.reduce((sum, p) => sum + p.text.trim().length, 0);
      const hasAnyQr = pages.some((p) => Boolean(p.qrData));
      if (totalChars < 10 && !hasAnyQr) {
        throw new Error(
          "Impossible de lire du texte ou un QR-code suisse dans ce PDF (document vide ou résolution insuffisante).",
        );
      }

      onProgress(78, 'Découpage & libellés Crésus', 'Regroupement des factures, imputation MCH2 et construction des libellés…');
      extracted = parseInvoicesFromPageTexts({
        pages,
        settings,
        mch2Accounts,
        supplierRules,
        paymentDate,
        recentInvoices,
      });
    } else {
      extracted = await analyzeMultiInvoicePdfWithOllama({
        pdfBuffer: req.file.buffer,
        totalPages,
        settings,
        mch2Accounts,
        supplierRules,
        recentInvoices,
        paymentDate,
        onProgress,
      });
    }

    onProgress(98, 'Vérification des doublons', 'Contrôle des empreintes IBAN / QRR / montant dans SQLite…');
    const checkedInvoices = detectDuplicatesForBatch(extracted);
    const dupCount = checkedInvoices.filter((i) => Boolean(i.duplicateMatch)).length;

    logInfo(
      'ANALYZE',
      `Analyse terminée pour "${req.file.originalname}" : ${checkedInvoices.length} facture(s) détectée(s), ${dupCount} doublon(s) signalé(s).`,
    );

    const payload = {
      filename: req.file.originalname,
      totalPages,
      provider: settings.analysisProvider,
      paymentDate,
      invoices: checkedInvoices,
    };

    if (isStreaming) {
      onProgress(100, 'Terminé', `${checkedInvoices.length} facture(s) prête(s) à être vérifiée(s).`);
      emitEvent({ type: 'result', payload });
      res.end();
    } else {
      res.json(payload);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erreur lors de l'analyse du PDF.";
    logError('ANALYZE', `Échec analyse PDF : ${message}`, err);
    if (isStreaming && res.headersSent) {
      emitEvent({ type: 'error', error: message });
      res.end();
    } else {
      res.status(500).json({ error: message });
    }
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
    logError('PDF_RENDER', message, err);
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
    const debtorErrors = validateDebtorSettingsForOpae(settings);
    if (debtorErrors.length > 0) {
      res.status(400).json({
        error: `Paramètres communaux non conformes OPAE SPS 2026 : ${debtorErrors[0]}`,
      });
      return;
    }

    const batchDate = new Date().toISOString().slice(0, 10);
    const batchRef = `LOT-${batchDate}-${String(Date.now()).slice(-4)}`;

    const zip = new JSZip();

    // 1. Écritures comptables Crésus Comptabilité (.txt)
    const cresusTxt = generateCresusImportTxt(validated, settings);
    zip.file('01_ecritures_cresus.txt', cresusTxt);

    // 2. Fichier OPAE XML ISO 20022 (pain.001.001.09.ch.03)
    const opaeXml = generateOpaePain001Xml(validated, settings, { msgId: batchRef });
    zip.file('02_paiement_opae_pain001.xml', opaeXml);

    // 3. Découpage PDF : validées dans factures_pdf/ et exclues/non traitées dans factures_exclues/ (règle 18)
    const { validated: splitValidated, excluded: splitExcluded } = await splitPdfByRanges(
      req.file.buffer,
      invoices,
    );
    const pdfFolder = zip.folder('factures_pdf');
    for (const item of splitValidated) {
      pdfFolder?.file(item.filename, item.buffer);
    }

    if (splitExcluded.length > 0) {
      const excludedFolder = zip.folder('factures_exclues');
      for (const item of splitExcluded) {
        excludedFolder?.file(item.filename, item.buffer);
      }
    }

    // 4. Bordereau récapitulatif pour le boursier communal
    const excludedInvoices = invoices.filter((inv) => inv.status !== 'validated');
    const totalChf = validated
      .filter((i) => i.currency === 'CHF')
      .reduce((sum, i) => sum + Number(i.amount), 0);
    const totalEur = validated
      .filter((i) => i.currency === 'EUR')
      .reduce((sum, i) => sum + Number(i.amount), 0);

    const summaryLines = [
      `BORDEREAU RECAPITULATIF — ${settings.communeName}`,
      `Lot : ${batchRef} | Date d'export : ${new Date().toLocaleString('fr-CH')}`,
      `Norme OPAE : pain.001.001.09.ch.03 | Compte débiteur : ${settings.iban} (${settings.bic})`,
      `Factures validées : ${validated.length} | Factures exclues/non traitées : ${excludedInvoices.length}`,
      `Total CHF : ${totalChf.toFixed(2)} CHF` + (totalEur > 0 ? ` | Total EUR : ${totalEur.toFixed(2)} EUR` : ''),
      '',
      'DETAIL DES FACTURES VALIDEES (factures_pdf/) :',
      ...validated.map((inv, idx) => {
        const pdfName = splitValidated[idx]?.filename || '-';
        return `${idx + 1}. ${inv.supplierName} | Pièce: ${inv.invoiceNumber} | Date: ${inv.invoiceDate} | Débit: ${inv.debitAccount} -> Crédit: ${inv.creditAccount} | Libellé: ${inv.cresusLabel} | ${Number(inv.amount).toFixed(2)} ${inv.currency} | PDF: factures_pdf/${pdfName}`;
      }),
    ];

    if (excludedInvoices.length > 0) {
      summaryLines.push(
        '',
        'FACTURES EXCLUES / NON TRAITEES (factures_exclues/) :',
        ...excludedInvoices.map((inv, idx) => {
          const pdfName = splitExcluded[idx]?.filename || '-';
          return `${idx + 1}. ${inv.supplierName} | Pièce: ${inv.invoiceNumber} | Statut: ${inv.status} | ${Number(inv.amount).toFixed(2)} ${inv.currency} | PDF: factures_exclues/${pdfName}`;
        }),
      );
    }

    summaryLines.push('', 'Note : Aucun PDF source ou découpé n’est conservé sur le serveur.');
    zip.file('00_bordereau_recapitulatif.txt', summaryLines.join('\r\n') + '\r\n');

    // Enregistrer uniquement les empreintes légères dans SQLite (zéro stockage PDF)
    recordExportedBatch(validated, batchRef);

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    logInfo(
      'EXPORT_ZIP',
      `Lot ${batchRef} exporté : ${splitValidated.length} validée(s) (${totalChf.toFixed(2)} CHF), ${splitExcluded.length} exclue(s) dans factures_exclues/`,
    );

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="Lot_Factures_${batchDate}.zip"`);
    res.send(zipBuffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erreur lors de la génération de l'archive ZIP.";
    logError('EXPORT_ZIP', message, err);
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

  const httpServer = app.listen(port, '0.0.0.0', () => {
    logInfo('HTTP', `Serveur Bourse Vaud prêt sur http://0.0.0.0:${port} (NODE_ENV=${process.env.NODE_ENV || 'development'})`);
  });

  // Désactiver le timeout HTTP par défaut (5 min sous Node 18+) pour les très gros PDF sous Ollama CPU
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 0;
  httpServer.keepAliveTimeout = 0;
}

startServer();
