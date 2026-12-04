import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  CashAccount,
  Property,
  PropertyMetrics,
} from '../src/common/types';
import type { MortgageDebtPaydownSummary } from '../src/common/utils/calculations';
import { buildPropertiesOnlyDashboardViewModel } from '../src/platforms/web/pages/propertiesOnlyDashboardViewModel';

const property = (
  id: string,
  occupancyStatus: Property['occupancyStatus'] | string,
  currentEstimatedValue = 100_000
): Property => ({
  id,
  name: `Property ${id}`,
  city: 'Madrid',
  country: 'Spain',
  currency: 'EUR',
  operatingCurrency: 'EUR',
  propertyValueCurrency: 'EUR',
  currentEstimatedValueCurrency: 'EUR',
  occupancyStatus,
  currentEstimatedValue,
  imageUrl: '',
} as Property);

const propertyMetric = (
  id: string,
  {
    currency = 'EUR',
    monthlyRent,
    monthlyExpenses,
    totalMonthlyExpenses = monthlyExpenses,
    netMonthlyCashflow = monthlyRent - monthlyExpenses,
  actualTrailing12MonthsExpenses = monthlyExpenses * 12,
    currentEstimatedValue = 100_000,
    investedCapital = currentEstimatedValue,
    ownCapitalInvestedStatus,
    grossYield = 12,
  }: {
    currency?: PropertyMetrics['operatingDisplayCurrency'];
    monthlyRent: number;
    monthlyExpenses: number;
    totalMonthlyExpenses?: number;
    netMonthlyCashflow?: number;
    actualTrailing12MonthsExpenses?: number;
    currentEstimatedValue?: number;
    investedCapital?: number;
    ownCapitalInvestedStatus?: PropertyMetrics['ownCapitalInvestedStatus'];
    grossYield?: number;
  }
): PropertyMetrics => ({
  id,
  name: `Property ${id}`,
  city: 'Madrid',
  country: 'Spain',
  valuationDisplayCurrency: currency,
  operatingDisplayCurrency: currency,
  currentEstimatedValue,
  mortgageBalance: 0,
  equity: currentEstimatedValue,
  investedCapital,
  ownCapitalInvestedStatus,
  equityPercentage: 100,
  annualRentalIncome: monthlyRent * 12,
  totalAnnualExpenses: monthlyExpenses * 12,
  actualTrailing12MonthsExpenses,
  projectedNext12MonthsExpenses: monthlyExpenses * 12,
  monthlyExpensesEquivalent: monthlyExpenses,
  totalMonthlyExpenses,
  netMonthlyCashflow,
  grossYield,
  netYield: grossYield,
  roce: grossYield,
});

const debtPaydown: MortgageDebtPaydownSummary = {
  currentMonthPrincipal: 0,
  next12MonthsPrincipal: 0,
  next12MonthsInterest: 0,
  currentDebt: 0,
  projectedDebtAfter12Months: 0,
  reportingCurrency: 'EUR',
  status: 'no-active-mortgages',
  debtCoverageStatus: 'available',
  candidateMortgageCount: 0,
  eligibleMortgageCount: 0,
  debtCoveredMortgageCount: 0,
  mortgages: [],
};

