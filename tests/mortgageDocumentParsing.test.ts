import assert from 'node:assert/strict';
import test from 'node:test';
import type { OpportunityAttachment, Property } from '../src/common/types';
import {
  analyzeMortgageDocument,
  applyMortgageDocumentAnalysis,
  createEmptyMortgage,
  getConfirmedMortgageImportFields,
  getMortgageImportConfirmationFields,
  getMortgageImportRequiredChecks,
  initializeMortgageReviewFields,
} from '../src/common/utils/mortgageDocuments';
import { updateOpenMortgageReviewGroups } from '../src/common/utils/mortgageReviewState';

test('updates FEIN review group state from the open state captured by its toggle event', () => {
  const opened = updateOpenMortgageReviewGroups([], 'economics', true);
  assert.deepEqual(opened, ['economics']);
  assert.equal(updateOpenMortgageReviewGroups(opened, 'economics', true), opened);
  assert.deepEqual(updateOpenMortgageReviewGroups(opened, 'economics', false), []);
});

test('parses Sabadell FEIN values with provenance and keeps initial and later conditions separate', async () => {
  const sourceText = [
    'Importe del préstamo: 180.000,00 EUR',
    'Plazo en meses: 300',
    'Frecuencia de pago: mensual',
    'Tipo de interés nominal anual durante el período inicial: 2,25%',
    'Duración del período inicial: 12 meses',
    'Tipo de interés nominal anual a partir del segundo año: 3,50%',
    'Cuota mensual durante el período inicial: 650,00 EUR',
    'Cuota mensual a partir del segundo año: 800,00 EUR',
  ].join('\n');
  const file = new File([], 'FEIN Sabadell.pdf', { type: 'application/pdf' });
  const attachment: OpportunityAttachment = {
    id: 'attachment-test',
    name: file.name,
    type: 'pdf',
    mimeType: 'application/pdf',
    url: '',
    uploadedAt: new Date(0).toISOString(),
  };

  const analysis = await analyzeMortgageDocument(file, attachment, sourceText, []);
  const byKey = (key: string) => analysis.extractedFields.find((field) => field.field === key);

  assert.equal(byKey('principalAmount')?.normalizedValue, 180000);
  assert.equal(byKey('termMonths')?.normalizedValue, 300);
  assert.equal(byKey('repaymentFrequency')?.normalizedValue, 'monthly');
  assert.equal(byKey('initialRate')?.normalizedValue, 2.25);
  assert.equal(byKey('initialRateMonths')?.normalizedValue, 12);
  assert.equal(byKey('baseRate')?.normalizedValue, 3.5);
  assert.equal(byKey('initialMonthlyPayment')?.normalizedValue, 650);
  assert.equal(byKey('regularMonthlyPayment')?.normalizedValue, 800);

  for (const key of [
    'principalAmount', 'termMonths', 'repaymentFrequency', 'initialRate',
    'initialRateMonths', 'baseRate', 'initialMonthlyPayment', 'regularMonthlyPayment',
  ]) {
    const field = byKey(key);
    assert.ok(field, `${key} should be extracted`);
    assert.ok(field.sourceLabel, `${key} should identify a source section`);
    assert.ok(field.sourceSnippet, `${key} should include a source excerpt`);
    assert.equal(field.confidence, 'high', `${key} should have confidence based on explicit text`);
    assert.equal(field.inferred, false, `${key} should not be marked inferred`);
  }

  assert.match(byKey('initialRate')?.sourceSnippet ?? '', /periodo inicial/i);
  assert.match(byKey('baseRate')?.sourceSnippet ?? '', /segundo ano/i);
  assert.match(byKey('initialMonthlyPayment')?.sourceSnippet ?? '', /periodo inicial/i);
  assert.match(byKey('regularMonthlyPayment')?.sourceSnippet ?? '', /segundo ano/i);
  assert.match(analysis.extractedText, /\n/);
});

