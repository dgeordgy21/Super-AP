import { normalizeIban, normalizeQrReference } from './swissValidation';
import type { CommuneSettings, ExtractedInvoice } from './types';

function escapeXml(value: string): string {
  return (value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Nettoie une chaîne selon le jeu de caractères latins autorisé par SIX SPS 2026 (pain.001.001.09.ch.03).
 */
export function cleanSwissText(value: string, maxLen: number): string {
  return (value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF€]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Sépare une rue et son numéro de bâtiment pour les balises structurées SPS 2026 (<StrtNm> + <BldgNb>).
 */
export function splitStreetAndBuildingNumber(rawStreet: string): {
  strtNm?: string;
  bldgNb?: string;
} {
  const cleaned = cleanSwissText(rawStreet, 86);
  if (!cleaned) return {};

  // Ne pas découper les cases postales (ex. "Case postale 120")
  if (/^(case\s+postale|postfach|cp\b)/i.test(cleaned)) {
    return { strtNm: cleaned.slice(0, 70) };
  }

  const match = /^(.+?)\s+(\d+[A-Za-z]?(?:[/-]\d+[A-Za-z]?)?)$/.exec(cleaned);
  if (match && match[1].trim().length >= 2) {
    return {
      strtNm: match[1].trim().slice(0, 70),
      bldgNb: match[2].trim().slice(0, 16),
    };
  }

  return { strtNm: cleaned.slice(0, 70) };
}

export function deriveCountryFromIban(iban: string): string {
  const normalized = normalizeIban(iban);
  if (/^[A-Z]{2}/.test(normalized)) {
    return normalized.slice(0, 2);
  }
  return 'CH';
}

function generateUuidV4(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toLowerCase();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function buildEndToEndId(inv: ExtractedInvoice, index: number): string {
  const raw = (inv.invoiceNumber || inv.id || `INV${index + 1}`)
    .replace(/[^A-Za-z0-9/-]/g, '')
    .slice(0, 28);
  return raw ? `E2E-${raw}`.slice(0, 35) : `E2E-${index + 1}`;
}

function buildStructuredPostalAddress(params: {
  street?: string;
  postalCode?: string;
  city?: string;
  country?: string;
  indent: string;
}): string {
  const { strtNm, bldgNb } = splitStreetAndBuildingNumber(params.street || '');
  const pstCd = cleanSwissText(params.postalCode || '', 16);
  // SPS 2026 (pain.001.001.09.ch.03) exige <TwnNm> et <Ctry> dans <PstlAdr>
  const twnNm = cleanSwissText(params.city || '', 35);
  const ctry = /^[A-Z]{2}$/.test(params.country || '') ? (params.country as string) : 'CH';

  const lines: string[] = [];
  if (strtNm) lines.push(`${params.indent}  <StrtNm>${escapeXml(strtNm)}</StrtNm>`);
  if (bldgNb) lines.push(`${params.indent}  <BldgNb>${escapeXml(bldgNb)}</BldgNb>`);
  if (pstCd) lines.push(`${params.indent}  <PstCd>${escapeXml(pstCd)}</PstCd>`);
  if (twnNm) lines.push(`${params.indent}  <TwnNm>${escapeXml(twnNm)}</TwnNm>`);
  lines.push(`${params.indent}  <Ctry>${escapeXml(ctry)}</Ctry>`);

  return `\n${params.indent}<PstlAdr>\n${lines.join('\n')}\n${params.indent}</PstlAdr>`;
}

function buildAddtlRmtInf(inv: ExtractedInvoice): string {
  const rawBase = (inv.cresusLabel || inv.description || '')
    .replace(/===+[^\n]{0,80}===+/g, ' ')
    .replace(/\s+(?:CHF|EUR)\s*[\d'’\s]+[.,]\d{2}\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (rawBase && rawBase.length >= 4) {
    return cleanSwissText(rawBase, 140);
  }
  return cleanSwissText(inv.invoiceNumber ? `Facture ${inv.invoiceNumber}` : '', 140);
}

/**
 * Génère un fichier OPAE XML ISO 20022 conforme aux directives suisses SIX SPS 2026 (PostFinance)
 * Norme : urn:iso:std:iso:20022:tech:xsd:pain.001.001.09 / pain.001.001.09.ch.03.xsd
 */
export function generateOpaePain001Xml(
  invoices: ExtractedInvoice[],
  settings: CommuneSettings,
  options?: {
    msgId?: string;
    creationDateTime?: string;
    includeUetr?: boolean;
    uetrProvider?: (index: number) => string;
  },
): string {
  const activeInvoices = invoices.filter((inv) => inv.status === 'validated');
  const nowIso = options?.creationDateTime || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const msgId = cleanSwissText(
    (options?.msgId || `OPAE-${nowIso.replace(/[^0-9]/g, '').slice(0, 14)}`).replace(
      /[^A-Za-z0-9/-]/g,
      '',
    ),
    35,
  );

  const totalSum = activeInvoices.reduce((acc, inv) => acc + Number(inv.amount || 0), 0);
  const debtorIban = normalizeIban(settings.iban);
  const debtorBic = cleanSwissText(settings.bic || 'POFICHBEXXX', 11).replace(/[^A-Za-z0-9]/g, '');

  // Grouper les transactions par date d'exécution (<ReqdExctnDt><Dt>) et par profil de service (CHF/EUR SEPA)
  const grouped = new Map<string, { execDate: string; isEurGroup: boolean; items: ExtractedInvoice[] }>();
  for (const inv of activeInvoices) {
    const execDate = /^\d{4}-\d{2}-\d{2}$/.test(inv.executionDate)
      ? inv.executionDate
      : nowIso.slice(0, 10);
    const isEur = inv.currency === 'EUR';
    const key = `${execDate}|${isEur ? 'EUR' : 'CHF'}`;
    const existing = grouped.get(key) || { execDate, isEurGroup: isEur, items: [] };
    existing.items.push(inv);
    grouped.set(key, existing);
  }

  const pmtInfBlocks: string[] = [];
  let pmtIndex = 1;
  let globalTxIndex = 0;

  for (const { execDate, isEurGroup, items: groupInvoices } of grouped.values()) {
    const pmtInfId = cleanSwissText(`${msgId}-P${pmtIndex}`, 35);
    const txBlocks: string[] = [];

    for (const inv of groupInvoices) {
      const idx = globalTxIndex++;
      const instrId = cleanSwissText(`INST-${idx + 1}-${inv.id.replace(/[^A-Za-z0-9-]/g, '')}`, 35);
      const endToEndId = buildEndToEndId(inv, idx);
      const uetrXml =
        options?.includeUetr || options?.uetrProvider
          ? `\n          <UETR>${escapeXml(
              options?.uetrProvider ? options.uetrProvider(idx) : generateUuidV4(),
            )}</UETR>`
          : '';
      const creditorIban = normalizeIban(inv.supplierIban);
      const creditorCountry = deriveCountryFromIban(creditorIban);
      const amountStr = Number(inv.amount).toFixed(2);
      const currency = inv.currency === 'EUR' ? 'EUR' : 'CHF';

      let rmtInfXml = '';
      if (inv.referenceType === 'QRR') {
        const qrr = normalizeQrReference(inv.paymentReference);
        const addtlText = buildAddtlRmtInf(inv);
        const addtl = addtlText
          ? `\n          <AddtlRmtInf>${escapeXml(addtlText)}</AddtlRmtInf>`
          : '';
        rmtInfXml = `        <RmtInf>
          <Strd>
            <CdtrRefInf>
              <Tp>
                <CdOrPrtry>
                  <Prtry>QRR</Prtry>
                </CdOrPrtry>
              </Tp>
              <Ref>${escapeXml(qrr)}</Ref>
            </CdtrRefInf>${addtl}
          </Strd>
        </RmtInf>`;
      } else if (inv.referenceType === 'SCOR') {
        const scor = cleanSwissText(inv.paymentReference.replace(/\s+/g, '').toUpperCase(), 25);
        const addtlText = buildAddtlRmtInf(inv);
        const addtl = addtlText
          ? `\n          <AddtlRmtInf>${escapeXml(addtlText)}</AddtlRmtInf>`
          : '';
        rmtInfXml = `        <RmtInf>
          <Strd>
            <CdtrRefInf>
              <Tp>
                <CdOrPrtry>
                  <Cd>SCOR</Cd>
                </CdOrPrtry>
              </Tp>
              <Ref>${escapeXml(scor)}</Ref>
            </CdtrRefInf>${addtl}
          </Strd>
        </RmtInf>`;
      } else {
        const ustrd = cleanSwissText(
          inv.paymentReference ||
            `${inv.invoiceNumber ? `Facture ${inv.invoiceNumber} - ` : ''}${buildAddtlRmtInf(inv)}`,
          140,
        );
        rmtInfXml = `        <RmtInf>
          <Ustrd>${escapeXml(ustrd)}</Ustrd>
        </RmtInf>`;
      }

      const creditorAdrXml = buildStructuredPostalAddress({
        street: inv.supplierStreet,
        postalCode: inv.supplierPostalCode,
        city: inv.supplierCity,
        country: creditorCountry,
        indent: '          ',
      });

      txBlocks.push(`      <CdtTrfTxInf>
        <PmtId>
          <InstrId>${escapeXml(instrId)}</InstrId>
          <EndToEndId>${escapeXml(endToEndId)}</EndToEndId>${uetrXml}
        </PmtId>
        <Amt>
          <InstdAmt Ccy="${currency}">${amountStr}</InstdAmt>
        </Amt>
        <Cdtr>
          <Nm>${escapeXml(cleanSwissText(inv.supplierName, 70))}</Nm>${creditorAdrXml}
        </Cdtr>
        <CdtrAcct>
          <Id>
            <IBAN>${escapeXml(creditorIban)}</IBAN>
          </Id>
        </CdtrAcct>
${rmtInfXml}
      </CdtTrfTxInf>`);
    }

    const pmtTpInfXml = isEurGroup
      ? `\n      <PmtTpInf>\n        <SvcLvl>\n          <Cd>SEPA</Cd>\n        </SvcLvl>\n      </PmtTpInf>`
      : '';
    const chrgBrXml = isEurGroup ? `\n      <ChrgBr>SLEV</ChrgBr>` : `\n      <ChrgBr>SHAR</ChrgBr>`;

    pmtInfBlocks.push(`    <PmtInf>
      <PmtInfId>${escapeXml(pmtInfId)}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${groupInvoices.length}</NbOfTxs>${pmtTpInfXml}
      <ReqdExctnDt>
        <Dt>${escapeXml(execDate)}</Dt>
      </ReqdExctnDt>
      <Dbtr>
        <Nm>${escapeXml(cleanSwissText(settings.communeName, 70))}</Nm>
      </Dbtr>
      <DbtrAcct>
        <Id>
          <IBAN>${escapeXml(debtorIban)}</IBAN>
        </Id>
      </DbtrAcct>
      <DbtrAgt>
        <FinInstnId>
          <BICFI>${escapeXml(debtorBic)}</BICFI>
        </FinInstnId>
      </DbtrAgt>${chrgBrXml}
${txBlocks.join('\n')}
    </PmtInf>`);

    pmtIndex++;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09 pain.001.001.09.ch.03.xsd">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${escapeXml(msgId)}</MsgId>
      <CreDtTm>${escapeXml(nowIso)}</CreDtTm>
      <NbOfTxs>${activeInvoices.length}</NbOfTxs>
      <CtrlSum>${totalSum.toFixed(2)}</CtrlSum>
      <InitgPty>
        <Nm>${escapeXml(cleanSwissText(settings.communeName, 70))}</Nm>
      </InitgPty>
    </GrpHdr>
${pmtInfBlocks.join('\n')}
  </CstmrCdtTrfInitn>
</Document>
`;
}