const cashAccount = (overrides: Partial<CashAccount>): CashAccount => ({
  id: 'cash-1',
  nickname: 'Cash',
  institutionName: 'Bank',
  accountType: 'checking',
  currency: 'EUR',
  currentBalance: 0,
  availableBalance: null,
  sourceType: 'manual',
  status: 'active',
  syncStatus: 'idle',
  notes: '',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

test('only a confirmed one-off payment changes its property and month once, without changing mortgage cost', () => {
  const base = {
    properties: [property('one', 'occupied'), property('two', 'occupied')],
    propertyMetrics: [propertyMetric('one', { monthlyRent: 1000, monthlyExpenses: 100,
      totalMonthlyExpenses: 400, netMonthlyCashflow: 600 }),
    propertyMetric('two', { monthlyRent: 1000, monthlyExpenses: 100 })],
    cashAccounts: [], alerts: [], debtPaydown,
    valuationDisplayCurrency: 'EUR' as const, operatingDisplayCurrency: 'EUR' as const,
    fxRates: Object.freeze({ EUR: 1, USD: 0.9, ARS: 0.001, GBP: 1.2 }),
    asOfMonth: '2026-09',
  };
  const obligation = { id: 'bank-expense:synthetic-1', propertyId: 'one', category: 'WATER' as const,
    label: 'WATER', dueDate: '2026-09-03', expectedAmount: 75, currency: 'EUR' as const };
  const payment = { id: 'bank-payment:synthetic-1', propertyId: 'one', paidDate: '2026-09-03',
    amount: 75, currency: 'EUR' as const, source: 'bank_sync' as const,
    allocations: [{ obligationId: obligation.id, amount: 75 }] };
  const before = buildPropertiesOnlyDashboardViewModel(base);
  const after = buildPropertiesOnlyDashboardViewModel({ ...base,
    expenseObligations: [obligation], expensePayments: [payment] });
  assert.equal(after.properties[0].monthlyOperatingExpenses, before.properties[0].monthlyOperatingExpenses! + 75);
  assert.equal(after.properties[0].monthlyOperatingResult, before.properties[0].monthlyOperatingResult! - 75);
  assert.equal(after.properties[0].monthlyNetCashflow, before.properties[0].monthlyNetCashflow! - 75);
  assert.equal(after.properties[1].monthlyNetCashflow, before.properties[1].monthlyNetCashflow);
  assert.equal(buildPropertiesOnlyDashboardViewModel({ ...base, asOfMonth: '2026-10',
    expenseObligations: [obligation], expensePayments: [payment] }).operating.noi.value,
    before.operating.noi.value);
  assert.equal(buildPropertiesOnlyDashboardViewModel({ ...base, expenseObligations: [obligation],
    expensePayments: [] }).operating.noi.value, before.operating.noi.value);
});

test('unknown one-off treatment changes after-tax cashflow but provides no automatic deduction', () => {
  const base = {
    properties: [property('one', 'occupied')],
    propertyMetrics: [propertyMetric('one', { monthlyRent: 1000, monthlyExpenses: 100 })],
    cashAccounts: [], alerts: [], debtPaydown,
    valuationDisplayCurrency: 'EUR' as const, operatingDisplayCurrency: 'EUR' as const,
    fxRates: { EUR: 1 }, asOfMonth: '2026-09', monthlyAfterTaxCashflow: 425,
  };
  const obligation = { id: 'one-off', propertyId: 'one', expenseRuleId: 'one-time-rule', category: 'MAINTENANCE' as const,
    label: 'Repair', dueDate: '2026-09-03', expectedAmount: 75, currency: 'EUR' as const };
  const payment = { id: 'one-off-payment', propertyId: 'one', paidDate: '2026-09-03', amount: 100,
    currency: 'EUR' as const, source: 'manual' as const, allocations: [{ obligationId: obligation.id, amount: 75 }] };
  const oneTimeRule = { id: 'one-time-rule', propertyId: 'one', category: 'MAINTENANCE' as const, label: 'Repair',
    amount: 75, currency: 'EUR' as const, frequency: 'ONE_TIME' as const, startDate: '2026-09-03',
    trackingStartDate: '2026-09-03', dueDay: 3, isActive: true };
  const result = buildPropertiesOnlyDashboardViewModel({ ...base, expenseRules: [oneTimeRule], expenseObligations: [obligation], expensePayments: [payment] });
  assert.equal(result.properties[0].monthlyNetCashflow, 825);
  assert.equal(result.operating.afterTaxMonthlyCashflow.value, 350);
  assert.equal(result.operating.afterTaxMonthlyCashflow.coverage.status, 'incomplete');
  assert.equal(buildPropertiesOnlyDashboardViewModel({ ...base, monthlyAfterTaxCashflow: null,
    expenseRules: [oneTimeRule], expenseObligations: [obligation], expensePayments: [payment] })
    .operating.afterTaxMonthlyCashflow.coverage.status, 'incomplete');
  const nonDeductible = buildPropertiesOnlyDashboardViewModel({ ...base, expenseRules: [oneTimeRule],
    expenseObligations: [{ ...obligation, taxTreatment: 'non-deductible' }], expensePayments: [payment] });
  assert.equal(nonDeductible.operating.afterTaxMonthlyCashflow.value, 350);
  assert.equal(nonDeductible.operating.afterTaxMonthlyCashflow.coverage.status, 'available');
});

test('deductible one-off treatment adds only the existing jurisdiction tax benefit to after-tax cashflow', () => {
  const rentalProperty = { ...property('one', 'occupied'), monthlyRent: 1000, annualRent: 12_000,
    leases: [{ id: 'lease', name: 'Lease', startDate: '2020-01-01', monthlyRent: 1000, monthlyRentCurrency: 'EUR',
      rentUpdateRule: { type: 'no-automatic-update', frequency: 'yearly', baseRent: 1000 }, adjustmentHistory: [], active: true }],
    spainRentalType: 'long-term', spainEstimatedMarginalTaxRate: 20 } as Property;
  const base = {
    properties: [rentalProperty],
    propertyMetrics: [propertyMetric('one', { monthlyRent: 1000, monthlyExpenses: 100 })],
    cashAccounts: [], alerts: [], debtPaydown, valuationDisplayCurrency: 'EUR' as const,
    operatingDisplayCurrency: 'EUR' as const, fxRates: { EUR: 1 }, asOfMonth: '2026-09',
    monthlyAfterTaxCashflow: 425,
    expenseObligations: [{ id: 'one-off', propertyId: 'one', isOneTime: true, category: 'MAINTENANCE' as const,
      label: 'Repair', dueDate: '2026-09-03', expectedAmount: 75, currency: 'EUR' as const, taxTreatment: 'deductible' as const }],
    expensePayments: [{ id: 'one-off-payment', propertyId: 'one', paidDate: '2026-09-03', amount: 75,
      currency: 'EUR' as const, source: 'manual' as const, allocations: [{ obligationId: 'one-off', amount: 75 }] }],
  };
  const result = buildPropertiesOnlyDashboardViewModel(base);
  assert.ok(result.operating.afterTaxMonthlyCashflow.value! > 350);
  assert.ok(result.operating.afterTaxMonthlyCashflow.value! < 425);
  assert.equal(result.operating.afterTaxMonthlyCashflow.coverage.status, 'available');
});

test('actual trailing expenses merge canonical allocations and deduplicate only explicit legacy links', () => {
  const paymentDate = '2026-09-03';
  const legacyExpense = {
    id: 'legacy-maintenance', expenseType: 'maintenance' as const, label: 'Repairs', country: 'Spain',
    billingFrequency: 'monthly' as const, lastKnownAmount: 100, lastPaymentDate: paymentDate,
    projectionMode: 'fixed-amount' as const, paymentHistory: [{ id: 'legacy-payment', paymentDate, coveredPeriod: '', amount: 100 }],
  };
  const base = {
    properties: [{ ...property('one', 'occupied'), recurringExpenses: [legacyExpense] }],
    propertyMetrics: [propertyMetric('one', { monthlyRent: 1000, monthlyExpenses: 100, actualTrailing12MonthsExpenses: 100 })],
    cashAccounts: [], alerts: [], debtPaydown, valuationDisplayCurrency: 'EUR' as const,
    operatingDisplayCurrency: 'EUR' as const, fxRates: { EUR: 1 }, asOfMonth: '2026-09',
    asOfDate: new Date('2026-09-10T12:00:00'),
    expenseObligations: [{ id: 'rule-period', propertyId: 'one', expenseRuleId: 'rule', category: 'MAINTENANCE' as const,
      label: 'Maintenance', dueDate: paymentDate, expectedAmount: 100, currency: 'EUR' as const }],
  };
  const payment = { id: 'canonical', propertyId: 'one', paidDate: paymentDate, amount: 120, currency: 'EUR' as const,
    source: 'manual' as const, allocations: [{ obligationId: 'rule-period', amount: 120, legacyPaymentHistoryId: 'legacy-payment' }] };
  const linked = buildPropertiesOnlyDashboardViewModel({ ...base, expensePayments: [payment] });
  assert.equal(linked.properties[0].actualTrailing12MonthsExpenses, 120);
  assert.equal(linked.properties[0].ambiguousExpensePaymentOverlap, false);
  const noRecordedPayments = buildPropertiesOnlyDashboardViewModel({
    ...base,
    properties: [property('one', 'occupied')],
    propertyMetrics: [propertyMetric('one', { monthlyRent: 1000, monthlyExpenses: 100, actualTrailing12MonthsExpenses: 999 })],
    expenseObligations: [],
    expensePayments: [],
  });
  assert.equal(noRecordedPayments.properties[0].actualTrailing12MonthsExpenses, 0);
  assert.equal(noRecordedPayments.operating.actualExpenseHistoryCoverage, 'incomplete');
  const ambiguous = buildPropertiesOnlyDashboardViewModel({ ...base, expensePayments: [{
    ...payment, allocations: [{ obligationId: 'rule-period', amount: 100 }], amount: 100,
  }] });
  assert.equal(ambiguous.properties[0].actualTrailing12MonthsExpenses, 200);
  assert.equal(ambiguous.properties[0].ambiguousExpensePaymentOverlap, true);
  assert.equal(ambiguous.operating.actualExpenseHistoryCoverage, 'incomplete');
});

test('derives operating KPIs and table totals from the exact same converted rows', () => {
  const properties = [property('one', 'occupied'), property('two', 'vacant')];
  const metrics = [
    propertyMetric('one', { monthlyRent: 1_000.123456, monthlyExpenses: 123.456789 }),
    propertyMetric('two', { monthlyRent: 0, monthlyExpenses: 45.678912 }),
  ];
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties,
    propertyMetrics: metrics,
    cashAccounts: [],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: Object.freeze({ EUR: 1, USD: 0.9, ARS: 0.001, GBP: 1.2 }),
  });

  const rowRent = viewModel.properties.reduce((sum, row) => sum + (row.monthlyRent ?? 0), 0);
  const rowExpenses = viewModel.properties.reduce(
    (sum, row) => sum + (row.monthlyOperatingExpenses ?? 0),
    0
  );
  const rowResult = viewModel.properties.reduce(
    (sum, row) => sum + (row.monthlyOperatingResult ?? 0),
    0
  );

  assert.equal(viewModel.operating.grossRent.value, rowRent);
  assert.equal(viewModel.operating.expenses.value, rowExpenses);
  assert.equal(viewModel.operating.noi.value, rowResult);
  assert.ok(Math.abs(rowResult - (rowRent - rowExpenses)) < 1e-9);
  assert.equal(viewModel.operating.margin, (rowResult / rowRent) * 100);
  assert.ok(Math.abs((viewModel.operating.grossRent.value ?? 0) - 1_000.123456) < 1e-9);
  assert.notEqual(viewModel.operating.grossRent.value, 1_000.12);
});