test('maps the Oviedo Banco Sabadell FEIN terms without filling unsigned dates or appraisal values', async () => {
  const sourceText = [
    'Banco de Sabadell, S.A.',
    'Importe y moneda del préstamo por conceder: 207.000,00 EUR',
    'Duración del préstamo: 360 meses de cuotas del préstamo + días transcurridos entre la fecha de firma y la primera liquidación de intereses.',
    'Clase de tipo de interés aplicable: Fijo bonificable',
    'El importe total a reembolsar se calcula al tipo de interés fijo inicial del 2,3500 %, así como el tipo de interés fijo sin bonificación del 3,2500 % para el resto de periodos.',
    'Periodicidad de reembolso: mensual Número de pagos: 360 Meses',
    'Importe de la cuota inicial hasta el día 29 de noviembre de 2027 : 801,85 EUR. Importe de la cuota con amortización de capital calculada con el tipo fijo máximo del 3,2500 %: 897,93 EUR.',
    'Valor del inmueble que se ha tomado como hipótesis para preparar esta ficha de información: 269.627,80 EUR.',
    'Hipoteca sobre la finca situada en Calle Sacramento, número 24, piso BAJA, pta. 30, 33008 OVIEDO/UVIEU por un importe de 10.548,00 EUR de principal.',
    'Hipoteca sobre la finca situada en Calle Sacramento, número 24, piso 5, pta. B, 33008 OVIEDO/UVIEU por un importe de 196.452,00 EUR de principal.',
    'Bonificaciones acumulativas, revisables semestralmente sobre el tipo fijo sin bonificación hasta un máximo de +1,0000 puntos.',
    'Domiciliación del cobro de la nómina/pensión: obtendrá una bonificación de +0,4000 puntos en el tipo de interés.',
    'Seguro del hogar: obtendrá una bonificación de +0,1000 puntos en el tipo de interés.',
    'Seguro de vida: obtendrá una bonificación de +0,4000 puntos en el tipo de interés.',
    'Seguro de protección de pagos anual: obtendrá una bonificación de +0,1000 puntos en el tipo de interés.',
    'La información que figura a continuación es válida hasta el 17 de diciembre de 2026.',
  ].join('\n');
  const file = new File([], 'FEIN Oviedo.pdf', { type: 'application/pdf' });
  const attachment: OpportunityAttachment = {
    id: 'attachment-oviedo', name: file.name, type: 'pdf', mimeType: 'application/pdf', url: '', uploadedAt: new Date(0).toISOString(),
  };
  const analysis = await analyzeMortgageDocument(file, attachment, sourceText, []);
  const byKey = (key: string) => analysis.extractedFields.find((field) => field.field === key);

  assert.equal(analysis.parserProfile, 'spanish-fein');
  assert.equal(byKey('lenderName')?.normalizedValue, 'Banco de Sabadell');
  assert.equal(byKey('principalAmount')?.normalizedValue, 207000);
  assert.equal(byKey('currency')?.normalizedValue, 'EUR');
  assert.equal(byKey('currency')?.value, 'EUR');
  assert.equal(byKey('termMonths')?.normalizedValue, 360);
  assert.equal(byKey('totalPayments')?.normalizedValue, 360);
  assert.equal(byKey('repaymentFrequency')?.normalizedValue, 'monthly');
  assert.equal(byKey('interestType')?.normalizedValue, 'Fixed');
  assert.equal(byKey('interestType')?.value, 'Fijo bonificable');
  assert.equal(byKey('initialRate')?.normalizedValue, 2.35);
  assert.equal(byKey('baseRate')?.normalizedValue, 3.25);
  assert.equal(byKey('baseRate')?.status, 'needs_user_confirmation');
  assert.equal(byKey('initialMonthlyPayment')?.normalizedValue, 801.85);
  assert.equal(byKey('regularMonthlyPayment')?.normalizedValue, 897.93);
  assert.equal(byKey('regularMonthlyPayment')?.status, 'needs_user_confirmation');
  assert.equal(byKey('bonificationMax')?.normalizedValue, 1);
  const discounts = byKey('bonificationItems')?.normalizedValue as Array<{ label: string; bonusPoints: number }>;
  assert.deepEqual(discounts.map((item) => item.bonusPoints), [0.4, 0.1, 0.4, 0.1]);
  assert.match(byKey('bonificationMax')?.sourceSnippet ?? '', /1\.00 pp/);
  assert.equal(byKey('mandatoryProducts')?.status, 'needs_user_confirmation');
  assert.equal(byKey('mandatoryProducts')?.normalizedValue, null);
  assert.equal(byKey('optionalProducts')?.status, 'needs_user_confirmation');
  assert.deepEqual(byKey('optionalProducts')?.normalizedValue, null);
  assert.match(byKey('mandatoryProducts')?.reviewMessage ?? '', /does not clearly state which .* are mandatory/i);
  assert.deepEqual(byKey('optionalProducts')?.normalizedValue, null);
  assert.match(String(byKey('collateralAddress')?.normalizedValue), /Calle Sacramento.*piso BAJA.*piso 5/);
  assert.match(byKey('propertyId')?.reviewMessage ?? '', /multiple collateral properties/i);
  assert.equal(byKey('mortgageStartDate')?.status, 'missing');
  assert.equal(byKey('valuationAmount')?.normalizedValue, 269627.8);
  assert.equal(byKey('valuationAmount')?.status, 'needs_user_confirmation');
  assert.equal(byKey('scenarioChangeDate')?.normalizedValue, '29 de noviembre de 2027');
  assert.equal(byKey('initialRateMonths')?.normalizedValue, null);

  const draft = applyMortgageDocumentAnalysis(
    analysis,
    [],
    createEmptyMortgage([], { mortgageStartDate: '' })
  );
  assert.equal(draft.originalLoanAmount, 207000);
  assert.equal(draft.mortgageTermMonths, 360);
  assert.equal(draft.monthlyMortgagePayment, 801.85);
  assert.equal(draft.mortgageStartDate, '');
  assert.equal(draft.valuationAmount, null);
  assert.equal(draft.activeBonifications.length, 0);
  const explicitlyConfirmedAnalysis = {
    ...analysis,
    extractedFields: analysis.extractedFields.map((field) => field.field === 'valuationAmount'
      ? { ...field, status: 'found_low_confidence' as const }
      : field),
  };
  const confirmedDraft = applyMortgageDocumentAnalysis(
    explicitlyConfirmedAnalysis,
    [],
    createEmptyMortgage([], { mortgageStartDate: '' })
  );
  assert.equal(confirmedDraft.valuationAmount, 269627.8);
});

