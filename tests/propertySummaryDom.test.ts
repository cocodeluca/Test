import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import type { Mortgage, Property } from '../src/common/types';
import { calculateMortgageSnapshot } from '../src/common/utils/calculations';
import { AppSafetyProvider } from '../src/platforms/web/context/AppSafetyContext';
import { SettingsProvider } from '../src/platforms/web/context/SettingsContext';
import {
  getAfterTaxCashflowBridge,
  getConsistentMonthlyMortgageSplit,
  PropertyCard,
  roundAnnualWealthCreationAmounts,
  type PropertyTab,
} from '../src/platforms/web/components/PropertyCardExpanded';

const { renderToStaticMarkup } = require('react-dom/server') as {
  renderToStaticMarkup: (element: React.ReactNode) => string;
};

const property = {
  id: 'property-summary',
  name: 'Málaga Apartment',
  address: 'Paseo Conde de Ferrería, 6',
  city: 'Málaga',
  country: 'Spain',
  currency: 'EUR',
  operatingCurrency: 'EUR',
  propertyValueCurrency: 'EUR',
  purchasePriceCurrency: 'EUR',
  currentEstimatedValueCurrency: 'EUR',
  monthlyRentCurrency: 'EUR',
  occupancyStatus: 'occupied',
  propertyType: 'apartment',
  purchasePrice: 221000,
  currentEstimatedValue: 280000,
  totalInitialInvestment: 236500,
  totalPurchaseCost: 236500,
  monthlyRent: 1200,
  hasMortgage: true,
  currentMortgageBalance: 189000,
  monthlyMortgagePayment: 690,
  originalLoanAmount: 200000,
  recurringExpenses: [],
  imageUrls: ['https://example.test/property.jpg'],
  primaryImageIndex: 0,
  builtAreaSqm: 72,
  bedrooms: 2,
  bathrooms: 1,
  floor: 7,
  hasElevator: true,
  renovatedYear: 2024,
  yearBuilt: 2004,
  annualIBI: 0,
  annualCommunityFees: 0,
  annualHomeInsurance: 0,
  annualLifeInsurance: 0,
  annualRentDefaultInsurance: 0,
  annualNonPaymentInsurance: 0,
  annualManagementFees: 0,
  annualMaintenance: 0,
  annualUtilitiesPaidByOwner: 0,
  annualOtherExpenses: 0,
} as unknown as Property;

const mortgage = {
  id: 'mortgage-summary',
  propertyId: property.id,
  currency: 'EUR',
  lenderName: 'CaixaBank',
  originalLoanAmount: 200000,
  currentBalance: 189000,
  interestRate: 2,
  mortgageTermYears: 30,
  mortgageTermMonths: 360,
  monthlyMortgagePayment: 690,
  mortgageStartDate: '2024-09-15',
  fixedOrVariable: 'fixed',
  mortgageType: 'Fixed',
  initialInterestRate: null,
  baseInterestRate: null,
  currentInterestRate: 2,
  maxBonifiedRate: null,
  maxTotalBonificationPoints: null,
  rateNotes: '',
  availableBonifications: [],
  activeBonifications: [],
  notes: '',
} as Mortgage;

const renderSummary = (
  summaryProperty: Property = property,
  activeTabOverride: PropertyTab = 'overview',
  summaryMortgage: Mortgage | undefined = mortgage
) =>
  renderToStaticMarkup(
    React.createElement(
      AppSafetyProvider,
      null,
      React.createElement(SettingsProvider, {
        storageKey: 'property-summary-dom-test',
        enableFxRefresh: false,
        children: React.createElement(PropertyCard, {
          property: summaryProperty,
          mortgage: summaryMortgage,
          onDelete: () => undefined,
          onEdit: () => undefined,
          activeTabOverride,
        }),
      })
    )
  );

test('renders the compact Summary hero, KPI strip, valuation and mortgage sections', () => {
  const asOf = new Date();
  const expectedLtv =
    (calculateMortgageSnapshot(mortgage, asOf).displayedBalance / property.currentEstimatedValue) * 100;
  const markup = renderSummary();
  const renderedLtv = markup.match(/(\d+(?:[.,]\d+)?)% LTV/);

  assert.match(markup, /property-summary-overview/);
  assert.match(markup, /Málaga Apartment/);
  assert.match(markup, /Compra y valoracion/);
  assert.match(markup, /Rental Performance|Rendimiento del alquiler/);
  assert.match(markup, /Investment Overview|Resumen de inversion/);
  assert.match(markup, /Expense History|Gastos/);
  assert.match(markup, /Property equity|Capital propio|Patrimonio neto/);
  assert.match(markup, /text-\[1\.7rem\]/);
  assert.match(markup, /CaixaBank/);
  assert.ok(renderedLtv, 'expected the rendered summary to include an LTV percentage');
  assert.equal(Number(renderedLtv[1].replace(',', '.')), Number(expectedLtv.toFixed(1)));
});

test('uses the compact photo empty state when no gallery image exists', () => {
  const markup = renderSummary({ ...property, imageUrls: [], imageUrl: '' });

  assert.match(markup, /Todavia no hay imágenes cargadas|Todavía no hay imágenes cargadas/);
});

test('keeps the monthly mortgage components consistent with the displayed installment', () => {
  const split = getConsistentMonthlyMortgageSplit(350, 151.27, 198.11);

  assert.equal(split.interest, 151.27);
  assert.equal(split.principal, 198.73);
  assert.equal((split.interest ?? 0) + (split.principal ?? 0), 350);
});

test('rounds each annual wealth component before summing the visible total', () => {
  const amounts = roundAnnualWealthCreationAmounts({
    cashflow: 4594.236,
    principal: 2384.431,
    appreciation: 2096.337,
  });

  assert.deepEqual(amounts, {
    cashflow: 4594.24,
    principal: 2384.43,
    appreciation: 2096.34,
  });
  assert.equal(Object.values(amounts).reduce((sum, amount) => sum + amount, 0), 9075.01);
});

test('keeps taxable-income calculation separate from the after-tax cashflow bridge', () => {
  const bridge = getAfterTaxCashflowBridge(4594, 838, 3756);
  const markup = renderSummary(
    { ...property, country: 'Spain', monthlyRent: 830, annualRent: 9960 },
    'taxes'
  );

  assert.deepEqual(bridge, {
    annualCashflowBeforeTax: 4594,
    estimatedTax: 838,
    annualAfterTaxCashflow: 3756,
    monthlyAfterTaxCashflow: 313,
  });
  assert.match(markup, /Base imponible estimada/);
  assert.match(markup, /Puente de cashflow/);
  assert.match(markup, /Cashflow anual antes de impuestos/);
  assert.match(markup, /Flujo anual después de impuestos/);
  assert.match(markup, /Módulo fiscal de España/);
  assert.doesNotMatch(markup, /Spain Tax Module|\/ month/);
});

test('uses a wider uncropped summary image and keeps a single thumbnail strip', () => {
  const markup = renderSummary(
    { ...property, imageUrls: ['https://example.test/1.jpg', 'https://example.test/2.jpg', 'https://example.test/3.jpg'] },
    'overview'
  );

  assert.match(markup, /object-contain object-center/);
  assert.equal((markup.match(/thumbnail [123]/g) ?? []).length, 3);
});