test('derives table cash flow from canonical totals, including mortgage payments and recurring expenses', () => {
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties: [property('leveraged', 'occupied')],
    propertyMetrics: [
      propertyMetric('leveraged', {
        monthlyRent: 1_000,
        monthlyExpenses: 175,
        totalMonthlyExpenses: 475,
        netMonthlyCashflow: 525,
      }),
    ],
    cashAccounts: [],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1 },
    monthlyAfterTaxCashflow: 425,
  });

  assert.equal(viewModel.valuation.value, 100_000);
  assert.equal(viewModel.operating.grossRent.value, 1_000);
  assert.equal(viewModel.operating.expenses.value, 175);
  assert.equal(viewModel.operating.totalMonthlyExpenses.value, 475);
  assert.equal(viewModel.properties[0].monthlyTotalExpenses, 475);
  assert.equal(viewModel.operating.netMonthlyCashflow.value, 525);
  assert.equal(
    viewModel.operating.netMonthlyCashflow.value,
    (viewModel.operating.grossRent.value ?? 0) - (viewModel.operating.totalMonthlyExpenses.value ?? 0)
  );
  assert.equal(viewModel.operating.afterTaxMonthlyCashflow.value, 425);
});

test('reconciles table totals with cash-flow KPIs and makes vacant rent zero', () => {
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties: [property('occupied', 'occupied'), property('vacant', 'vacant')],
    propertyMetrics: [
      propertyMetric('occupied', { monthlyRent: 4_905, monthlyExpenses: 836, totalMonthlyExpenses: 3_313, netMonthlyCashflow: 1_592 }),
      propertyMetric('vacant', { monthlyRent: 0, monthlyExpenses: 0, totalMonthlyExpenses: 0, netMonthlyCashflow: 0 }),
    ],
    cashAccounts: [],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1 },
  });

  const rows = viewModel.properties;
  assert.equal(rows[1].monthlyRent, 0);
  assert.equal(rows.reduce((sum, row) => sum + (row.monthlyRent ?? 0), 0), viewModel.operating.grossRent.value);
  assert.equal(rows.reduce((sum, row) => sum + (row.monthlyTotalExpenses ?? 0), 0), viewModel.operating.totalMonthlyExpenses.value);
  assert.equal(rows.reduce((sum, row) => sum + (row.monthlyNetCashflow ?? 0), 0), viewModel.operating.netMonthlyCashflow.value);
  assert.equal(viewModel.operating.netMonthlyCashflow.value, (viewModel.operating.grossRent.value ?? 0) - (viewModel.operating.totalMonthlyExpenses.value ?? 0));
});

