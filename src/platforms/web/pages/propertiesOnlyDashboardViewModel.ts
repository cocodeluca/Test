import type { CashAccount, ExpenseObligation, ExpensePayment, Mortgage, Property, PropertyExpenseRule, PropertyMetrics } from '../../../common/types';
import type { DisplayCurrency } from '../../../common/types/settings';
import type { PortfolioAlert } from '../../../common/utils/alerts';
import { calculateDeductibleOneOffTaxBenefit, type MortgageDebtPaydownSummary } from '../../../common/utils/calculations';
import { isActiveCashAccountIncludedInPortfolio } from '../../../common/utils/cashAccounts';
import { toCivilDate } from '../../../common/utils/civilDate';
import {
  convertCurrencyWithCoverage,
  type CurrencyRates,
} from '../../../common/utils/currency';

export type DashboardCoverageStatus = 'available' | 'partial' | 'unavailable' | 'incomplete';

export interface DashboardCoverage {
  status: DashboardCoverageStatus;
  coveredCount: number;
  totalCount: number;
}

export interface DashboardCoveredAmount {
  value: number | null;
  coverage: DashboardCoverage;
}

export interface PropertiesOnlyPropertyRow {
  id: string;
  name: string;
  city: string;
  imageRefs: string[];
  sourceOperatingCurrency: DisplayCurrency;
  sourceValuationCurrency: DisplayCurrency;
  monthlyRent: number | null;
  monthlyOperatingExpenses: number | null;
  monthlyOperatingResult: number | null;
  monthlyTotalExpenses: number | null;
  monthlyNetCashflow: number | null;
  actualTrailing12MonthsExpenses: number | null;
  actualExpenseHistoryIncomplete: boolean;
  ambiguousExpensePaymentOverlap: boolean;
  oneTimeTaxEstimateIncomplete: boolean;
  afterTaxOneTimeAdjustment: number | null;
  currentEstimatedValue: number | null;
  investedCapital: number | null;
  grossYield: number | null;
}

export interface PropertiesOnlyDashboardViewModel {
  valuationDisplayCurrency: DisplayCurrency;
  operatingDisplayCurrency: DisplayCurrency;
  valuation: DashboardCoveredAmount;
  operating: {
    grossRent: DashboardCoveredAmount;
    expenses: DashboardCoveredAmount;
    noi: DashboardCoveredAmount;
    totalMonthlyExpenses: DashboardCoveredAmount;
    netMonthlyCashflow: DashboardCoveredAmount;
    afterTaxMonthlyCashflow: DashboardCoveredAmount;
    actualTrailing12MonthsExpenses: DashboardCoveredAmount;
    actualExpenseHistoryCoverage: 'incomplete';
    margin: number | null;
  };
  liquidity: DashboardCoveredAmount;
  ownCapitalInvested: DashboardCoveredAmount;
  debt: {
    status: MortgageDebtPaydownSummary['status'];
    current: DashboardCoveredAmount;
    nextPaymentPrincipal: number | null;
    next12MonthsPrincipal: number | null;
    next12MonthsInterest: number | null;
    projectedAfter12Months: number | null;
    projectionCoverage: DashboardCoverage;
    unverifiedMortgageCount?: number;
    unverifiedOutstandingBalance?: number | null;
    paidMortgageConflictCount?: number;
    paidMortgageConflictBalance?: number | null;
  };
  equity: {
    value: number | null;
    ltv: number | null;
    equityShare: number | null;
    coverage: DashboardCoverage;
  };
  properties: PropertiesOnlyPropertyRow[];
  topProperties: PropertiesOnlyPropertyRow[];
  events: PortfolioAlert[];
  occupancy: {
    totalCount: number;
    occupiedCount: number;
    vacantCount: number;
    pendingCount: number;
    unknownCount: number;
    rate: number;
  };
}

