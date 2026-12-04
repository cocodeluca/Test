import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { IDBFactory } from 'fake-indexeddb';
import type { BankTransaction, BankTransactionClassificationRule, BankTransactionReconciliation, PropertyMetrics } from '../src/common/types';
import { mockProperties } from '../src/common/data/mockData';
import { createLinkedCashAccount } from '../src/common/utils/cashAccounts';
import { createBankTransactionRule } from '../src/common/utils/bankTransactionPatterns';
import { automaticallyReconcileBankTransactions as reconcile } from '../src/common/utils/automaticBankReconciliation';
import { unmatchBankTransaction, applyBankTransactionLifecycleToReconciliation, type BankReconciliationContext } from '../src/common/utils/bankReconciliation';
import { createManualExpensePayment, createOneTimeExpenseObligation } from '../src/common/utils/propertyExpenses';
import { DEFAULT_SETTINGS } from '../src/common/utils/settingsStore';
import { buildPropertiesOnlyDashboardViewModel } from '../src/platforms/web/pages/propertiesOnlyDashboardViewModel';
import { calculateMortgageDebtPaydown } from '../src/common/utils/calculations';
import { emptyPortfolioData, saveUserPortfolio, loadUserPortfolio } from '../src/platforms/web/services/localAccountStore';
import { BankTransactionsView } from '../src/platforms/web/components/BankTransactionsView';
import { createManualRentPayment } from '../src/common/utils/rentCollection';
import { applySantanderStatementImport, type SantanderStatement } from '../src/common/utils/santanderSpainStatement';
const { renderToStaticMarkup } = require('react-dom/server');

const timestamp = '2026-09-01T12:00:00.000Z';
const property = { ...mockProperties[0], id: 'auto-property', leases: [], activeLeaseId: null };
const account = createLinkedCashAccount({ id: 'auto-account', connectionId: 'auto-link', providerName: 'mock-bank', externalAccountId: 'auto-external', currency: 'EUR' });
const tx = (overrides: Partial<BankTransaction> = {}): BankTransaction => ({
  id: 'auto-tx', providerName: 'mock-bank', connectionId: account.connectionId!, externalTransactionId: 'auto-external-tx',
  cashAccountId: account.id, externalAccountId: account.externalAccountId!, bookingDate: '2026-09-03', amount: -80,
  currency: 'EUR', normalizedAmount: -80, normalizedCurrency: 'EUR', fxCoverage: 'same-currency',
  description: 'Water invoice 1234', counterparty: 'Water supplier', pending: false, lifecycleStatus: 'active',
  createdAt: timestamp, updatedAt: timestamp, syncedAt: timestamp, ...overrides,
});
const context = (overrides: Partial<BankReconciliationContext> = {}): BankReconciliationContext => ({
  properties: [property], cashAccounts: [account], bankTransactions: [tx()], rentReceivables: [], rentPayments: [],
  propertyExpenseRules: [], expenseObligations: [], expensePayments: [], today: new Date('2026-09-15'), ...overrides,
});
const rule = (overrides: Partial<BankTransactionClassificationRule> = {}) => ({
  ...createBankTransactionRule({ transaction: tx(), action: 'classify', propertyId: property.id, category: 'WATER', recurring: true, id: 'auto-rule', timestamp }),
  automaticPostingApprovedAt: timestamp, ...overrides,
});
const run = (overrides: Partial<Parameters<typeof reconcile>[0]> = {}) => reconcile({ transactions: [tx()], previousTransactions: [],
  reconciliations: [], rules: [rule()], context: context(), timestamp,
  settings: { automaticReconciliationEnabled: true, automaticReconciliationEnabledAt: timestamp }, ...overrides });