test('leaves after-tax cash flow as a placeholder when tax assumptions are unavailable', () => {
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties: [property('no-tax', 'occupied')],
    propertyMetrics: [propertyMetric('no-tax', { monthlyRent: 1_000, monthlyExpenses: 100 })],
    cashAccounts: [],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1 },
    monthlyAfterTaxCashflow: null,
  });

  assert.equal(viewModel.operating.afterTaxMonthlyCashflow.value, null);
  assert.equal(viewModel.operating.afterTaxMonthlyCashflow.coverage.status, 'available');
});

test('leaves operating margin unavailable when gross rent is zero', () => {
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties: [property('vacant', 'vacant')],
    propertyMetrics: [
      propertyMetric('vacant', { monthlyRent: 0, monthlyExpenses: 125.25 }),
    ],
    cashAccounts: [],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9, ARS: 0.001, GBP: 1.2 },
  });

  assert.equal(viewModel.operating.grossRent.value, 0);
  assert.equal(viewModel.operating.noi.value, -125.25);
  assert.equal(viewModel.operating.margin, null);
});

test('derives equity and LTV from the same covered valuation and debt', () => {
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties: [property('leveraged', 'occupied', 200_000)],
    propertyMetrics: [
      propertyMetric('leveraged', {
        monthlyRent: 1_000,
        monthlyExpenses: 100,
        currentEstimatedValue: 200_000,
      }),
    ],
    cashAccounts: [],
    alerts: [],
    debtPaydown: {
      ...debtPaydown,
      currentDebt: 50_000,
      projectedDebtAfter12Months: 45_000,
      currentMonthPrincipal: 400,
      next12MonthsPrincipal: 5_000,
      next12MonthsInterest: 2_000,
      status: 'available',
      candidateMortgageCount: 1,
      eligibleMortgageCount: 1,
      debtCoveredMortgageCount: 1,
    },
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9, ARS: 0.001, GBP: 1.2 },
  });

  assert.equal(viewModel.valuation.value, 200_000);
  assert.equal(viewModel.debt.current.value, 50_000);
  assert.equal(viewModel.equity.value, 150_000);
  assert.equal(viewModel.equity.ltv, 25);
  assert.equal(viewModel.equity.equityShare, 75);
  assert.equal(viewModel.equity.coverage.status, 'available');
});