interface BuildPropertiesOnlyDashboardViewModelArgs {
  expenseObligations?: ExpenseObligation[];
  expensePayments?: ExpensePayment[];
  expenseRules?: PropertyExpenseRule[];
  mortgages?: Mortgage[];
  asOfDate?: Date;
  asOfMonth?: string;
  properties: Property[];
  propertyMetrics: PropertyMetrics[];
  cashAccounts: CashAccount[];
  alerts: PortfolioAlert[];
  debtPaydown: MortgageDebtPaydownSummary;
  valuationDisplayCurrency: DisplayCurrency;
  operatingDisplayCurrency: DisplayCurrency;
  fxRates: Readonly<Partial<CurrencyRates>>;
  monthlyAfterTaxCashflow?: number | null;
}

const coverageFromCounts = (
  coveredCount: number,
  totalCount: number,
  emptyIsAvailable = true
): DashboardCoverage => ({
  status:
    totalCount === 0
      ? emptyIsAvailable
        ? 'available'
        : 'unavailable'
      : coveredCount === 0
        ? 'unavailable'
        : coveredCount < totalCount
          ? 'partial'
          : 'available',
  coveredCount,
  totalCount,
});

const aggregateCoveredAmounts = (
  values: Array<number | null>,
  emptyIsAvailable = true
): DashboardCoveredAmount => {
  const coveredValues = values.filter((value): value is number => value !== null);
  const coverage = coverageFromCounts(coveredValues.length, values.length, emptyIsAvailable);

  return {
    value:
      values.length === 0
        ? emptyIsAvailable
          ? 0
          : null
        : coveredValues.length === 0
          ? null
          : coveredValues.reduce((sum, value) => sum + value, 0),
    coverage,
  };
};

const getImageRefs = (property: Property): string[] => {
  const candidates = property.imageUrls?.length
    ? property.imageUrls
    : property.imageUrl
      ? [property.imageUrl]
      : [];

  return candidates.filter(
    (candidate): candidate is string =>
      typeof candidate === 'string' && candidate.trim().length > 0
  );
};

const combineCoverage = (...coverages: DashboardCoverage[]): DashboardCoverage => {
  const coveredCount = coverages.reduce((sum, coverage) => sum + coverage.coveredCount, 0);
  const totalCount = coverages.reduce((sum, coverage) => sum + coverage.totalCount, 0);
  return coverageFromCounts(coveredCount, totalCount);
};