test('automatic posting requires opt-in and explicit approval; historical approval is separate', () => {
  assert.equal(DEFAULT_SETTINGS.automaticReconciliationEnabled, false);
  assert.equal(run({ settings: {} }).expensePayments.length, 0);
  assert.equal(run({ rules: [rule({ automaticPostingApprovedAt: undefined })] }).expensePayments.length, 0);
  const historical = tx({ bookingDate: '2026-08-01' });
  assert.equal(run({ transactions: [historical] }).summary.reviewRequired, 1);
  assert.equal(run({ transactions: [historical], rules: [rule({ historicalPostingApproved: true })] }).expensePayments.length, 1);
  const result = run();
  assert.equal(result.expensePayments.length, 1);
  assert.equal(result.expensePayments[0].amount, 80);
  assert.equal(result.reconciliations[0].automation?.ruleId, 'auto-rule');
  assert.equal(result.reconciliations[0].auditHistory?.[0].action, 'automatic-post');
  assert.deepEqual(result.summary, { new: 1, duplicate: 0, automaticallyMatched: 1, ignored: 0, reviewRequired: 0 });
});

test('overlapping imports preserve decisions and recurring suppliers support changing amounts', () => {
  const first = run();
  const repeated = run({ previousTransactions: [tx()], reconciliations: first.reconciliations, context: context(first) });
  assert.deepEqual(repeated.expensePayments, first.expensePayments);
  assert.deepEqual(repeated.reconciliations, first.reconciliations);
  assert.equal(repeated.summary.duplicate, 1);
  const changed = tx({ id: 'next-month', bookingDate: '2026-10-03', amount: -117.35, description: 'Water invoice 9988' });
  const next = run({ transactions: [tx(), changed], previousTransactions: [tx()], reconciliations: first.reconciliations, context: context(first) });
  assert.equal(next.expensePayments.length, 2);
  assert.equal(next.expensePayments[1].amount, 117.35);
  const once: BankTransactionReconciliation = { bankTransactionId: changed.id, status: 'unmatched',
    classification: { propertyId: property.id, category: 'OTHER', recurring: false }, createdAt: timestamp, updatedAt: timestamp };
  assert.equal(run({ transactions: [changed], reconciliations: [once] }).expensePayments.length, 0);
});

test('approved permanent ignores apply with automation disabled and remain stable when rules change', () => {
  const ignore = rule({ action: 'ignore', permanentIgnore: true, automaticPostingApprovedAt: undefined });
  const first = run({ rules: [ignore], settings: {} });
  assert.equal(first.summary.ignored, 1);
  assert.equal(first.expensePayments.length, 0);
  assert.equal(first.reconciliations[0].auditHistory?.[0].action, 'automatic-ignore');
  assert.deepEqual(run({ rules: [], previousTransactions: [tx()], reconciliations: first.reconciliations }).reconciliations, first.reconciliations);
  assert.equal(run({ rules: [{ ...ignore, permanentIgnore: false }], settings: {} }).reconciliations.length, 0);
  const reversed = unmatchBankTransaction({ bankTransactionId: tx().id, ...first });
  assert.equal(reversed.reconciliations[0].status, 'unmatched');
  assert.equal(reversed.reconciliations[0].auditHistory?.[1].action, 'reverse');
  assert.equal(run({ rules: [ignore], reconciliations: reversed.reconciliations, previousTransactions: [tx()] }).reconciliations[0].status, 'unmatched');
});

test('conflicting categories, properties and ignore rules block regardless of priority', () => {
  for (const other of [rule({ id: 'other', priority: -1, category: 'OTHER' }),
    rule({ id: 'other', propertyId: 'other-property' }), rule({ id: 'other', action: 'ignore', permanentIgnore: true })]) {
    const result = run({ rules: [rule(), other] });
    assert.equal(result.expensePayments.length, 0);
    assert.equal(result.summary.reviewRequired, 1);
  }
});