test('keeps equity mathematics correct at and above the property valuation boundary', () => {
  const buildAtDebt = (currentDebt: number) => buildPropertiesOnlyDashboardViewModel({
    properties: [property('boundary', 'occupied', 200_000)],
    propertyMetrics: [
      propertyMetric('boundary', {
        monthlyRent: 1_000,
        monthlyExpenses: 100,
        currentEstimatedValue: 200_000,
      }),
    ],
    cashAccounts: [],
    alerts: [],
    debtPaydown: {
      ...debtPaydown,
      currentDebt,
      projectedDebtAfter12Months: currentDebt,
      status: 'available',
      candidateMortgageCount: 1,
      eligibleMortgageCount: 1,
      debtCoveredMortgageCount: 1,
    },
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9, ARS: 0.001, GBP: 1.2 },
  });

  const fullyLeveraged = buildAtDebt(200_000);
  assert.equal(fullyLeveraged.equity.value, 0);
  assert.equal(fullyLeveraged.equity.ltv, 100);
  assert.equal(fullyLeveraged.equity.equityShare, 0);

  const underwater = buildAtDebt(240_000);
  assert.equal(underwater.equity.value, -40_000);
  assert.equal(underwater.equity.ltv, 120);
  assert.equal(underwater.equity.equityShare, -20);
});

