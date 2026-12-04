import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getCashflowBreakdownDisplayValue,
  getCashflowBreakdownKind,
  mapAnnualWealthCreationParts,
} from '../src/platforms/web/components/PropertyCardExpanded';
import { translations } from '../src/platforms/web/i18n/translations';

test('annual wealth legend labels, values, and colors stay mapped to the same parts', () => {
  const parts = mapAnnualWealthCreationParts(
    { cashflow: 'Annual cashflow', principal: 'Principal repaid', appreciation: 'Projected appreciation' },
    { cashflow: 4200, principal: 1800, appreciation: 700 }
  );

  assert.deepEqual(parts.map(({ key, label, amount, color }) => ({ key, label, amount, color })), [
    { key: 'cashflow', label: 'Annual cashflow', amount: 4200, color: '#15803D' },
    { key: 'principal', label: 'Principal repaid', amount: 1800, color: '#397bd8' },
    { key: 'appreciation', label: 'Projected appreciation', amount: 700, color: '#aab3c1' },
  ]);

  const negativeParts = mapAnnualWealthCreationParts(
    { cashflow: 'Cashflow', principal: 'Principal', appreciation: 'Appreciation' },
    { cashflow: -200, principal: 100, appreciation: -50 }
  );
  assert.deepEqual(negativeParts.map((part) => part.color), ['#dc2626', '#397bd8', '#dc2626']);
});

test('cashflow breakdown only adds an outflow sign and normalizes a positive net value', () => {
  const netKind = getCashflowBreakdownKind('Net cashflow', 'Monthly rent', 'Net cashflow');
  assert.equal(netKind, 'net');
  assert.equal(getCashflowBreakdownDisplayValue('\u20ac383', netKind, 383), '\u20ac383');
  assert.equal(getCashflowBreakdownDisplayValue('-\u20ac383', netKind, 383), '\u20ac383');
  assert.equal(getCashflowBreakdownDisplayValue('-\u20ac383', netKind, -383), '-\u20ac383');
  assert.equal(getCashflowBreakdownDisplayValue('\u20ac52', 'outflow'), '\u2212\u20ac52');
  assert.equal(getCashflowBreakdownDisplayValue('\u20ac830', 'income'), '\u20ac830');
});

test('monthly and annual expense units are translated for all supported locales', () => {
  for (const language of ['en', 'es', 'pt'] as const) {
    const labels = (translations[language].properties as { labels: Record<string, string> }).labels;
    assert.ok(labels.monthly, `${language} monthly label is present`);
    assert.ok(labels.annualExpenses, `${language} annual expense label is present`);
  }
});
