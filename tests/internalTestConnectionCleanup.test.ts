import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IDBFactory } from 'fake-indexeddb';
import type {
  BankConnection,
  BankTransactionReconciliation,
  CashAccount,
  PropertyExpenseRule,
  RentPayment,
  RentReceivable,
} from '../src/common/types';
import { mockProperties } from '../src/common/data/mockData';
import {
  applyTestConnectionCleanup,
  auditTestConnectionCleanup,
  getDisposableTestConnectionKind,
  type BankingConnectionOperationState,
} from '../src/common/utils/bankingConnectionOperations';
import {
  createBankConnection,
  createLinkedCashAccount,
  createManualCashAccount,
} from '../src/common/utils/cashAccounts';
import {
  normalizeProviderTransactions,
  type ProviderTransactionRecord,
} from '../src/common/utils/bankTransactions';
import { openBankingAdapters } from '../src/platforms/web/services/openBanking';
import {
  emptyPortfolioData,
  loadUserPortfolio,
  saveUserPortfolio,
} from '../src/platforms/web/services/localAccountStore';

test.beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

const internalTestConnection = (overrides: Partial<BankConnection> = {}) => createBankConnection({
  id: 'internal-test-obsolete',
  providerName: 'mock-bank',
  institutionId: 'internal-test-bank',
  institutionName: 'Test bank',
  connectionStatus: 'disconnected',
  syncStatus: 'idle',
  linkedAccountIds: [],
  ...overrides,
});

const normalizeTransaction = (
  connection: BankConnection,
  account: CashAccount,
  record: Partial<ProviderTransactionRecord>
) => normalizeProviderTransactions([{
  externalTransactionId: 'internal-test-transaction',
  externalAccountId: account.externalAccountId!,
  bookingDate: '2026-09-11',
  amount: 1200,
  direction: 'credit',
  currency: 'EUR',
  description: 'Synthetic test rent',
  counterparty: 'Synthetic tenant',
  pending: false,
  ...record,
}], {
  providerName: connection.providerName,
  providerEnvironment: connection.providerEnvironment,
  connectionId: connection.id,
  accounts: [{ ...account, status: 'active' }],
  reportingCurrency: 'EUR',
  fxRates: { EUR: 1 },
  syncedAt: '2026-09-11T12:00:00.000Z',
})[0];

const property = {
  ...structuredClone(mockProperties[0]),
  id: 'internal-cleanup-property-preserved',
  leases: [{
    id: 'internal-cleanup-lease-preserved',
    name: 'Preserved lease',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    monthlyRent: 1200,
    monthlyRentCurrency: 'EUR' as const,
    rentDueDay: 5,
    rentTrackingStartDate: '2026-01-01',
    rentUpdateRule: {
      type: 'no-automatic-update' as const,
      frequency: 'yearly' as const,
      baseRent: 1200,
    },
    adjustmentHistory: [],
    active: true,
  }],
};

const receivable: RentReceivable = {
  id: 'internal-cleanup-receivable-preserved',
  propertyId: property.id,
  leaseId: property.leases[0].id,
  period: '2026-09',
  dueDate: '2026-09-05',
  expectedAmount: 1200,
  currency: 'EUR',
};

const expenseRule: PropertyExpenseRule = {
  id: 'internal-cleanup-expense-rule-preserved',
  propertyId: property.id,
  category: 'HOME_INSURANCE',
  label: 'Preserved recurring insurance',
  amount: 185,
  currency: 'EUR',
  frequency: 'ANNUAL',
  startDate: '2026-01-01',
  trackingStartDate: '2026-01-01',
  dueDay: 10,
  dueMonth: 9,
  isActive: true,
};

