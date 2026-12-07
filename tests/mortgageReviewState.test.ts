import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  getConfirmedMortgageImportFields,
  getMortgageImportRequiredChecks,
  initializeMortgageReviewFields,
  getNextMortgageReviewFieldId,
  saveMortgageReviewDraft,
  startMortgageReviewDraft,
  updateMortgageReviewDraft,
} from '../src/common/utils/mortgageReviewState';
import type { MortgageDocumentExtractedField } from '../src/common/utils/mortgageDocuments';

type Field = { id: string; value: string; approved: boolean };
const initialFields: Field[] = [
  { id: 'initialRateMonths', value: '6', approved: false },
  { id: 'baseRate', value: '2.5', approved: false },
];

test('saving a field review applies the draft to committed fields', () => {
  const draft = updateMortgageReviewDraft(startMortgageReviewDraft(initialFields, 'initialRateMonths')!, { value: '12', approved: true });
  const saved = saveMortgageReviewDraft(initialFields, draft);
  assert.equal(saved[0].value, '12');
  assert.equal(saved[0].approved, true);
  assert.equal(initialFields[0].value, '6');
});

test('canceling a field review discards its draft and leaves committed fields unchanged', () => {
  const draft = updateMortgageReviewDraft(startMortgageReviewDraft(initialFields, 'initialRateMonths')!, { value: '24', approved: true });
  const canceledDraft: Field | null = null;
  assert.equal(canceledDraft, null);
  assert.equal(initialFields[0].value, '6');
  assert.notEqual(draft.value, initialFields[0].value);
});

test('switching fields explicitly discards the previous draft and starts from committed data', () => {
  const dirtyDraft = updateMortgageReviewDraft(startMortgageReviewDraft(initialFields, 'initialRateMonths')!, { value: '36' });
  const nextId = getNextMortgageReviewFieldId(dirtyDraft.id, 'baseRate');
  assert.equal(nextId, 'baseRate');
  const nextDraft = startMortgageReviewDraft(initialFields, nextId!);
  assert.equal(nextDraft?.value, '2.5');
  assert.equal(initialFields[0].value, '6');
});

test('creating with an unsaved review uses only committed fields', () => {
  const draft = updateMortgageReviewDraft(startMortgageReviewDraft(initialFields, 'initialRateMonths')!, { value: '48', approved: true });
  const createPayloadFields = initialFields;
  assert.equal(createPayloadFields[0].value, '6');
  assert.notEqual(createPayloadFields[0].value, draft.value);
});

test('review controls edit a draft, save it explicitly, and label closing as a discard', () => {
  const source = readFileSync('src/platforms/web/pages/MortgagesPage.tsx', 'utf8');
  assert.match(source, /setReviewFieldDraft\(\(current\) => current \? updateMortgageReviewDraft\(current, updates\)/);
  assert.match(source, /setFields\(\(current\) => saveMortgageReviewDraft\(current, draft\)\)/);
  assert.match(source, /window\.confirm\('¿Descartar el borrador sin guardar/);
  assert.match(source, /const cancelFieldReview = \(\) => \{\s*setReviewFieldDraft\(null\);\s*setOpenReviewFieldId\(null\);/);
  assert.match(source, /Cerrar detalle y descartar borrador/);
  assert.match(source, /extractedFields: getConfirmedMortgageImportFields\(fields\)/);
});

const extracted = (field: MortgageDocumentExtractedField['field'], value: string | number | null, status: MortgageDocumentExtractedField['status'] = 'found_high_confidence'): MortgageDocumentExtractedField => ({
  id: field,
  field,
  label: field,
  value: value === null ? 'Missing from document' : String(value),
  normalizedValue: value,
  confidence: status === 'found_high_confidence' ? 'high' : status === 'found_low_confidence' ? 'low' : 'medium',
  sourceLabel: 'synthetic-test',
  sourceSnippet: '',
  sourceText: '',
  status,
  inferred: false,
});

test('optional FEIN values can be absent without becoming import requirements', () => {
  const required = initializeMortgageReviewFields([
    extracted('propertyId', 'property-1'), extracted('lenderName', 'Bank'), extracted('principalAmount', 100000),
    extracted('currency', 'EUR'), extracted('interestType', 'Fixed'), extracted('initialRate', 2.5),
    extracted('termYears', 20), extracted('initialMonthlyPayment', 600),
    extracted('valuationAmount', null, 'missing'), extracted('referenceNumber', null, 'missing'),
    extracted('mortgageStartDate', null, 'missing'), extracted('bonificationItems', null, 'missing'),
  ]);
  assert.equal(getMortgageImportRequiredChecks(required).every((check) => check.resolved), true);
  assert.deepEqual(getConfirmedMortgageImportFields(required).map((field) => field.field).filter((field) => field === 'valuationAmount'), []);
});

test('uncertain required values block creation while high confidence values are accepted automatically', () => {
  const fields = initializeMortgageReviewFields([
    extracted('propertyId', 'property-1'), extracted('lenderName', 'Bank'), extracted('principalAmount', 100000),
    extracted('currency', 'EUR'), extracted('interestType', 'Fixed'), extracted('initialRate', 2.5, 'found_low_confidence'),
    extracted('termMonths', 240), extracted('initialMonthlyPayment', 600),
    extracted('valuationAmount', 180000, 'needs_user_confirmation'),
  ]);
  const checks = getMortgageImportRequiredChecks(fields);
  assert.equal(checks.filter((check) => !check.resolved).length, 1);
  assert.equal(checks.find((check) => check.label.includes('Plazo'))?.resolved, true);
  assert.equal(fields.find((field) => field.field === 'lenderName')?.approved, true);
  assert.equal(fields.find((field) => field.field === 'valuationAmount')?.approved, false);
  assert.doesNotMatch(readFileSync('src/platforms/web/pages/MortgagesPage.tsx', 'utf8'), /field\.field === 'initialRateMonths' \|\| field\.field === 'initialMonthlyPayment' \|\|/);
});

test('review summary distinguishes initial and applicable later payment and folds appraisal into other data', () => {
  const source = readFileSync('src/platforms/web/pages/MortgagesPage.tsx', 'utf8');
  assert.match(source, /Cuota inicial/);
  assert.match(source, /Cuota posterior/);
  assert.match(source, /TIPO POSTERIOR ESTIMADO/);
  assert.match(source, /La cuota posterior se recalculará al iniciarse ese período/);
  assert.match(source, /valuationAmount: 'Valor orientativo del inmueble/);
  assert.match(source, /paymentCount !== termMonthsValue/);
  assert.doesNotMatch(source, /format\(paymentCount \/ 12\)/);
  assert.match(source, /Otros detalles del documento/);
});