test('does not accept an ordinary document word as a mortgage reference', async () => {
  const file = new File([], 'FEIN ordinary.pdf', { type: 'application/pdf' });
  const attachment: OpportunityAttachment = { id: 'attachment-reference', name: file.name, type: 'pdf', mimeType: 'application/pdf', url: '', uploadedAt: new Date(0).toISOString() };
  const analysis = await analyzeMortgageDocument(file, attachment, 'NÃºmero de referencia: ordinario', []);
  const reference = analysis.extractedFields.find((field) => field.field === 'referenceNumber');
  assert.equal(reference?.status, 'missing');
  assert.equal(reference?.normalizedValue, null);
});

test('a fixed FEIN has no later scenario, while an explicit later scenario shows its duration', async () => {
  const file = new File([], 'fixed.pdf', { type: 'application/pdf' });
  const attachment: OpportunityAttachment = { id: 'attachment-fixed', name: file.name, type: 'pdf', mimeType: 'application/pdf', url: '', uploadedAt: new Date(0).toISOString() };
  const fixed = await analyzeMortgageDocument(file, attachment, 'Tipo de interÃ©s: fijo\nTipo inicial: 2,5 %\nCuota inicial: 700 EUR', []);
  const later = await analyzeMortgageDocument(file, attachment, 'Periodo inicial: 12 meses\nTipo inicial: 2,5 %\nTipo posterior: 3,2 %\nCuota posterior: 800 EUR', []);
  assert.equal(fixed.extractedFields.find((field) => field.field === 'baseRate')?.normalizedValue, null);
  assert.equal(fixed.extractedFields.find((field) => field.field === 'regularMonthlyPayment')?.normalizedValue, null);
  assert.equal(later.extractedFields.find((field) => field.field === 'initialRateMonths')?.normalizedValue, 12);
  assert.equal(fixed.extractedFields.find((field) => field.field === 'initialRateMonths')?.normalizedValue, null);
});

