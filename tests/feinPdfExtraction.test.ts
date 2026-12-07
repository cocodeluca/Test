import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { mortgagePdfPageText } from '../src/common/utils/pdfTextLayout';
import { analyzeMortgageDocument, applyMortgageDocumentAnalysis, createEmptyMortgage } from '../src/common/utils/mortgageDocuments';
import type { OpportunityAttachment, MortgageBonification } from '../src/common/types';
import { cajasurSyntheticText } from './fixtures/cajasurSynthetic';

// A real, entirely synthetic PDF is generated in memory. No personal document is read or written.
const syntheticPdf = () => {
  const lines = cajasurSyntheticText.normalize('NFD').replace(/[\u0300-\u036f]/g, '').split('\n');
  const stream = lines.map((line, i) => `BT /F1 7 Tf 1 0 0 1 20 ${780 - i * 20} Tm (${line.replace(/[\\()]/g, '\\$&')}) Tj ET`).join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2000 820] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Uint8Array(Buffer.from(pdf));
};

test('PDF.js bytes to shared page ordering to FEIN analysis and draft preserves synthetic Cajasur terms', async () => {
  // Native import is needed because pdfjs-dist is ESM and the existing test build is CommonJS.
  const pdfjs = await new Function('return import("pdfjs-dist/legacy/build/pdf.mjs")')();
  const document = await pdfjs.getDocument({ data: syntheticPdf(), useSystemFonts: true }).promise;
  try {
    const page = await document.getPage(1);
    const content = await page.getTextContent();
    const text = mortgagePdfPageText(content.items);
    assert.match(text, /740,89 Euro/);
    const attachment = { id: 'synthetic', name: 'synthetic.pdf', type: 'pdf', mimeType: 'application/pdf', url: '', uploadedAt: '' } as OpportunityAttachment;
    const analysis = await analyzeMortgageDocument(new File([], attachment.name), attachment, text, []);
    const field = (key: string) => analysis.extractedFields.find(item => item.field === key);
    assert.equal(field('lenderName')?.normalizedValue, 'Cajasur Banco');
    for (const [key, value] of Object.entries({ principalAmount: 190000, termYears: 30, totalPayments: 360, initialRate: 2.4, initialRateMonths: 12, baseRate: 3.5, initialMonthlyPayment: 740.89, regularMonthlyPayment: 849.83, valuationAmount: 239158 })) {
      assert.equal(field(key)?.normalizedValue, value, key);
      assert.ok(field(key)?.sourceText, key);
    }
    const draft = applyMortgageDocumentAnalysis(analysis, [], createEmptyMortgage([], { mortgageStartDate: '' }));
    assert.equal(draft.originalLoanAmount, 190000);
    assert.equal(draft.initialMonthlyPayment, 740.89);
    assert.equal(draft.valuationAmount, null);
    assert.equal(draft.mortgageStartDate, '');
  } finally {
    await document.destroy();
  }
});

test('provided local FEIN: PDF.js extraction preserves actual terms and twelve inactive contractual rows', { skip: !process.env.FEIN_PDF_PATH }, async () => {
  const pdfjs = await new Function('return import("pdfjs-dist/legacy/build/pdf.mjs")')();
  const document = await pdfjs.getDocument({ data: new Uint8Array(await readFile(process.env.FEIN_PDF_PATH!)), useSystemFonts: true }).promise;
  try {
    const pages: string[] = [];
    for (let i = 1; i <= document.numPages; i++) {
      pages.push(mortgagePdfPageText((await (await document.getPage(i)).getTextContent()).items));
    }
    const attachment = { id: 'local-fein-check', name: 'local-fein.pdf', type: 'pdf', mimeType: 'application/pdf', url: '', uploadedAt: '' } as OpportunityAttachment;
    const analysis = await analyzeMortgageDocument(new File([], attachment.name), attachment, pages.join('\n\n'), []);
    const field = (key: string) => analysis.extractedFields.find(item => item.field === key);
    assert.equal(field('lenderName')?.normalizedValue, 'Cajasur Banco');
    for (const [key, value] of Object.entries({ principalAmount: 190000, termYears: 30, totalPayments: 360, initialRate: 2.4, initialRateMonths: 12, baseRate: 3.5, initialMonthlyPayment: 740.89, regularMonthlyPayment: 849.83, valuationAmount: 239158 })) assert.equal(field(key)?.normalizedValue, value, key);
    assert.equal(field('mortgageStartDate')?.normalizedValue, null);
    assert.equal(field('valuationAmount')?.status, 'needs_user_confirmation');
    const items = field('bonificationItems')?.normalizedValue as MortgageBonification[];
    const contractual = items.filter(item => item.feinCategory === 'contractual');
    assert.equal(contractual.length, 12);
    assert.equal(items.filter(item => item.feinCategory === 'combined-offered').length, 7);
    assert.deepEqual(contractual.map(item => item.bonusPoints), [0.6, ...Array(11).fill(0.1)]);
    assert.equal(new Set(contractual.map(item => item.label)).size, 12);
    assert.match(contractual[6].label, /Planes.*1\.200/);
    assert.match(contractual[7].label, /Planes.*2\.400/);
    assert.ok(items.every(item => !item.active && item.selectionConfirmed === false));
  } finally {
    await document.destroy();
  }
});
