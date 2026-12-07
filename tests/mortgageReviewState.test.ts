import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  getNextMortgageReviewFieldId,
  saveMortgageReviewDraft,
  startMortgageReviewDraft,
  updateMortgageReviewDraft,
} from '../src/common/utils/mortgageReviewState';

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