test('keeps unclassified Sabadell FEIN products pending and out of accepted review data', async () => {
  const sourceText = [
    'Ficha Europea de Información Normalizada FEIN',
    'Banco de Sabadell, S.A.',
    'Importe y moneda del préstamo por conceder: 207.000,00 EUR',
    'Duración del préstamo: 360 meses',
    'Clase de tipo de interés aplicable: Fijo bonificable',
    'Periodicidad de reembolso: mensual Número de pagos: 360',
    'Importe de la cuota inicial: 801,85 EUR',
    'Hipoteca sobre la finca situada en Calle Sacramento, número 24, piso BAJA, pta. 30, 33008 Oviedo por un importe de 207.000,00 EUR de principal.',
    'Bonificaciones acumulativas, revisables semestralmente sobre el tipo fijo sin bonificación hasta un máximo de +1,0000 puntos en el caso de contratar los siguientes productos y servicios:',
    'Domiciliación del cobro de la nómina/pensión: Bonificación de +0,4000 puntos.',
    'Seguro del hogar: Bonificación de +0,1000 puntos.',
    'Seguro de Vida: Bonificación de +0,4000 puntos.',
    'Seguro de Protección de Pagos Anual: Bonificación de +0,1000 puntos.',
  ].join('\n');
  const file = new File([], 'FEIN Sabadell.pdf', { type: 'application/pdf' });
  const attachment: OpportunityAttachment = {
    id: 'attachment-sabadell-review', name: file.name, type: 'pdf', mimeType: 'application/pdf', url: '', uploadedAt: new Date(0).toISOString(),
  };
  const property = {
    id: 'property-oviedo', name: 'Oviedo', address: 'Calle Sacramento, número 24', city: 'Oviedo', country: 'Spain',
  } as Property;
  const analysis = await analyzeMortgageDocument(file, attachment, sourceText, [property]);
  const reviewed = initializeMortgageReviewFields(analysis.extractedFields);
  const mandatory = reviewed.find((field) => field.field === 'mandatoryProducts');
  const optional = reviewed.find((field) => field.field === 'optionalProducts');
  const bonusField = reviewed.find((field) => field.field === 'bonificationItems');
  const requirements = getMortgageImportRequiredChecks(reviewed);

  assert.equal(analysis.parserProfile, 'spanish-fein');
  assert.equal(mandatory?.status, 'needs_user_confirmation');
  assert.equal(mandatory?.approved, false);
  assert.equal(mandatory?.value, 'Needs confirmation');
  assert.equal(mandatory?.normalizedValue, null);
  assert.equal(optional?.status, 'needs_user_confirmation');
  assert.equal(optional?.approved, false);
  assert.equal(optional?.normalizedValue, null);
  assert.deepEqual(getMortgageImportConfirmationFields(reviewed), [
    'Duración del tipo inicial', 'Tipo de interés posterior o de referencia', 'Cuota posterior',
    'Descuentos de bonificación', 'Productos obligatorios', 'Productos opcionales',
  ]);
  assert.deepEqual(requirements.map((item) => item.resolved), [true, true, true, false, true, true]);
  assert.equal(requirements.filter((item) => item.resolved).length, requirements.length - 1);
  assert.deepEqual(
    (bonusField?.normalizedValue as Array<{ label: string }>).map((item) => item.label),
    ['Domiciliacion del cobro de la nomina/pension', 'Seguro del hogar', 'Seguro de Vida', 'Seguro de Proteccion de Pagos Anual']
  );
  assert.ok(reviewed.find((field) => field.field === 'optionalProducts')?.normalizedValue === null);
  assert.equal(getConfirmedMortgageImportFields(reviewed).some((field) => field.value === 'Needs confirmation'), false);

  const draft = applyMortgageDocumentAnalysis(
    { ...analysis, extractedFields: getConfirmedMortgageImportFields(reviewed) },
    [property],
    createEmptyMortgage([property], { mortgageStartDate: '' })
  );
  assert.deepEqual(draft.mandatoryProducts, []);
  assert.deepEqual(draft.optionalProducts, []);
  assert.equal(JSON.stringify(draft).includes('Needs confirmation'), false);
});

test('classifies bonification products only when the FEIN labels them explicitly', async () => {
  const file = new File([], 'FEIN Sabadell explicit-products.pdf', { type: 'application/pdf' });
  const attachment: OpportunityAttachment = {
    id: 'attachment-explicit-products', name: file.name, type: 'pdf', mimeType: 'application/pdf', url: '', uploadedAt: new Date(0).toISOString(),
  };
  const analysis = await analyzeMortgageDocument(file, attachment, [
    'Bonificaciones acumulativas hasta un máximo de +0,30 puntos.',
    'Seguro de daños obligatorio: bonificación de +0,20 puntos.',
    'Tarjeta de crédito opcional: bonificación de +0,10 puntos.',
  ].join('\n'), []);
  const byKey = (key: string) => analysis.extractedFields.find((field) => field.field === key);

  assert.deepEqual(byKey('mandatoryProducts')?.normalizedValue, ['Seguro de danos']);
  assert.deepEqual(byKey('optionalProducts')?.normalizedValue, ['Tarjeta de credito']);
  assert.equal(byKey('mandatoryProducts')?.status, 'found_high_confidence');
  assert.equal(byKey('optionalProducts')?.status, 'found_high_confidence');
});

test('keeps the generic mortgage PDF format supported', async () => {
  const file = new File([], 'generic-mortgage.pdf', { type: 'application/pdf' });
  const attachment: OpportunityAttachment = {
    id: 'attachment-generic', name: file.name, type: 'pdf', mimeType: 'application/pdf', url: '', uploadedAt: new Date(0).toISOString(),
  };
  const analysis = await analyzeMortgageDocument(file, attachment, [
    'Principal amount: $250,000.00',
    'Plazo: 25 years',
    'Fixed mortgage with initial rate: 2.75%',
    'Initial monthly payment: $1,500.00',
  ].join('\n'), []);
  const byKey = (key: string) => analysis.extractedFields.find((field) => field.field === key);

  assert.equal(analysis.parserProfile, 'generic-mortgage');
  assert.equal(byKey('principalAmount')?.normalizedValue, 250000);
  assert.equal(byKey('currency')?.normalizedValue, 'USD');
  assert.equal(byKey('termYears')?.normalizedValue, 25);
  assert.equal(byKey('initialRate')?.normalizedValue, 2.75);
  assert.equal(byKey('initialMonthlyPayment')?.normalizedValue, 1500);
});