test('sums canonical per-property invested capital instead of substituting equity', () => {
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties: [property('one', 'occupied', 200_000), property('two', 'occupied', 300_000)],
    propertyMetrics: [
      propertyMetric('one', {
        monthlyRent: 1_000,
        monthlyExpenses: 100,
        currentEstimatedValue: 200_000,
        investedCapital: 35_000,
      }),
      propertyMetric('two', {
        monthlyRent: 1_200,
        monthlyExpenses: 120,
        currentEstimatedValue: 300_000,
        investedCapital: 55_000,
      }),
    ],
    cashAccounts: [],
    alerts: [],
    debtPaydown: {
      ...debtPaydown,
      currentDebt: 125_000,
      status: 'available',
      candidateMortgageCount: 2,
      eligibleMortgageCount: 2,
      debtCoveredMortgageCount: 2,
    },
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1 },
  });

  assert.equal(viewModel.ownCapitalInvested.value, 90_000);
  assert.equal(viewModel.ownCapitalInvested.coverage.status, 'available');
  assert.equal(viewModel.equity.value, 375_000);
  assert.notEqual(viewModel.ownCapitalInvested.value, viewModel.equity.value);
});

test('keeps gross yield based on current value and excludes unavailable yields from ranking', () => {
  const properties = [
    property('ranked', 'occupied', 200_000),
    property('missing-value', 'occupied', 0),
  ];
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties,
    propertyMetrics: [
      propertyMetric('ranked', {
        monthlyRent: 1_000,
        monthlyExpenses: 100,
        currentEstimatedValue: 200_000,
        grossYield: 6,
      }),
      propertyMetric('missing-value', {
        monthlyRent: 1_000,
        monthlyExpenses: 100,
        currentEstimatedValue: 0,
        grossYield: Number.NaN,
      }),
    ],
    cashAccounts: [],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9, ARS: 0.001, GBP: 1.2 },
  });

  assert.equal(viewModel.properties[0].grossYield, 6);
  assert.equal(viewModel.properties[1].grossYield, null);
  assert.deepEqual(viewModel.topProperties.map((item) => item.id), ['ranked']);
});

test('uses informed zero available balances, FX-converts before summing, and ignores inactive accounts', () => {
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties: [],
    propertyMetrics: [],
    cashAccounts: [
      cashAccount({ id: 'zero', currency: 'EUR', currentBalance: 900, availableBalance: 0 }),
      cashAccount({ id: 'fallback', currency: 'USD', currentBalance: 200, availableBalance: null }),
      cashAccount({ id: 'undefined-fallback', currency: 'USD', currentBalance: 100, availableBalance: undefined }),
      cashAccount({ id: 'excluded', currency: 'EUR', currentBalance: 4_000, availableBalance: 3_000, sourceType: 'linked', isIncludedInPortfolio: false }),
      cashAccount({ id: 'inactive', currency: 'EUR', currentBalance: 5_000, status: 'inactive' }),
    ],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.5, ARS: 0.001, GBP: 1.2 },
  });

  assert.equal(viewModel.liquidity.value, 150);
  assert.equal(viewModel.liquidity.coverage.status, 'available');
  assert.equal(viewModel.liquidity.coverage.coveredCount, 3);
  assert.equal(viewModel.liquidity.coverage.totalCount, 3);
});

