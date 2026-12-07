import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import type { MortgageBonification, Property, OpportunityAttachment } from '../src/common/types';
import { analyzeMortgageDocument, applyMortgageDocumentAnalysis, createEmptyMortgage } from '../src/common/utils/mortgageDocuments';
import { initializeMortgageReviewFields, getConfirmedMortgageImportFields, isMortgageReviewFieldResolved, saveMortgageReviewDraft, startMortgageReviewDraft } from '../src/common/utils/mortgageReviewState';
import { findEquivalentImportedMortgage, selectMortgageImportProperty } from '../src/common/utils/mortgageImportSafety';
import { getMortgageLaterScenario, getMortgageLaterScenarioAcrossCaps, recognizeMortgageBonification, updateMortgageBonificationChoice } from '../src/common/utils/mortgageBonifications';
import { MortgageImportReviewModal } from '../src/platforms/web/pages/MortgagesPage';
import { cajasurSyntheticText, cajasurPdfJsLayoutText } from './fixtures/cajasurSynthetic';

const { renderToStaticMarkup } = require('react-dom/server');
const property = { id: 'isolated-property', name: 'Inmueble de prueba', currency: 'EUR', address: 'Otra calle de prueba', city: 'Otra ciudad', country: 'Spain' } as Property;
const attachment = { id: 'synthetic', name: 'synthetic.pdf', type: 'pdf', url: '', uploadedAt: '', mimeType: 'application/pdf' } as OpportunityAttachment;
const analyze = (text = cajasurSyntheticText) => analyzeMortgageDocument(new File([], attachment.name), attachment, text, [property]);

test('wrapped PDF.js table preserves all twelve labels and rightmost discounts beyond 100 characters', async () => {
  const analysis = await analyze(cajasurPdfJsLayoutText);
  const items = analysis.extractedFields.find(field => field.field === 'bonificationItems')!.normalizedValue as MortgageBonification[];
  const contractual = items.filter(item => item.feinCategory === 'contractual');
  assert.equal(contractual.length, 12);
  assert.deepEqual(contractual.map(item => item.bonusPoints), [0.6, ...Array(11).fill(0.1)]);
  assert.equal(new Set(contractual.map(item => item.key)).size, 12);
  assert.match(contractual[0].label, /Autonomos/);
  assert.match(contractual[2].label, /Vida-Plus o Amortiz\.Protegido/);
  assert.match(contractual[5].label, /1\.200,00/);
  assert.match(contractual[6].label, /Planes.*1\.200/);
  assert.match(contractual[7].label, /Planes.*2\.400/);
  assert.match(contractual[9].label, /30\.000,00/);
  assert.match(contractual[10].label, /75\.000,00/);
  assert.ok(contractual.every(item => !item.active && item.selectionConfirmed === false));
  assert.equal(recognizeMortgageBonification({ key: 'salary_relationship', label: contractual[6].label }), undefined);
  const confirmed = [0, 1, 2].reduce((choices, index) => updateMortgageBonificationChoice(choices, index, true), contractual);
  assert.deepEqual(getMortgageLaterScenarioAcrossCaps(confirmed, 3.5, [1.1, 1]), { selected: 0.8, applied: 0.8, rate: 2.7 });
  assert.equal(getMortgageLaterScenarioAcrossCaps(confirmed.map(item => ({ ...item, active: true, selectionConfirmed: true })), 3.5, [1.1, 1]).rate, null);
});

test('proposal rows with explicit marks do not classify an unmarked product as offered', async () => {
  const text = cajasurSyntheticText.replace(/^Producto\/servicios[^\n]+/m, 'Producto/servicios\nOfrecido Producto combinado\n√ Nómina-Pensión-Prestación o Autónomos\nSeguro Hogar - Hogar Protegido\n√ Seguro de Vida');
  const analysis = await analyze(text);
  const items = analysis.extractedFields.find(field => field.field === 'bonificationItems')!.normalizedValue as MortgageBonification[];
  const offered = items.filter(item => item.feinCategory === 'combined-offered');
  assert.equal(offered.length, 2);
  assert.ok(offered.every(item => !/hogar/.test(item.label)));
});

test('Cajasur contract and proposal remain separate, unique, inactive and preserve thresholds', async () => {
  const analysis = await analyze();
  const items = analysis.extractedFields.find(field => field.field === 'bonificationItems')!.normalizedValue as MortgageBonification[];
  const contract = items.filter(item => item.feinCategory === 'contractual');
  assert.equal(contract.length, 12);
  assert.equal(new Set(contract.map(item => item.key)).size, 12);
  assert.equal(items.filter(item => item.feinCategory === 'combined-offered').length, 7);
  assert.ok(items.every(item => !item.active && item.selectionConfirmed === false));
  assert.equal(recognizeMortgageBonification(contract[6]), undefined);
  assert.equal(recognizeMortgageBonification(contract[9]), undefined);
  assert.equal(recognizeMortgageBonification({ key: '', label: 'Pensión domiciliada' })?.key, 'salary_relationship');
  assert.equal(analysis.extractedFields.find(field => field.field === 'bonificationMax')?.status, 'needs_user_confirmation');
  const chosen = updateMortgageBonificationChoice(updateMortgageBonificationChoice(contract, 6, true), 7, true);
  assert.equal(chosen[6].active, false);
  assert.equal(chosen[7].active, true);
  const conflicting = contract.map(item => ({ ...item, active: true, selectionConfirmed: true }));
  assert.equal(getMortgageLaterScenario(conflicting, 3.5, 1.1).selected, 1.5);
  assert.equal(getMortgageLaterScenario(conflicting, 3.5, 1).rate, 2.5);
});

