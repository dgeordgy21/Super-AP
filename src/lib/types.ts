export type PaymentReferenceType = 'QRR' | 'SCOR' | 'NON';

export type InvoiceStatus = 'pending' | 'validated' | 'duplicate_blocked' | 'excluded';

export type CresusSeparator = 'tab' | 'semicolon';

export type CresusDateFormat = 'DD.MM.YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD';

export type AnalysisProvider = 'ollama' | 'local_rules';

export interface CommuneSettings {
  communeName: string;
  street: string;
  postalCode: string;
  city: string;
  iban: string;
  bic: string;
  defaultCreditAccount: string;
  cresusSeparator: CresusSeparator;
  cresusDateFormat: CresusDateFormat;
  cresusIncludeHeader: boolean;
  fiscalYear: number;
  analysisProvider: AnalysisProvider;
  ollamaUrl: string;
  ollamaModel: string;
}

export interface Mch2Account {
  code: string;
  label: string;
  category: string;
  active: boolean;
}

export interface DuplicateMatch {
  matchedId: number | null;
  source: 'database' | 'batch';
  reason: string;
  previousDate: string;
  previousBatch: string;
  previousSupplier: string;
  previousAmount: number;
}

export interface ExtractedInvoice {
  id: string;
  pageStart: number;
  pageEnd: number;
  supplierName: string;
  supplierStreet: string;
  supplierPostalCode: string;
  supplierCity: string;
  supplierIban: string;
  referenceType: PaymentReferenceType;
  paymentReference: string;
  invoiceNumber: string;
  invoiceDate: string; // YYYY-MM-DD (correspond à la date de paiement / comptable)
  dueDate: string; // YYYY-MM-DD
  executionDate: string; // YYYY-MM-DD (correspond à la date de paiement OPAE)
  amount: number;
  currency: 'CHF' | 'EUR';
  description: string;
  debitAccount: string;
  creditAccount: string;
  cresusLabel: string;
  status: InvoiceStatus;
  duplicateMatch: DuplicateMatch | null;
  confidenceNote: string;
}

export interface ProcessedInvoiceRecord {
  id: number;
  fingerprint: string;
  secondaryFingerprint: string;
  supplierName: string;
  supplierIban: string;
  invoiceNumber: string;
  qrReference: string;
  amount: number;
  currency: string;
  invoiceDate: string;
  debitAccount: string;
  creditAccount: string;
  description: string;
  cresusLabel?: string;
  processedAt: string;
  batchRef: string;
}

export interface AnalyzeProgressEvent {
  type: 'progress' | 'result' | 'error';
  percent?: number;
  step?: string;
  detail?: string;
  timestamp?: string;
  error?: string;
  payload?: {
    filename: string;
    totalPages: number;
    provider: AnalysisProvider;
    paymentDate: string;
    invoices: ExtractedInvoice[];
  };
}