test('keeps uncovered FX rows visible and exposes partial and unavailable coverage', () => {
  const properties = [
    property('eur', 'occupied'),
    {
      ...property('gbp', 'occupied'),
      currency: 'GBP' as const,
      operatingCurrency: 'GBP' as const,
      propertyValueCurrency: 'GBP' as const,
      currentEstimatedValueCurrency: 'GBP' as const,
    },
  ];
  const partial = buildPropertiesOnlyDashboardViewModel({
    properties,
    propertyMetrics: [
      propertyMetric('eur', { monthlyRent: 1_000, monthlyExpenses: 100 }),
      propertyMetric('gbp', { currency: 'GBP', monthlyRent: 800, monthlyExpenses: 80 }),
    ],
    cashAccounts: [cashAccount({ currency: 'GBP', currentBalance: 500 })],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9 },
  });

  assert.equal(partial.properties.length, 2);
  assert.equal(partial.properties[1].monthlyRent, null);
  assert.equal(partial.operating.grossRent.value, 1_000);
  assert.equal(partial.operating.grossRent.coverage.status, 'partial');
  assert.equal(partial.liquidity.value, null);
  assert.equal(partial.liquidity.coverage.status, 'unavailable');

  const unavailable = buildPropertiesOnlyDashboardViewModel({
    properties: [properties[1]],
    propertyMetrics: [
      propertyMetric('gbp', { currency: 'GBP', monthlyRent: 800, monthlyExpenses: 80 }),
    ],
    cashAccounts: [],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9 },
  });

  assert.equal(unavailable.properties.length, 1);
  assert.equal(unavailable.properties[0].monthlyRent, null);
  assert.deepEqual(unavailable.operating.grossRent, {
    value: null,
    coverage: { status: 'unavailable', coveredCount: 0, totalCount: 1 },
  });
  assert.equal(unavailable.operating.expenses.coverage.status, 'unavailable');
  assert.equal(unavailable.operating.noi.coverage.status, 'unavailable');
});

test('reconciles occupied, vacant, pending, and unknown states with total properties', () => {
  const properties = [
    property('occupied', 'occupied'),
    property('vacant', 'vacant'),
    property('pending', 'tenant-to-be-confirmed'),
    property('unknown', 'legacy-unknown'),
  ];
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties,
    propertyMetrics: properties.map((item) =>
      propertyMetric(item.id, { monthlyRent: 100, monthlyExpenses: 10 })
    ),
    cashAccounts: [],
    alerts: [],
    debtPaydown,
    valuationDisplayCurrency: 'EUR',
    operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9, ARS: 0.001, GBP: 1.2 },
  });

  assert.deepEqual(viewModel.occupancy, {
    totalCount: 4,
    occupiedCount: 1,
    vacantCount: 1,
    pendingCount: 1,
    unknownCount: 1,
    rate: 25,
  });
  assert.equal(
    viewModel.occupancy.occupiedCount +
      viewModel.occupancy.vacantCount +
      viewModel.occupancy.pendingCount +
      viewModel.occupancy.unknownCount,
    viewModel.occupancy.totalCount
  );
});

test('dashboard own capital exactly sums visible property contributions after canonical FX conversion', () => {
  const properties: Property[] = [property('eur', 'occupied'), { ...property('usd', 'occupied'), currency: 'USD', operatingCurrency: 'USD', propertyValueCurrency: 'USD' }];
  const viewModel = buildPropertiesOnlyDashboardViewModel({
    properties,
    propertyMetrics: [
      propertyMetric('eur', { monthlyRent: 0, monthlyExpenses: 0, investedCapital: 30_000, ownCapitalInvestedStatus: 'exact' }),
      propertyMetric('usd', { currency: 'USD', monthlyRent: 0, monthlyExpenses: 0, investedCapital: 20_000, ownCapitalInvestedStatus: 'legacy-total' }),
    ],
    cashAccounts: [], alerts: [], debtPaydown,
    valuationDisplayCurrency: 'EUR', operatingDisplayCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9 },
  });
  const visibleTotal = viewModel.properties.reduce((sum, row) => sum + (row.investedCapital ?? 0), 0);
  assert.equal(visibleTotal, 48_000);
  assert.equal(viewModel.ownCapitalInvested.value, visibleTotal);
});