test('existing obligations and manual payments are linked before creating anything', () => {
  const obligation = createOneTimeExpenseObligation({ id: 'manual-bill', propertyId: property.id, category: 'WATER', label: 'Water',
    expectedAmount: 80, currency: 'EUR', dueDate: '2026-09-03' });
  const manual = createManualExpensePayment({ id: 'manual-payment', obligation, paidDate: '2026-09-03', amount: 80 });
  const ctx = context({ expenseObligations: [obligation], expensePayments: [manual] });
  const first = run({ context: ctx });
  assert.deepEqual(first.expensePayments, [manual]);
  assert.deepEqual(first.expenseObligations, [obligation]);
  assert.equal(first.reconciliations[0].paymentLinkType, 'linked-manual');
  const undone = unmatchBankTransaction({ bankTransactionId: tx().id, ...first });
  assert.deepEqual(undone.expensePayments, [manual]);
  assert.equal(undone.reconciliations[0].auditHistory?.[1].action, 'reverse');
  const unpaid = run({ context: context({ expenseObligations: [obligation] }) });
  assert.equal(unpaid.expenseObligations.length, 1);
  assert.equal(unpaid.expensePayments[0].allocations[0].obligationId, obligation.id);
  const colliding = { ...manual, id: 'bank-payment:auto-tx', amount: 50, allocations: [{ obligationId: obligation.id, amount: 50 }] };
  const collision = run({ context: context({ expenseObligations: [obligation], expensePayments: [colliding] }) });
  assert.deepEqual(collision.expensePayments, [colliding]);
  assert.equal(collision.summary.reviewRequired, 1);
});

test('ambiguous obligations, duplicates, invalid allocations, overpayments and pending transactions block', () => {
  const obligation = createOneTimeExpenseObligation({ id: 'bill', propertyId: property.id, category: 'WATER', label: 'Water', expectedAmount: 80, currency: 'EUR', dueDate: '2026-09-03' });
  const payment = createManualExpensePayment({ id: 'payment', obligation, paidDate: '2026-09-03', amount: 80 });
  for (const ctx of [context({ expenseObligations: [obligation, { ...obligation, id: 'second' }] }),
    context({ expenseObligations: [obligation], expensePayments: [{ ...payment, amount: 90 }] }),
    context({ expenseObligations: [obligation], expensePayments: [payment, { ...payment, id: 'overpaid' }] })]) {
    assert.equal(run({ context: ctx }).summary.reviewRequired, 1);
  }
  const duplicate = tx({ id: 'statement-copy', providerName: 'other', connectionId: 'statement:test' });
  const dup = run({ transactions: [tx(), duplicate] });
  assert.equal(dup.expensePayments.length, 0);
  assert.equal(dup.summary.reviewRequired, 2);
  assert.equal(run({ transactions: [tx({ pending: true })] }).expensePayments.length, 0);
  const conflict: BankTransactionReconciliation = { bankTransactionId: tx().id, status: 'unmatched',
    duplicateResolution: { transactionId: 'other', status: 'conflict' }, createdAt: timestamp, updatedAt: timestamp };
  assert.equal(run({ reconciliations: [conflict] }).expensePayments.length, 0);
});

test('reversal removes only automatic payments, retains history and cannot replay on import', () => {
  const first = run();
  const undone = unmatchBankTransaction({ bankTransactionId: tx().id, ...first });
  assert.equal(undone.expensePayments.length, 0);
  assert.equal(undone.expenseObligations?.length, 0);
  assert.ok(undone.reconciliations[0].automation?.reversedAt);
  assert.equal(run({ reconciliations: undone.reconciliations, context: context({ ...undone }) }).expensePayments.length, 0);
  const lifecycle = applyBankTransactionLifecycleToReconciliation({ ...first,
    lifecycleEvents: [{ bankTransactionId: tx().id, reason: 'provider-reversed' }], timestamp });
  assert.equal(lifecycle.expensePayments.length, 0);
  assert.equal(lifecycle.reconciliations[0].automation?.ruleId, 'auto-rule');
  assert.equal(lifecycle.reconciliations[0].historicalPaymentId, first.expensePayments[0].id);
});

