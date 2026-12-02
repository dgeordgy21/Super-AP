import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_COMMUNE_SETTINGS, DEFAULT_MCH2_ACCOUNTS } from '../src/lib/mch2Defaults';
import { computeInvoiceFingerprints, normalizeIban } from '../src/lib/swissValidation';
import type {
  CommuneSettings,
  DuplicateMatch,
  ExtractedInvoice,
  Mch2Account,
  ProcessedInvoiceRecord,
} from '../src/lib/types';

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;

  const dbPath = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.resolve(process.cwd(), 'data', 'boursier.db');

  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS commune_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      commune_name TEXT NOT NULL,
      street TEXT NOT NULL,
      postal_code TEXT NOT NULL,
      city TEXT NOT NULL,
      iban TEXT NOT NULL,
      bic TEXT NOT NULL,
      default_credit_account TEXT NOT NULL,
      cresus_separator TEXT NOT NULL,
      cresus_date_format TEXT NOT NULL,
      cresus_include_header INTEGER NOT NULL DEFAULT 1,
      fiscal_year INTEGER NOT NULL,
      analysis_provider TEXT NOT NULL DEFAULT 'local_rules',
      ollama_url TEXT NOT NULL DEFAULT 'http://localhost:11434',
      ollama_model TEXT NOT NULL DEFAULT 'qwen2.5:1.5b'
    );

    CREATE TABLE IF NOT EXISTS mch2_accounts (
      code TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      category TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS supplier_rules (
      supplier_key TEXT PRIMARY KEY,
      supplier_name TEXT NOT NULL,
      debit_account TEXT NOT NULL,
      default_description TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS processed_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fingerprint TEXT NOT NULL,
      secondary_fingerprint TEXT NOT NULL,
      supplier_name TEXT NOT NULL,
      supplier_iban TEXT NOT NULL,
      invoice_number TEXT NOT NULL,
      qr_reference TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL,
      invoice_date TEXT NOT NULL,
      debit_account TEXT NOT NULL,
      credit_account TEXT NOT NULL,
      description TEXT NOT NULL,
      processed_at TEXT NOT NULL,
      batch_ref TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_processed_fp ON processed_invoices(fingerprint);
    CREATE INDEX IF NOT EXISTS idx_processed_sec_fp ON processed_invoices(secondary_fingerprint);
  `);

  // Migration sécurisée si la base SQLite existait déjà avant l'ajout des colonnes locales
  const cols = db.prepare('PRAGMA table_info(commune_settings)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('analysis_provider')) {
    db.exec("ALTER TABLE commune_settings ADD COLUMN analysis_provider TEXT NOT NULL DEFAULT 'ollama'");
  }
  if (!colNames.has('ollama_url')) {
    db.exec("ALTER TABLE commune_settings ADD COLUMN ollama_url TEXT NOT NULL DEFAULT 'http://localhost:11434'");
  }
  if (!colNames.has('ollama_model')) {
    db.exec("ALTER TABLE commune_settings ADD COLUMN ollama_model TEXT NOT NULL DEFAULT 'qwen2.5:1.5b'");
  }

  const procCols = db.prepare('PRAGMA table_info(processed_invoices)').all() as Array<{ name: string }>;
  const procColNames = new Set(procCols.map((c) => c.name));
  if (!procColNames.has('cresus_label')) {
    db.exec("ALTER TABLE processed_invoices ADD COLUMN cresus_label TEXT NOT NULL DEFAULT ''");
  }

  const envProvider =
    process.env.AI_PROVIDER === 'ollama'
      ? 'ollama'
      : process.env.AI_PROVIDER === 'local_rules'
        ? 'local_rules'
        : DEFAULT_COMMUNE_SETTINGS.analysisProvider;
  const envOllamaUrl = process.env.OLLAMA_BASE_URL || DEFAULT_COMMUNE_SETTINGS.ollamaUrl;
  const envOllamaModel = process.env.OLLAMA_MODEL || DEFAULT_COMMUNE_SETTINGS.ollamaModel;

  // Initialiser les paramètres communaux par défaut si absents
  const existingSettings = db.prepare('SELECT id FROM commune_settings WHERE id = 1').get();
  if (!existingSettings) {
    db.prepare(`
      INSERT INTO commune_settings (
        id, commune_name, street, postal_code, city, iban, bic,
        default_credit_account, cresus_separator, cresus_date_format,
        cresus_include_header, fiscal_year, analysis_provider, ollama_url, ollama_model
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      1,
      DEFAULT_COMMUNE_SETTINGS.communeName,
      DEFAULT_COMMUNE_SETTINGS.street,
      DEFAULT_COMMUNE_SETTINGS.postalCode,
      DEFAULT_COMMUNE_SETTINGS.city,
      DEFAULT_COMMUNE_SETTINGS.iban,
      DEFAULT_COMMUNE_SETTINGS.bic,
      DEFAULT_COMMUNE_SETTINGS.defaultCreditAccount,
      DEFAULT_COMMUNE_SETTINGS.cresusSeparator,
      DEFAULT_COMMUNE_SETTINGS.cresusDateFormat,
      DEFAULT_COMMUNE_SETTINGS.cresusIncludeHeader ? 1 : 0,
      DEFAULT_COMMUNE_SETTINGS.fiscalYear,
      envProvider,
      envOllamaUrl,
      envOllamaModel,
    );
  } else {
    // Migration douce si la ligne contenait encore l'ancien modèle par défaut non personnalisé
    db.prepare(`
      UPDATE commune_settings SET
        commune_name = ?,
        street = ?,
        postal_code = ?,
        city = ?,
        iban = ?,
        bic = ?,
        default_credit_account = ?,
        cresus_separator = ?,
        cresus_date_format = ?,
        cresus_include_header = ?,
        fiscal_year = ?,
        analysis_provider = ?
      WHERE id = 1
        AND commune_name = 'Commune de Mont-sur-Vaud'
        AND iban IN ('CH5809000000100045678', 'CH9309000000100045678')
    `).run(
      DEFAULT_COMMUNE_SETTINGS.communeName,
      DEFAULT_COMMUNE_SETTINGS.street,
      DEFAULT_COMMUNE_SETTINGS.postalCode,
      DEFAULT_COMMUNE_SETTINGS.city,
      DEFAULT_COMMUNE_SETTINGS.iban,
      DEFAULT_COMMUNE_SETTINGS.bic,
      DEFAULT_COMMUNE_SETTINGS.defaultCreditAccount,
      DEFAULT_COMMUNE_SETTINGS.cresusSeparator,
      DEFAULT_COMMUNE_SETTINGS.cresusDateFormat,
      DEFAULT_COMMUNE_SETTINGS.cresusIncludeHeader ? 1 : 0,
      DEFAULT_COMMUNE_SETTINGS.fiscalYear,
      envProvider,
    );
  }

  // Initialiser le plan comptable MCH2 (Canton de Vaud) si vide
  const accountCount = db.prepare('SELECT COUNT(*) AS cnt FROM mch2_accounts').get() as { cnt: number };
  if (accountCount.cnt === 0) {
    const insertAcc = db.prepare(
      'INSERT INTO mch2_accounts (code, label, category, active) VALUES (?, ?, ?, ?)',
    );
    const seedMany = db.transaction((accounts: Mch2Account[]) => {
      for (const acc of accounts) {
        insertAcc.run(acc.code, acc.label, acc.category, acc.active ? 1 : 0);
      }
    });
    seedMany(DEFAULT_MCH2_ACCOUNTS);
  } else {
    db.prepare(
      'INSERT OR IGNORE INTO mch2_accounts (code, label, category, active) VALUES (?, ?, ?, ?)',
    ).run('9101', 'Compte transitoire / Bourse communale', '9 - Clôture et comptes transitoires', 1);
  }

  // Initialiser une empreinte historique de démonstration (sans aucun PDF stocké) si la base vient d'être créée
  const historyCount = db.prepare('SELECT COUNT(*) AS cnt FROM processed_invoices').get() as { cnt: number };
  if (historyCount.cnt === 0) {
    const seedInv = {
      supplierIban: 'CH9300762011623852957',
      invoiceNumber: 'VN-2026-0412',
      paymentReference: 'Facture VN-2026-0412 Nettoyage',
      referenceType: 'NON',
      amount: 680.0,
      invoiceDate: '2026-10-28',
      supplierName: 'Vaud Nettoyage Sàrl',
    };
    const fp = computeInvoiceFingerprints(seedInv);
    db.prepare(`
      INSERT INTO processed_invoices (
        fingerprint, secondary_fingerprint, supplier_name, supplier_iban,
        invoice_number, qr_reference, amount, currency, invoice_date,
        debit_account, credit_account, description, processed_at, batch_ref
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      fp.exactKey,
      fp.secondaryKey,
      seedInv.supplierName,
      seedInv.supplierIban,
      seedInv.invoiceNumber,
      '',
      seedInv.amount,
      'CHF',
      seedInv.invoiceDate,
      '3144',
      '2000',
      'Nettoyage collège communal oct. 2026',
      '2026-11-02T09:15:00Z',
      'LOT-2026-11-02',
    );
  }

  dbInstance = db;
  return db;
}

export function getCommuneSettings(): CommuneSettings {
  const db = getDb();
  const row = db.prepare('SELECT * FROM commune_settings WHERE id = 1').get() as Record<string, unknown>;
  const providerRaw = String(row.analysis_provider || 'ollama');
  const analysisProvider = providerRaw === 'local_rules' ? 'local_rules' : 'ollama';

  return {
    communeName: String(row.commune_name),
    street: String(row.street),
    postalCode: String(row.postal_code),
    city: String(row.city),
    iban: String(row.iban),
    bic: String(row.bic),
    defaultCreditAccount: String(row.default_credit_account),
    cresusSeparator: row.cresus_separator === 'semicolon' ? 'semicolon' : 'tab',
    cresusDateFormat:
      row.cresus_date_format === 'DD/MM/YYYY' || row.cresus_date_format === 'YYYY-MM-DD'
        ? row.cresus_date_format
        : 'DD.MM.YYYY',
    cresusIncludeHeader: Boolean(row.cresus_include_header),
    fiscalYear: Number(row.fiscal_year),
    analysisProvider,
    ollamaUrl: String(row.ollama_url || process.env.OLLAMA_BASE_URL || DEFAULT_COMMUNE_SETTINGS.ollamaUrl),
    ollamaModel: String(row.ollama_model || process.env.OLLAMA_MODEL || DEFAULT_COMMUNE_SETTINGS.ollamaModel),
  };
}

export function updateCommuneSettings(settings: CommuneSettings): CommuneSettings {
  const db = getDb();
  const analysisProvider = settings.analysisProvider === 'local_rules' ? 'local_rules' : 'ollama';

  db.prepare(`
    UPDATE commune_settings SET
      commune_name = ?,
      street = ?,
      postal_code = ?,
      city = ?,
      iban = ?,
      bic = ?,
      default_credit_account = ?,
      cresus_separator = ?,
      cresus_date_format = ?,
      cresus_include_header = ?,
      fiscal_year = ?,
      analysis_provider = ?,
      ollama_url = ?,
      ollama_model = ?
    WHERE id = 1
  `).run(
    settings.communeName.trim(),
    settings.street.trim(),
    settings.postalCode.trim(),
    settings.city.trim(),
    normalizeIban(settings.iban),
    settings.bic.trim().toUpperCase(),
    settings.defaultCreditAccount.trim(),
    settings.cresusSeparator === 'semicolon' ? 'semicolon' : 'tab',
    settings.cresusDateFormat,
    settings.cresusIncludeHeader ? 1 : 0,
    Number(settings.fiscalYear) || 2026,
    analysisProvider,
    (settings.ollamaUrl || DEFAULT_COMMUNE_SETTINGS.ollamaUrl).trim().replace(/\/+$/, ''),
    (settings.ollamaModel || DEFAULT_COMMUNE_SETTINGS.ollamaModel).trim(),
  );
  return getCommuneSettings();
}

export function listMch2Accounts(): Mch2Account[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT code, label, category, active FROM mch2_accounts ORDER BY code ASC')
    .all() as Array<{ code: string; label: string; category: string; active: number }>;
  return rows.map((r) => ({
    code: r.code,
    label: r.label,
    category: r.category,
    active: Boolean(r.active),
  }));
}

export function upsertMch2Account(acc: Mch2Account): Mch2Account[] {
  const db = getDb();
  db.prepare(`
    INSERT INTO mch2_accounts (code, label, category, active)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      label = excluded.label,
      category = excluded.category,
      active = excluded.active
  `).run(acc.code.trim(), acc.label.trim(), acc.category.trim(), acc.active ? 1 : 0);
  return listMch2Accounts();
}

export function deleteMch2Account(code: string): Mch2Account[] {
  const db = getDb();
  db.prepare('DELETE FROM mch2_accounts WHERE code = ?').run(code.trim());
  return listMch2Accounts();
}

export function importMch2AccountsBatch(
  accounts: Mch2Account[],
  replaceExisting: boolean,
): Mch2Account[] {
  const db = getDb();
  const tx = db.transaction((items: Mch2Account[]) => {
    if (replaceExisting) {
      db.prepare('DELETE FROM mch2_accounts').run();
    }
    const upsert = db.prepare(`
      INSERT INTO mch2_accounts (code, label, category, active)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET
        label = excluded.label,
        category = excluded.category,
        active = excluded.active
    `);
    for (const acc of items) {
      upsert.run(acc.code.trim(), acc.label.trim(), acc.category.trim(), acc.active ? 1 : 0);
    }
  });
  tx(accounts);
  return listMch2Accounts();
}

export function listSupplierRules(): Array<{
  supplierKey: string;
  supplierName: string;
  debitAccount: string;
  defaultDescription: string;
}> {
  const db = getDb();
  const rows = db
    .prepare('SELECT supplier_key, supplier_name, debit_account, default_description FROM supplier_rules')
    .all() as Array<{
    supplier_key: string;
    supplier_name: string;
    debit_account: string;
    default_description: string;
  }>;
  return rows.map((r) => ({
    supplierKey: r.supplier_key,
    supplierName: r.supplier_name,
    debitAccount: r.debit_account,
    defaultDescription: r.default_description,
  }));
}

export function saveSupplierRule(inv: ExtractedInvoice): void {
  const db = getDb();
  const iban = normalizeIban(inv.supplierIban);
  const key = iban || inv.supplierName.trim().toUpperCase();
  if (!key || !inv.debitAccount) return;

  db.prepare(`
    INSERT INTO supplier_rules (supplier_key, supplier_name, debit_account, default_description, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(supplier_key) DO UPDATE SET
      supplier_name = excluded.supplier_name,
      debit_account = excluded.debit_account,
      default_description = excluded.default_description,
      updated_at = excluded.updated_at
  `).run(key, inv.supplierName.trim(), inv.debitAccount.trim(), inv.description.trim(), new Date().toISOString());
}

export function listProcessedInvoices(): ProcessedInvoiceRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM processed_invoices ORDER BY id DESC LIMIT 500')
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: Number(r.id),
    fingerprint: String(r.fingerprint),
    secondaryFingerprint: String(r.secondary_fingerprint),
    supplierName: String(r.supplier_name),
    supplierIban: String(r.supplier_iban),
    invoiceNumber: String(r.invoice_number),
    qrReference: String(r.qr_reference),
    amount: Number(r.amount),
    currency: String(r.currency),
    invoiceDate: String(r.invoice_date),
    debitAccount: String(r.debit_account),
    creditAccount: String(r.credit_account),
    description: String(r.description),
    cresusLabel: String(r.cresus_label || ''),
    processedAt: String(r.processed_at),
    batchRef: String(r.batch_ref),
  }));
}

export function deleteProcessedInvoice(id: number): void {
  const db = getDb();
  db.prepare('DELETE FROM processed_invoices WHERE id = ?').run(id);
}

export function clearProcessedInvoices(): void {
  const db = getDb();
  db.prepare('DELETE FROM processed_invoices').run();
}

export function detectDuplicatesForBatch(invoices: ExtractedInvoice[]): ExtractedInvoice[] {
  const db = getDb();
  const exactStmt = db.prepare('SELECT * FROM processed_invoices WHERE fingerprint = ? LIMIT 1');
  const secStmt = db.prepare('SELECT * FROM processed_invoices WHERE secondary_fingerprint = ? LIMIT 1');

  const seenExactInBatch = new Map<string, ExtractedInvoice>();
  const seenSecondaryInBatch = new Map<string, ExtractedInvoice>();

  return invoices.map((inv) => {
    const fp = computeInvoiceFingerprints({
      supplierIban: inv.supplierIban,
      invoiceNumber: inv.invoiceNumber,
      paymentReference: inv.paymentReference,
      referenceType: inv.referenceType,
      amount: inv.amount,
      invoiceDate: inv.invoiceDate,
      supplierName: inv.supplierName,
    });

    let duplicateMatch: DuplicateMatch | null = null;

    // 1. Vérifier dans l'historique SQLite (saisies antérieures)
    const exactRow = exactStmt.get(fp.exactKey) as Record<string, unknown> | undefined;
    if (exactRow) {
      duplicateMatch = {
        matchedId: Number(exactRow.id),
        source: 'database',
        reason:
          inv.referenceType === 'QRR'
            ? 'Référence QR et montant identiques déjà comptabilisés'
            : 'Même IBAN, numéro de facture et montant déjà comptabilisés',
        previousDate: String(exactRow.processed_at).slice(0, 10),
        previousBatch: String(exactRow.batch_ref),
        previousSupplier: String(exactRow.supplier_name),
        previousAmount: Number(exactRow.amount),
      };
    } else {
      const secRow = secStmt.get(fp.secondaryKey) as Record<string, unknown> | undefined;
      if (secRow) {
        duplicateMatch = {
          matchedId: Number(secRow.id),
          source: 'database',
          reason: 'Même fournisseur, même date de facture et même montant déjà saisis',
          previousDate: String(secRow.processed_at).slice(0, 10),
          previousBatch: String(secRow.batch_ref),
          previousSupplier: String(secRow.supplier_name),
          previousAmount: Number(secRow.amount),
        };
      }
    }

    // 2. Vérifier aussi les doublons à l'intérieur du même PDF
    if (!duplicateMatch) {
      const batchPrev = seenExactInBatch.get(fp.exactKey) || seenSecondaryInBatch.get(fp.secondaryKey);
      if (batchPrev && batchPrev.id !== inv.id) {
        duplicateMatch = {
          matchedId: null,
          source: 'batch',
          reason: `Doublon détecté dans ce même PDF (identique à la facture pages ${batchPrev.pageStart}–${batchPrev.pageEnd})`,
          previousDate: batchPrev.invoiceDate,
          previousBatch: 'Lot actuel',
          previousSupplier: batchPrev.supplierName,
          previousAmount: batchPrev.amount,
        };
      }
    }

    seenExactInBatch.set(fp.exactKey, inv);
    seenSecondaryInBatch.set(fp.secondaryKey, inv);

    const status =
      duplicateMatch && inv.status !== 'excluded' && inv.status !== 'validated'
        ? 'duplicate_blocked'
        : inv.status;

    return {
      ...inv,
      duplicateMatch,
      status,
    };
  });
}

export function recordExportedBatch(invoices: ExtractedInvoice[], batchRef: string): void {
  const db = getDb();
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO processed_invoices (
      fingerprint, secondary_fingerprint, supplier_name, supplier_iban,
      invoice_number, qr_reference, amount, currency, invoice_date,
      debit_account, credit_account, description, cresus_label, processed_at, batch_ref
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction((items: ExtractedInvoice[]) => {
    for (const inv of items) {
      if (inv.status !== 'validated') continue;
      const fp = computeInvoiceFingerprints({
        supplierIban: inv.supplierIban,
        invoiceNumber: inv.invoiceNumber,
        paymentReference: inv.paymentReference,
        referenceType: inv.referenceType,
        amount: inv.amount,
        invoiceDate: inv.invoiceDate,
        supplierName: inv.supplierName,
      });

      insert.run(
        fp.exactKey,
        fp.secondaryKey,
        inv.supplierName.trim(),
        normalizeIban(inv.supplierIban),
        inv.invoiceNumber.trim(),
        inv.referenceType === 'QRR' ? inv.paymentReference.replace(/\s+/g, '') : '',
        Number(inv.amount),
        inv.currency,
        inv.invoiceDate,
        inv.debitAccount.trim(),
        inv.creditAccount.trim(),
        inv.description.trim(),
        inv.cresusLabel.trim(),
        now,
        batchRef,
      );

      saveSupplierRule(inv);
    }
  });

  tx(invoices);
}
