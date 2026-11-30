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

function cleanText(value: string, maxLen: number): string {
  return (value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function buildEndToEndId(inv: ExtractedInvoice, index: number): string {
  const raw = (inv.invoiceNumber || inv.id || `INV${index + 1}`)
    .replace(/[^A-Za-z0-9/-]/g, '')
    .slice(0, 28);
  return raw ? `E2E-${raw}`.slice(0, 35) : `E2E-${index + 1}`;
}

/**
 * Génère un fichier OPAE XML ISO 20022 conforme aux directives suisses (PostFinance / SIX)
 * Norme : pain.001.001.09.ch.03
 */
export function generateOpaePain001Xml(
  invoices: ExtractedInvoice[],
  settings: CommuneSettings,
  options?: { msgId?: string; creationDateTime?: string },
): string {
  const activeInvoices = invoices.filter((inv) => inv.status === 'validated');
  const nowIso = options?.creationDateTime || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const msgId = cleanText(
    options?.msgId || `OPAE-${nowIso.replace(/[^0-9]/g, '').slice(0, 14)}`,
    35,
  );

  const totalSum = activeInvoices.reduce((acc, inv) => acc + Number(inv.amount || 0), 0);
  const debtorIban = normalizeIban(settings.iban);
  const debtorBic = cleanText(settings.bic || 'POFICHBEXXX', 11);

  // Grouper les transactions par date d'exécution souhaitée (<ReqdExctnDt><Dt>)
  const groupedByDate = new Map<string, ExtractedInvoice[]>();
  for (const inv of activeInvoices) {
    const execDate = /^\d{4}-\d{2}-\d{2}$/.test(inv.executionDate)
      ? inv.executionDate
      : nowIso.slice(0, 10);
    const list = groupedByDate.get(execDate) || [];
    list.push(inv);
    groupedByDate.set(execDate, list);
  }

  const pmtInfBlocks: string[] = [];
  let pmtIndex = 1;
  let globalTxIndex = 0;

  for (const [execDate, groupInvoices] of groupedByDate.entries()) {
    const pmtInfId = cleanText(`${msgId}-P${pmtIndex}`, 35);
    const groupSum = groupInvoices.reduce((acc, inv) => acc + Number(inv.amount || 0), 0);
    const txBlocks: string[] = [];

    for (const inv of groupInvoices) {
      const idx = globalTxIndex++;
      const instrId = cleanText(`INST-${idx + 1}-${inv.id}`, 35);
      const endToEndId = buildEndToEndId(inv, idx);
      const creditorIban = normalizeIban(inv.supplierIban);
      const amountStr = Number(inv.amount).toFixed(2);
      const currency = inv.currency === 'EUR' ? 'EUR' : 'CHF';

      let rmtInfXml = '';
      if (inv.referenceType === 'QRR') {
        const qrr = normalizeQrReference(inv.paymentReference);
        const addtl = inv.description
          ? `\n          <AddtlRmtInf>${escapeXml(cleanText(inv.description, 140))}</AddtlRmtInf>`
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
        const scor = cleanText(inv.paymentReference.replace(/\s+/g, '').toUpperCase(), 25);
        rmtInfXml = `        <RmtInf>
          <Strd>
            <CdtrRefInf>
              <Tp>
                <CdOrPrtry>
                  <Cd>SCOR</Cd>
                </CdOrPrtry>
              </Tp>
              <Ref>${escapeXml(scor)}</Ref>
            </CdtrRefInf>
          </Strd>
        </RmtInf>`;
      } else {
        const ustrd = cleanText(
          inv.paymentReference || `${inv.invoiceNumber ? `Facture ${inv.invoiceNumber} - ` : ''}${inv.description}`,
          140,
        );
        rmtInfXml = `        <RmtInf>
          <Ustrd>${escapeXml(ustrd)}</Ustrd>
        </RmtInf>`;
      }

      const hasAddress = Boolean(inv.supplierStreet || inv.supplierPostalCode || inv.supplierCity);
      const adrLines: string[] = [];
      if (inv.supplierStreet) adrLines.push(`            <StrtNm>${escapeXml(cleanText(inv.supplierStreet, 70))}</StrtNm>`);
      if (inv.supplierPostalCode) adrLines.push(`            <PstCd>${escapeXml(cleanText(inv.supplierPostalCode, 16))}</PstCd>`);
      if (inv.supplierCity) adrLines.push(`            <TwnNm>${escapeXml(cleanText(inv.supplierCity, 35))}</TwnNm>`);
      adrLines.push(`            <Ctry>CH</Ctry>`);

      const pstlAdrXml = hasAddress
        ? `\n          <PstlAdr>\n${adrLines.join('\n')}\n          </PstlAdr>`
        : `\n          <PstlAdr>\n            <Ctry>CH</Ctry>\n          </PstlAdr>`;

      txBlocks.push(`      <CdtTrfTxInf>
        <PmtId>
          <InstrId>${escapeXml(instrId)}</InstrId>
          <EndToEndId>${escapeXml(endToEndId)}</EndToEndId>
        </PmtId>
        <Amt>
          <InstdAmt Ccy="${currency}">${amountStr}</InstdAmt>
        </Amt>
        <Cdtr>
          <Nm>${escapeXml(cleanText(inv.supplierName, 70))}</Nm>${pstlAdrXml}
        </Cdtr>
        <CdtrAcct>
          <Id>
            <IBAN>${escapeXml(creditorIban)}</IBAN>
          </Id>
        </CdtrAcct>
${rmtInfXml}
      </CdtTrfTxInf>`);
    }

    const isEurGroup = groupInvoices.every((inv) => inv.currency === 'EUR');
    const pmtTpInfXml = isEurGroup
      ? `\n      <PmtTpInf>\n        <SvcLvl>\n          <Cd>SEPA</Cd>\n        </SvcLvl>\n      </PmtTpInf>`
      : '';

    pmtInfBlocks.push(`    <PmtInf>
      <PmtInfId>${escapeXml(pmtInfId)}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${groupInvoices.length}</NbOfTxs>
      <CtrlSum>${groupSum.toFixed(2)}</CtrlSum>${pmtTpInfXml}
      <ReqdExctnDt>
        <Dt>${escapeXml(execDate)}</Dt>
      </ReqdExctnDt>
      <Dbtr>
        <Nm>${escapeXml(cleanText(settings.communeName, 70))}</Nm>
        <PstlAdr>
          <StrtNm>${escapeXml(cleanText(settings.street, 70))}</StrtNm>
          <PstCd>${escapeXml(cleanText(settings.postalCode, 16))}</PstCd>
          <TwnNm>${escapeXml(cleanText(settings.city, 35))}</TwnNm>
          <Ctry>CH</Ctry>
        </PstlAdr>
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
      </DbtrAgt>
${txBlocks.join('\n')}
    </PmtInf>`);

    pmtIndex++;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="http://www.six-interbank-clearing.com/de/pain.001.001.09.ch.03.xsd" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${escapeXml(msgId)}</MsgId>
      <CreDtTm>${escapeXml(nowIso)}</CreDtTm>
      <NbOfTxs>${activeInvoices.length}</NbOfTxs>
      <CtrlSum>${totalSum.toFixed(2)}</CtrlSum>
      <InitgPty>
        <Nm>${escapeXml(cleanText(settings.communeName, 70))}</Nm>
      </InitgPty>
    </GrpHdr>
${pmtInfBlocks.join('\n')}
  </CstmrCdtTrfInitn>
</Document>
`;
}