test('TAE, insurance premium percentages and penalties cannot become discounts or repeat conditions', async () => {
  const analysis = await analyze(cajasurSyntheticText + '\n1 Nómina-Pensión-Prestación o Autónomos 0,60%\n13 TAE con bonificaciones 3,55%\n14 Seguro penalización cancelación 0,50%\n15 Seguro comisión 0,25%');
  const items = analysis.extractedFields.find(field => field.field === 'bonificationItems')!.normalizedValue as MortgageBonification[];
  assert.equal(items.filter(item => item.feinCategory === 'contractual').length, 12);
  const generic = await analyze('Seguro de hogar: prima anual 2,50% del capital. Bonificación no indicada.\nTAE con bonificación 3,55%.\nSeguro vida: prima 1,5%, bonificación de 0,10 puntos.');
  const discounts = generic.extractedFields.find(field => field.field === 'bonificationItems')?.normalizedValue as MortgageBonification[];
  assert.equal(discounts.length, 1);
  assert.equal(discounts[0].bonusPoints, 0.1);
});

test('nonfinite scalars never resolve review and invalid scenarios stay pending', async () => {
  const analysis = await analyze();
  for (const value of [NaN, Infinity, -Infinity]) {
    const fields = initializeMortgageReviewFields(analysis.extractedFields.map(field => ({ ...field, normalizedValue: value, status: 'found_high_confidence' as const })));
    assert.ok(fields.every(field => !isMortgageReviewFieldResolved(field)));
    assert.equal(getConfirmedMortgageImportFields(fields).length, 0);
    assert.equal(getMortgageLaterScenario([], value, 1.1).rate, null);
    assert.equal(getMortgageLaterScenario([], 3.5, value).rate, null);
    const markup = renderToStaticMarkup(React.createElement(MortgageImportReviewModal, { attachment, analysis: { ...analysis, extractedFields: fields }, properties: [property], onBack() {}, onCancel() {}, onCreate() {} }));
    assert.doesNotMatch(markup, /NaN|Infinity/);
  }
});

test('property confirmation and saved bonus draft reach the candidate; cancellation leaves original unchanged', async () => {
  const analysis = await analyze();
  const fields = initializeMortgageReviewFields(analysis.extractedFields);
  const propertyField = fields.find(field => field.field === 'propertyId')!;
  const confirmed = selectMortgageImportProperty(propertyField, property.id, [property]);
  assert.equal(isMortgageReviewFieldResolved(confirmed), true);
  assert.equal(isMortgageReviewFieldResolved(selectMortgageImportProperty(confirmed, 'deleted', [property])), false);
  const linked = saveMortgageReviewDraft(fields, confirmed);
  const original = startMortgageReviewDraft(linked, linked.find(field => field.field === 'bonificationItems')!.id)!;
  const options = original.normalizedValue as MortgageBonification[];
  const draft = { ...original, normalizedValue: updateMortgageBonificationChoice(options, 0, true), approved: true, status: 'found_low_confidence' as const };
  assert.equal(options[0].active, false);
  const saved = saveMortgageReviewDraft(linked, draft);
  const candidate = applyMortgageDocumentAnalysis({ ...analysis, extractedFields: getConfirmedMortgageImportFields(saved) }, [property], createEmptyMortgage([], { propertyId: '', mortgageStartDate: '' }));
  assert.equal(candidate.propertyId, property.id);
  assert.equal(candidate.activeBonifications.length, 1);
  assert.equal(candidate.originalLoanAmount, 190000);
  assert.equal(candidate.monthlyMortgagePayment, 740.89);
  assert.equal(candidate.mortgageTermMonths, 360);
  assert.equal(candidate.mortgageStartDate, '');
  assert.equal(candidate.valuationAmount, null);
  assert.equal(findEquivalentImportedMortgage(candidate, [{ ...candidate, id: 'existing' }])?.id, 'existing');
  assert.equal(findEquivalentImportedMortgage(candidate, [{ ...candidate, propertyId: 'other' }]), undefined);
  const markup = renderToStaticMarkup(React.createElement(MortgageImportReviewModal, { attachment, analysis: { ...analysis, extractedFields: saved }, properties: [property], mortgages: [{ ...candidate, id: 'existing' }], onBack() {}, onCancel() {}, onCreate() {} }));
  assert.match(markup, /Ya existe una hipoteca equivalente/);
  assert.doesNotMatch(markup, /Selecciona un inmueble válido|Confirma el inmueble propuesto/);
  assert.match(markup, /Productos combinados\/ofrecidos en la propuesta \(7\)/);
});