const makeInternalFixture = () => {
  const connection = internalTestConnection();
  const historicalTestAccount = createLinkedCashAccount({
    id: 'historical-internal-test-account',
    providerName: 'mock-bank',
    connectionId: connection.id,
    institutionId: connection.institutionId,
    institutionName: connection.institutionName,
    externalAccountId: 'internal-test-provider-account',
    status: 'inactive',
  });
  const testTransaction = normalizeTransaction(connection, historicalTestAccount, {});
  const manualPayment: RentPayment = {
    id: 'internal-cleanup-manual-payment-preserved',
    propertyId: property.id,
    leaseId: property.leases[0].id,
    receivedDate: '2026-09-11',
    amount: 1200,
    currency: 'EUR',
    source: 'manual',
    allocations: [{ receivableId: receivable.id, amount: 1200 }],
  };
  const reconciliation: BankTransactionReconciliation = {
    bankTransactionId: testTransaction.id,
    status: 'matched',
    targetType: 'rent-receivable',
    targetId: receivable.id,
    paymentId: manualPayment.id,
    paymentLinkType: 'linked-manual',
    createdAt: '2026-09-11T12:00:00.000Z',
    updatedAt: '2026-09-11T12:00:00.000Z',
  };

  const santanderAccount: CashAccount = {
    ...createManualCashAccount({ id: 'internal-cleanup-santander-account', currentBalance: 5300 }),
    sourceType: 'statement-import',
    providerName: 'other',
    providerEnvironment: null,
    externalAccountId: 'santander-statement-fingerprint',
    statementAccountFingerprint: 'santander-statement-fingerprint',
    connectionId: 'statement:santander-es:santander-statement-fingerprint',
    institutionName: 'Santander Spain',
  };
  const santanderConnection = createBankConnection({
    id: santanderAccount.connectionId!,
    providerName: 'other',
    institutionId: 'santander-statement',
    institutionName: 'Santander Spain statement import',
  });
  const santanderTransaction = normalizeTransaction(
    santanderConnection,
    { ...santanderAccount, sourceType: 'linked' },
    {
      externalTransactionId: 'santander-statement-transaction-preserved',
      description: 'Imported Santander statement row',
      amount: 250,
    }
  );
  const unrelatedPlaidConnection = createBankConnection({
    id: 'unrelated-plaid-sandbox',
    providerName: 'plaid',
    providerEnvironment: 'sandbox',
    institutionId: 'ins_unrelated',
    institutionName: 'Unrelated Plaid Sandbox',
    connectionStatus: 'connected',
  });

  const state: BankingConnectionOperationState = {
    // The obsolete connection has zero linked accounts; its historical transaction remains.
    cashAccounts: [santanderAccount],
    bankConnections: [connection, unrelatedPlaidConnection],
    bankTransactions: [testTransaction, santanderTransaction],
    bankTransactionReconciliations: [reconciliation],
    bankTransactionSyncStates: [{
      connectionId: connection.id,
      providerName: 'mock-bank',
      providerEnvironment: null,
      syncStatus: 'success',
      updatedAt: '2026-09-11T12:00:00.000Z',
    }],
    rentPayments: [manualPayment],
    expensePayments: [],
    expenseObligations: [],
  };

  return {
    state,
    connection,
    testTransaction,
    manualPayment,
    santanderAccount,
    santanderTransaction,
    unrelatedPlaidConnection,
  };
};

const emptyStateWith = (connection: BankConnection): BankingConnectionOperationState => ({
  cashAccounts: [],
  bankConnections: [connection],
  bankTransactions: [],
  bankTransactionReconciliations: [],
  bankTransactionSyncStates: [],
  rentPayments: [],
  expensePayments: [],
  expenseObligations: [],
});

test('canonical internal Test bank identity is cleanup-eligible and removes only its audited history', () => {
  const fixture = makeInternalFixture();
  assert.equal(fixture.connection.providerName, 'mock-bank');
  assert.equal(fixture.connection.providerEnvironment, null);
  assert.equal(getDisposableTestConnectionKind(fixture.connection), 'internal-mock');

  const audit = auditTestConnectionCleanup(fixture.state, fixture.connection.id);
  assert.equal(audit.eligible, true);
  assert.deepEqual(audit.dependencies.sandboxOwnedDisposable.bankTransactionIds, [fixture.testTransaction.id]);
  assert.deepEqual(audit.dependencies.sandboxOwnedDisposable.reconciliationTransactionIds, [fixture.testTransaction.id]);
  assert.deepEqual(audit.dependencies.sandboxOwnedDisposable.learnedPatternEvidenceTransactionIds, [fixture.testTransaction.id]);
  assert.deepEqual(audit.dependencies.canonicalUnlinked.rentPaymentIds, [fixture.manualPayment.id]);

  const result = applyTestConnectionCleanup(fixture.state, fixture.connection.id);
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.state.bankConnections.some((item) => item.id === fixture.connection.id), false);
  assert.equal(result.state.bankTransactions.some((item) => item.id === fixture.testTransaction.id), false);
  assert.equal(result.state.bankTransactionReconciliations.length, 0);
  assert.equal(result.state.bankTransactionSyncStates.length, 0);
  assert.deepEqual(result.state.rentPayments, [fixture.manualPayment]);
  assert.ok(result.state.cashAccounts.some((item) => item.id === fixture.santanderAccount.id));
  assert.ok(result.state.bankTransactions.some((item) => item.id === fixture.santanderTransaction.id));
  assert.ok(result.state.bankConnections.some((item) => item.id === fixture.unrelatedPlaidConnection.id));
});