test('automatic expense updates shared property/portfolio actuals and reversal restores them without changing expected amounts', () => {
  const base = { properties: [property], propertyMetrics: [{ id: property.id, annualRentalIncome: 12000,
    monthlyExpensesEquivalent: 100, totalMonthlyExpenses: 100, netMonthlyCashflow: 900,
    operatingDisplayCurrency: 'EUR', valuationDisplayCurrency: 'EUR', actualTrailing12MonthsExpenses: 0 } as PropertyMetrics],
    cashAccounts: [], alerts: [], debtPaydown: calculateMortgageDebtPaydown({ properties: [property], mortgages: [], reportingCurrency: 'EUR' }),
    valuationDisplayCurrency: 'EUR' as const, operatingDisplayCurrency: 'EUR' as const, fxRates: { EUR: 1 }, asOfMonth: '2026-09' };
  const first = run();
  const before = buildPropertiesOnlyDashboardViewModel(base);
  const after = buildPropertiesOnlyDashboardViewModel({ ...base, ...first });
  assert.equal(after.operating.actualTrailing12MonthsExpenses.value, 80);
  assert.equal(after.properties[0].monthlyOperatingExpenses, before.properties[0].monthlyOperatingExpenses! + 80);
  assert.equal(after.operating.netMonthlyCashflow.value, before.operating.netMonthlyCashflow.value! - 80);
  assert.equal(first.expenseObligations[0].expectedAmount, 80);
  const undone = unmatchBankTransaction({ bankTransactionId: tx().id, ...first });
  const restored = buildPropertiesOnlyDashboardViewModel({ ...base, ...undone });
  assert.equal(restored.operating.actualTrailing12MonthsExpenses.value, 0);
  assert.equal(restored.operating.netMonthlyCashflow.value, before.operating.netMonthlyCashflow.value);
});

test('automatic approvals, payments and reversal audit survive persistent portfolio round trips', async () => {
  globalThis.indexedDB = new IDBFactory();
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key),
  } } });
  const first = run();
  const portfolio = { ...emptyPortfolioData, properties: [property], cashAccounts: [account], bankTransactions: [tx()],
    bankTransactionRules: [rule()], bankTransactionReconciliations: first.reconciliations,
    expenseObligations: first.expenseObligations, expensePayments: first.expensePayments };
  const revision = await saveUserPortfolio('automatic-test', portfolio);
  const restored = await loadUserPortfolio('automatic-test');
  assert.deepEqual(restored.bankTransactionRules, [rule()]);
  assert.deepEqual(restored.bankTransactionReconciliations, first.reconciliations);
  assert.deepEqual(restored.expensePayments, JSON.parse(JSON.stringify(first.expensePayments)));
  const undone = unmatchBankTransaction({ bankTransactionId: tx().id, ...first });
  await saveUserPortfolio('automatic-test', { ...portfolio, expensePayments: undone.expensePayments,
    expenseObligations: undone.expenseObligations!, bankTransactionReconciliations: undone.reconciliations }, revision);
  assert.deepEqual((await loadUserPortfolio('automatic-test')).bankTransactionReconciliations, undone.reconciliations);
});

test('approved rent rules reuse obligation matching and preserve manually recorded rent on reversal', () => {
  const incoming = tx({ amount: 1000, description: 'September rent', counterparty: 'Tenant' });
  const lease = { id: 'auto-lease', name: 'Tenant', startDate: '2025-01-01', monthlyRent: 1000,
    active: true, adjustmentHistory: [], rentUpdateRule: { type: 'no-automatic-update' as const, frequency: 'yearly' as const, baseRent: 1000 } };
  const rented = { ...property, leases: [lease], activeLeaseId: lease.id };
  const receivable = { id: 'auto-rent', leaseId: lease.id, propertyId: property.id, period: '2026-09', dueDate: '2026-09-03', expectedAmount: 1000, currency: 'EUR' as const };
  const approved = { ...createBankTransactionRule({ transaction: incoming, action: 'classify', propertyId: property.id, category: 'RENT', id: 'rent-rule', timestamp }), automaticPostingApprovedAt: timestamp };
  const ctx = context({ properties: [rented], rentReceivables: [receivable] });
  const posted = run({ transactions: [incoming], rules: [approved], context: ctx });
  assert.equal(posted.rentPayments.length, 1);
  assert.equal(posted.rentPayments[0].allocations[0].receivableId, receivable.id);
  const manual = createManualRentPayment({ id: 'manual-rent', receivable, receivedDate: incoming.bookingDate, amount: 1000 });
  const linked = run({ transactions: [incoming], rules: [approved], context: { ...ctx, rentPayments: [manual] } });
  assert.equal(linked.reconciliations[0].paymentLinkType, 'linked-manual');
  assert.deepEqual(unmatchBankTransaction({ bankTransactionId: incoming.id, ...linked }).rentPayments, [manual]);
});