export const buildPropertiesOnlyDashboardViewModel = ({
  properties,
  expenseObligations = [],
  expensePayments = [],
  expenseRules = [],
  mortgages = [],
  asOfDate = new Date(),
  asOfMonth = (() => { const today = toCivilDate(new Date()); return `${today.year}-${String(today.month).padStart(2, '0')}`; })(),
  propertyMetrics,
  cashAccounts,
  alerts,
  debtPaydown,
  valuationDisplayCurrency,
  operatingDisplayCurrency,
  fxRates,
  monthlyAfterTaxCashflow = null,
}: BuildPropertiesOnlyDashboardViewModelArgs): PropertiesOnlyDashboardViewModel => {
  const metricsById = new Map(propertyMetrics.map((metric) => [metric.id, metric]));
  const expenseRulesById = new Map(expenseRules.map((rule) => [rule.id, rule]));
  const oneTimeRuleIds = new Set(expenseRules.filter((rule) => rule.frequency === 'ONE_TIME').map((rule) => rule.id));
  const trailingStartDate = new Date(asOfDate);
  trailingStartDate.setFullYear(asOfDate.getFullYear() - 1);
  const trailingStart = toCivilDate(trailingStartDate);
  const trailingStartIso = `${trailingStart.year}-${String(trailingStart.month).padStart(2, '0')}-${String(trailingStart.day).padStart(2, '0')}`;
  const asOfCivilDate = toCivilDate(asOfDate);
  const asOfIso = `${asOfCivilDate.year}-${String(asOfCivilDate.month).padStart(2, '0')}-${String(asOfCivilDate.day).padStart(2, '0')}`;
  const rows = properties.map<PropertiesOnlyPropertyRow>((property) => {
    const metric = metricsById.get(property.id);
    const sourceOperatingCurrency = metric?.operatingDisplayCurrency ?? property.operatingCurrency ?? property.currency;
    const sourceValuationCurrency = metric?.valuationDisplayCurrency ?? property.currentEstimatedValueCurrency ?? property.propertyValueCurrency ?? property.currency;
    const nativeMonthlyRent = metric ? metric.annualRentalIncome / 12 : Number.NaN;
    const nativeMonthlyExpenses = metric?.monthlyExpensesEquivalent ?? Number.NaN;
    const nativeMonthlyTotalExpenses = metric?.totalMonthlyExpenses ?? Number.NaN;
    const nativeNetMonthlyCashflow = metric?.netMonthlyCashflow ?? Number.NaN;
    const nativeInvestedCapital = metric?.investedCapital ?? Number.NaN;
    const convertedRent = convertCurrencyWithCoverage(
      nativeMonthlyRent,
      sourceOperatingCurrency,
      operatingDisplayCurrency,
      fxRates
    );
    const convertedExpenses = convertCurrencyWithCoverage(
      nativeMonthlyExpenses,
      sourceOperatingCurrency,
      operatingDisplayCurrency,
      fxRates
    );
    const convertedNetMonthlyCashflow = convertCurrencyWithCoverage(
      nativeNetMonthlyCashflow,
      sourceOperatingCurrency,
      operatingDisplayCurrency,
      fxRates
    );
    const convertedTotalExpenses = convertCurrencyWithCoverage(
      nativeMonthlyTotalExpenses,
      sourceOperatingCurrency,
      operatingDisplayCurrency,
      fxRates
    );
    const convertedInvestedCapital = metric?.ownCapitalInvestedStatus === 'incomplete'
      ? { value: null, available: false }
      : convertCurrencyWithCoverage(
          nativeInvestedCapital,
          sourceValuationCurrency,
          valuationDisplayCurrency,
          fxRates
        );
    const hasValidCurrentValue =
      typeof property.currentEstimatedValue === 'number' &&
      Number.isFinite(property.currentEstimatedValue) &&
      property.currentEstimatedValue > 0 &&
      typeof metric?.currentEstimatedValue === 'number' &&
      Number.isFinite(metric.currentEstimatedValue) &&
      metric.currentEstimatedValue > 0;
    const convertedValue = hasValidCurrentValue
      ? convertCurrencyWithCoverage(
          metric.currentEstimatedValue,
          sourceValuationCurrency,
          valuationDisplayCurrency,
          fxRates
        )
      : { value: null, available: false };
    const monthlyRent = convertedRent.available ? convertedRent.value : null;
    // One-off canonical expense payments are actual costs for their payment month.
    // Payments against configured recurring bills are already in the projected
    // property expense baseline and must not be added a second time.
    const oneTimeObligations = new Map(expenseObligations
      .filter((item) => item.propertyId === property.id &&
        (item.isOneTime || !item.expenseRuleId || oneTimeRuleIds.has(item.expenseRuleId)))
      .map((item) => [item.id, item]));
    let oneTimeCosts = 0;
    let deductibleOneTimeCostsNative = 0;
    let hasUnknownTaxTreatment = false;
    let oneTimeTaxFxAvailable = true;
    const trailingCanonicalPayments: Array<{ paidDate: string; amount: number; currency: DisplayCurrency; legacyId?: string }> = [];
    expensePayments.filter((payment) => payment.propertyId === property.id).forEach((payment) => {
      payment.allocations.forEach((allocation) => {
        const obligation = oneTimeObligations.get(allocation.obligationId);
        if (!obligation || !Number.isFinite(allocation.amount)) return;
        if (payment.paidDate.startsWith(asOfMonth)) {
          const taxTreatment = obligation.taxTreatment ??
            (obligation.expenseRuleId ? expenseRulesById.get(obligation.expenseRuleId)?.taxTreatment : undefined) ?? 'unknown';
          const converted = convertCurrencyWithCoverage(allocation.amount, payment.currency, operatingDisplayCurrency, fxRates);
          if (!converted.available) oneTimeCosts = Number.NaN;
          else if (Number.isFinite(oneTimeCosts)) oneTimeCosts += converted.value ?? 0;
          const native = convertCurrencyWithCoverage(allocation.amount, payment.currency,
            property.operatingCurrency ?? property.currency, fxRates);
          if (!native.available) oneTimeTaxFxAvailable = false;
          else if (taxTreatment === 'deductible') deductibleOneTimeCostsNative += native.value ?? 0;
          if (taxTreatment === 'unknown') hasUnknownTaxTreatment = true;
        }
      });
      if (payment.paidDate >= trailingStartIso && payment.paidDate <= asOfIso) {
        payment.allocations.forEach((allocation) => {
          if (expenseObligations.some((item) => item.id === allocation.obligationId && item.propertyId === property.id)) {
            trailingCanonicalPayments.push({ paidDate: payment.paidDate, amount: allocation.amount, currency: payment.currency,
              legacyId: allocation.legacyPaymentHistoryId });
          }
        });
      }
    });
    const legacyHistory = (property.recurringExpenses ?? []).flatMap((expense) => expense.paymentHistory ?? [])
      .filter((entry) => {
        const paymentDate = new Date(entry.paymentDate);
        return !Number.isNaN(paymentDate.getTime()) && paymentDate >= trailingStartDate && paymentDate <= asOfDate;
      });
    const legacyHistoryIds = new Set(legacyHistory.map((entry) => entry.id));
    const linkedLegacyIds = new Set(trailingCanonicalPayments.map((payment) => payment.legacyId)
      .filter((id): id is string => Boolean(id && legacyHistoryIds.has(id))));
    const ambiguousExpensePaymentOverlap = trailingCanonicalPayments.some((canonical) =>
      (!canonical.legacyId || !legacyHistoryIds.has(canonical.legacyId)) &&
      legacyHistory.some((legacy) => legacy.paymentDate === canonical.paidDate && legacy.amount === canonical.amount));
    const legacyActualNative = legacyHistory.reduce((sum, entry) =>
      linkedLegacyIds.has(entry.id) ? sum : sum + entry.amount, 0);
    const legacyActualConverted = convertCurrencyWithCoverage(
      legacyActualNative,
      property.operatingCurrency ?? property.currency, operatingDisplayCurrency, fxRates
    );
    let actualTrailing12MonthsExpenses: number | null = legacyActualConverted.available ? legacyActualConverted.value : null;
    for (const payment of trailingCanonicalPayments) {
      const converted = convertCurrencyWithCoverage(payment.amount, payment.currency, operatingDisplayCurrency, fxRates);
      if (!converted.available) actualTrailing12MonthsExpenses = null;
      else if (actualTrailing12MonthsExpenses !== null) actualTrailing12MonthsExpenses += converted.value ?? 0;
    }
    const deductibleTaxBenefit = oneTimeTaxFxAvailable && deductibleOneTimeCostsNative > 0
      ? calculateDeductibleOneOffTaxBenefit(property, deductibleOneTimeCostsNative,
          mortgages.find((mortgage) => mortgage.propertyId === property.id), fxRates)
      : 0;
    const convertedTaxBenefit = convertCurrencyWithCoverage(deductibleTaxBenefit,
      property.operatingCurrency ?? property.currency, operatingDisplayCurrency, fxRates);
    const afterTaxOneTimeAdjustment = Number.isFinite(oneTimeCosts) && convertedTaxBenefit.available
      ? -oneTimeCosts + (convertedTaxBenefit.value ?? 0)
      : null;
    const monthlyOperatingExpenses = convertedExpenses.available && Number.isFinite(oneTimeCosts)
      ? (convertedExpenses.value ?? 0) + oneTimeCosts
      : null;
    const monthlyNetCashflow = convertedNetMonthlyCashflow.available && Number.isFinite(oneTimeCosts)
      ? (convertedNetMonthlyCashflow.value ?? 0) - oneTimeCosts
      : null;
    const monthlyTotalExpenses = convertedTotalExpenses.available && Number.isFinite(oneTimeCosts)
      ? (convertedTotalExpenses.value ?? 0) + oneTimeCosts
      : null;
    const grossYield =
      hasValidCurrentValue && typeof metric?.grossYield === 'number' && Number.isFinite(metric.grossYield)
        ? metric.grossYield
        : null;

    return {
      id: property.id,
      name: property.name,
      city: property.city,
      imageRefs: getImageRefs(property),
      sourceOperatingCurrency,
      sourceValuationCurrency,
      monthlyRent,
      monthlyOperatingExpenses,
      monthlyOperatingResult:
        monthlyRent !== null && monthlyOperatingExpenses !== null
          ? monthlyRent - monthlyOperatingExpenses
          : null,
      monthlyTotalExpenses,
      monthlyNetCashflow,
      actualTrailing12MonthsExpenses,
      actualExpenseHistoryIncomplete: true,
      ambiguousExpensePaymentOverlap,
      oneTimeTaxEstimateIncomplete: hasUnknownTaxTreatment,
      afterTaxOneTimeAdjustment,
      currentEstimatedValue: convertedValue.available ? convertedValue.value : null,
      grossYield,
      investedCapital: convertedInvestedCapital.available ? convertedInvestedCapital.value : null,
    };
  });

  const grossRent = aggregateCoveredAmounts(rows.map((row) => row.monthlyRent));
  const expenses = aggregateCoveredAmounts(rows.map((row) => row.monthlyOperatingExpenses));
  const noi = aggregateCoveredAmounts(rows.map((row) => row.monthlyOperatingResult));
  const netMonthlyCashflow = aggregateCoveredAmounts(rows.map((row) => row.monthlyNetCashflow));
  const totalMonthlyExpenses = aggregateCoveredAmounts(
    rows.map((row) => row.monthlyTotalExpenses)
  );
  const actualTrailing12MonthsExpenses = aggregateCoveredAmounts(rows.map((row) => row.actualTrailing12MonthsExpenses));
  const oneTimeAfterTaxAdjustment = rows.reduce((sum, row) => sum + (row.afterTaxOneTimeAdjustment ?? 0), 0);
  const hasTaxEstimateIncompleteOneOff = rows.some((row) => row.oneTimeTaxEstimateIncomplete);
  const valuation = aggregateCoveredAmounts(rows.map((row) => row.currentEstimatedValue));
  const ownCapitalInvested = aggregateCoveredAmounts(rows.map((row) => row.investedCapital));
  const activeCashAccounts = cashAccounts.filter(isActiveCashAccountIncludedInPortfolio);
  const liquidity = aggregateCoveredAmounts(
    activeCashAccounts.map((account) => {
      const balance =
        account.availableBalance !== null && account.availableBalance !== undefined
          ? account.availableBalance
          : account.currentBalance;
      const converted = convertCurrencyWithCoverage(
        balance,
        account.currency,
        valuationDisplayCurrency,
        fxRates
      );
      return converted.available ? converted.value : null;
    }),
    false
  );
  const activeDebtCoverage = coverageFromCounts(
    debtPaydown.debtCoveredMortgageCount,
    debtPaydown.candidateMortgageCount
  );
  const debtCoverage = debtPaydown.debtCoverageStatus === 'partial'
    ? {
        status: 'partial' as const,
        coveredCount: debtPaydown.debtCoveredMortgageCount,
        totalCount:
          debtPaydown.candidateMortgageCount + (debtPaydown.unverifiedMortgageCount ?? 0),
      }
    : activeDebtCoverage;
  const projectionCoverage = coverageFromCounts(
    debtPaydown.eligibleMortgageCount,
    debtPaydown.candidateMortgageCount
  );
  const currentDebt =
    debtCoverage.status === 'unavailable' && debtCoverage.totalCount > 0
      ? null
      : debtPaydown.currentDebt;
  const hasProjection =
    debtPaydown.status === 'no-active-mortgages' || debtPaydown.eligibleMortgageCount > 0;
  const equityCoverage = combineCoverage(valuation.coverage, debtCoverage);
  const equityValue =
    valuation.value !== null && currentDebt !== null ? valuation.value - currentDebt : null;
  const ltv =
    valuation.value !== null && valuation.value > 0 && currentDebt !== null
      ? (currentDebt / valuation.value) * 100
      : null;
  const occupancy = properties.reduce(
    (result, property) => {
      switch (String(property.occupancyStatus)) {
        case 'occupied':
          result.occupiedCount += 1;
          break;
        case 'vacant':
          result.vacantCount += 1;
          break;
        case 'tenant-to-be-confirmed':
          result.pendingCount += 1;
          break;
        default:
          result.unknownCount += 1;
      }
      return result;
    },
    {
      totalCount: properties.length,
      occupiedCount: 0,
      vacantCount: 0,
      pendingCount: 0,
      unknownCount: 0,
      rate: 0,
    }
  );
  occupancy.rate = occupancy.totalCount > 0
    ? (occupancy.occupiedCount / occupancy.totalCount) * 100
    : 0;

  return {
    valuationDisplayCurrency,
    operatingDisplayCurrency,
    valuation,
    operating: {
      grossRent,
      expenses,
      noi,
      totalMonthlyExpenses,
      netMonthlyCashflow,
      afterTaxMonthlyCashflow: {
        value:
          monthlyAfterTaxCashflow !== null && netMonthlyCashflow.coverage.status === 'available'
            ? monthlyAfterTaxCashflow + oneTimeAfterTaxAdjustment
            : null,
        coverage:
          hasTaxEstimateIncompleteOneOff
            ? { ...(monthlyAfterTaxCashflow === null ? coverageFromCounts(0, 0) : netMonthlyCashflow.coverage), status: 'incomplete' }
            : monthlyAfterTaxCashflow === null
              ? coverageFromCounts(0, 0)
              : netMonthlyCashflow.coverage,
      },
      actualTrailing12MonthsExpenses,
      actualExpenseHistoryCoverage: 'incomplete',
      margin:
        grossRent.value !== null && grossRent.value !== 0 && noi.value !== null
          ? (noi.value / grossRent.value) * 100
          : null,
    },
    liquidity,
    ownCapitalInvested,
    debt: {
      status: debtPaydown.status,
      current: {
        value: currentDebt,
        coverage: debtCoverage,
      },
      nextPaymentPrincipal: hasProjection ? debtPaydown.currentMonthPrincipal : null,
      next12MonthsPrincipal: hasProjection ? debtPaydown.next12MonthsPrincipal : null,
      next12MonthsInterest: hasProjection ? debtPaydown.next12MonthsInterest : null,
      projectedAfter12Months: hasProjection
        ? debtPaydown.projectedDebtAfter12Months
        : null,
      projectionCoverage,
      unverifiedMortgageCount: debtPaydown.unverifiedMortgageCount ?? 0,
      unverifiedOutstandingBalance: debtPaydown.unverifiedOutstandingBalance ?? null,
      paidMortgageConflictCount: debtPaydown.paidMortgageConflictCount ?? 0,
      paidMortgageConflictBalance: debtPaydown.paidMortgageConflictBalance ?? null,
    },
    equity: {
      value: equityValue,
      ltv,
      equityShare: ltv === null ? null : 100 - ltv,
      coverage: equityCoverage,
    },
    properties: rows,
    topProperties: rows
      .filter((row): row is PropertiesOnlyPropertyRow & { grossYield: number } => row.grossYield !== null)
      .sort((left, right) => right.grossYield - left.grossYield)
      .slice(0, 5),
    events: alerts.slice(0, 4),
    occupancy,
  };
};