test('active internal Test bank and unknown providers are rejected without mutation', () => {
  const active = internalTestConnection({ id: 'active-internal-test', connectionStatus: 'connected' });
  const activeState = emptyStateWith(active);
  const activeResult = applyTestConnectionCleanup(activeState, active.id);
  assert.equal(activeResult.ok, false);
  assert.equal(activeResult.audit.eligible ? null : activeResult.audit.reason, 'not-disconnected');
  assert.strictEqual(activeResult.state, activeState);

  const unknown = createBankConnection({
    id: 'unknown-provider-test-label',
    providerName: 'other',
    institutionName: 'Test bank',
    institutionId: 'unknown-provider',
    connectionStatus: 'disconnected',
  });
  const unknownState = emptyStateWith(unknown);
  const unknownResult = applyTestConnectionCleanup(unknownState, unknown.id);
  assert.equal(getDisposableTestConnectionKind(unknown), null);
  assert.equal(unknownResult.ok, false);
  assert.equal(unknownResult.audit.eligible ? null : unknownResult.audit.reason, 'not-disposable-test-provider');
  assert.strictEqual(unknownResult.state, unknownState);
});

test('internal Test bank cleanup uses the mock adapter only and remains idempotent', async () => {
  const fixture = makeInternalFixture();
  await openBankingAdapters['mock-bank'].deleteTestConnectionData(fixture.connection);

  const first = applyTestConnectionCleanup(fixture.state, fixture.connection.id);
  assert.equal(first.ok, true);
  const repeated = applyTestConnectionCleanup(first.state, fixture.connection.id);
  assert.equal(repeated.ok, true);
  assert.equal(repeated.changed, false);
  assert.strictEqual(repeated.state, first.state);
});

test('internal Test bank cleanup survives IndexedDB round trip with canonical data intact', async () => {
  const fixture = makeInternalFixture();
  const cleaned = applyTestConnectionCleanup(fixture.state, fixture.connection.id);
  assert.equal(cleaned.ok, true);
  const manualAccount = createManualCashAccount({
    id: 'internal-cleanup-manual-account-preserved',
    currentBalance: 8800,
  });
  const portfolio = {
    ...structuredClone(emptyPortfolioData),
    properties: [property],
    cashAccounts: [...cleaned.state.cashAccounts, manualAccount],
    bankConnections: cleaned.state.bankConnections,
    bankTransactions: cleaned.state.bankTransactions,
    bankTransactionReconciliations: cleaned.state.bankTransactionReconciliations,
    bankTransactionSyncStates: cleaned.state.bankTransactionSyncStates,
    rentReceivables: [receivable],
    rentPayments: cleaned.state.rentPayments,
    propertyExpenseRules: [expenseRule],
    expenseObligations: cleaned.state.expenseObligations,
    expensePayments: cleaned.state.expensePayments,
  };

  await saveUserPortfolio('internal-test-cleanup-round-trip', portfolio);
  const reloaded = await loadUserPortfolio('internal-test-cleanup-round-trip');
  assert.deepEqual(reloaded.properties, [property]);
  assert.deepEqual(reloaded.rentReceivables, [receivable]);
  assert.deepEqual(reloaded.rentPayments, [fixture.manualPayment]);
  assert.deepEqual(reloaded.propertyExpenseRules, [expenseRule]);
  assert.ok(reloaded.cashAccounts.some((account) => account.id === manualAccount.id));
  assert.ok(reloaded.cashAccounts.some((account) => account.id === fixture.santanderAccount.id));
  assert.ok(reloaded.bankTransactions?.some((item) => item.id === fixture.santanderTransaction.id));
  assert.ok(reloaded.bankConnections.some((item) => item.id === fixture.unrelatedPlaidConnection.id));
  assert.equal(reloaded.bankConnections.some((item) => item.id === fixture.connection.id), false);
});

test('internal Test bank shares the existing Delete test connection modal flow', () => {
  const source = readFileSync('src/platforms/web/pages/CashAccountsPage.tsx', 'utf8');
  assert.match(source, /isPlaidSandboxTestConnection/);
  assert.match(source, /isInternalTestConnection/);
  assert.match(source, /isDisposableTestConnection/);
  assert.match(source, /cashAccounts\.deleteTestConnection/);
  assert.match(source, /role="dialog" aria-modal="true"/);
  assert.doesNotMatch(source, /window\.confirm\(t\('cashAccounts\.deleteTestConnection/);
});