test('real statement overlap imports post new variable bills exactly once and preserve reversals', () => {
  const statement: SantanderStatement = { accountFingerprint: 'auto-statement', maskedReference: '0000', statementAt: null,
    statementBalanceMinorUnits: null, rejectedRows: 0, balanceCompatible: null, rows: [{ operationDate: '2026-09-03',
      valueDate: '2026-09-03', description: 'Water invoice 1234', amountMinorUnits: -8000, balanceMinorUnits: 10000,
      currency: 'EUR', source: 'statement-import', importer: 'santander-es', posted: true, externalTransactionId: 'auto-row-1' }] };
  const firstImport = applySantanderStatementImport(statement, [], [], 'automatic-test', 'EUR', { EUR: 1 }, timestamp);
  const saved = { ...createBankTransactionRule({ transaction: firstImport.transactions[0], action: 'classify',
    propertyId: property.id, category: 'WATER', id: 'statement-rule', timestamp }), automaticPostingApprovedAt: timestamp };
  const first = run({ transactions: firstImport.transactions, rules: [saved], context: context({ cashAccounts: firstImport.accounts }) });
  assert.equal(first.expensePayments.length, 1);
  const overlap = { ...statement, rows: [...statement.rows, { ...statement.rows[0], operationDate: '2026-10-03', valueDate: '2026-10-03',
    description: 'Water invoice 9999', amountMinorUnits: -12000, externalTransactionId: 'auto-row-2' }] };
  const imported = applySantanderStatementImport(overlap, firstImport.accounts, firstImport.transactions, 'automatic-test', 'EUR', { EUR: 1 }, timestamp);
  assert.equal(imported.duplicateCount, 1);
  const second = run({ transactions: imported.transactions, previousTransactions: firstImport.transactions,
    rules: [saved], reconciliations: first.reconciliations, context: context({ ...first, cashAccounts: imported.accounts }) });
  assert.equal(second.expensePayments.length, 2);
  assert.equal(second.expensePayments.reduce((sum, item) => sum + item.amount, 0), 200);
  const reversed = unmatchBankTransaction({ bankTransactionId: firstImport.transactions[0].id, ...second });
  const replay = run({ transactions: imported.transactions, previousTransactions: imported.transactions, rules: [saved],
    reconciliations: reversed.reconciliations, context: context({ ...reversed, cashAccounts: imported.accounts }) });
  assert.equal(replay.expensePayments.length, 1);
  assert.deepEqual(replay.reconciliations, reversed.reconciliations);
});

test('transaction UI renders import counts, attention filter and automatic rule explanation', () => {
  const first = run();
  const html = renderToStaticMarkup(React.createElement(BankTransactionsView, { transactions: [tx()], cashAccounts: [account],
    reconciliations: first.reconciliations, reconciliationContext: context(first), importSummary: first.summary,
    selectedAccountId: 'all', onSelectedAccountIdChange: () => {}, isSyncing: false, language: 'en', t: (key: string) => key }));
  assert.match(html, /data-import-summary/);
  assert.match(html, /learning.attentionOnly/);
  assert.match(html, /data-automatic-rule="auto-rule"/);
  assert.match(html, /Water supplier/);
});
