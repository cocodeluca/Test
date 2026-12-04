import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IDBFactory } from 'fake-indexeddb';
import type {
  BankConnection,
  BankTransaction,
  BankTransactionReconciliation,
  CashAccount,
  ExpenseObligation,
  ExpensePayment,
  PropertyExpenseRule,
  RentPayment,
  RentReceivable,
} from '../src/common/types';
import { mockProperties } from '../src/common/data/mockData';
import {
  applySandboxConnectionCleanup,
  auditSandboxConnectionCleanup,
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
import { extractConfirmedBankTransactionPatterns } from '../src/common/utils/bankTransactionPatterns';
import {
  emptyPortfolioData,
  loadUserPortfolio,
  saveUserPortfolio,
} from '../src/platforms/web/services/localAccountStore';

test.beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

const sandboxConnection = (overrides: Partial<BankConnection> = {}) => createBankConnection({
  id: 'plaid-sandbox-obsolete',
  providerName: 'plaid',
  providerEnvironment: 'sandbox',
  institutionId: 'ins_sandbox_test',
  institutionName: 'Plaid Sandbox Test Bank',
  connectionStatus: 'disconnected',
  syncStatus: 'idle',
  linkedAccountIds: [],
  ...overrides,
});

const sandboxAccount = (connection = sandboxConnection()) => createLinkedCashAccount({
  id: `cash-${connection.id}`,
  providerName: 'plaid',
  providerEnvironment: 'sandbox',
  connectionId: connection.id,
  institutionId: connection.institutionId,
  institutionName: connection.institutionName,
  externalAccountId: 'sandbox-provider-account',
  currency: 'EUR',
  status: 'inactive',
  isIncludedInPortfolio: true,
});

const transactionFor = (
  connection: BankConnection,
  account: CashAccount,
  record: Partial<ProviderTransactionRecord>
): BankTransaction => normalizeProviderTransactions([{
  externalTransactionId: 'sandbox-transaction',
  externalAccountId: account.externalAccountId!,
  bookingDate: '2026-09-10',
  amount: 1200,
  direction: 'credit',
  currency: 'EUR',
  description: 'September rent test transfer',
  counterparty: 'Sandbox tenant',
  pending: false,
  ...record,
}], {
  providerName: connection.providerName,
  providerEnvironment: connection.providerEnvironment,
  connectionId: connection.id,
  accounts: [{ ...account, status: 'active' }],
  reportingCurrency: 'EUR',
  fxRates: { EUR: 1 },
  syncedAt: '2026-09-10T12:00:00.000Z',
})[0];

const property = {
  ...structuredClone(mockProperties[0]),
  id: 'property-preserved',
  leases: [{
    id: 'lease-preserved',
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
  id: 'rent-receivable-preserved',
  propertyId: property.id,
  leaseId: property.leases![0].id,
  period: '2026-09',
  dueDate: '2026-09-05',
  expectedAmount: 1200,
  currency: 'EUR',
};

const expenseRule: PropertyExpenseRule = {
  id: 'expense-rule-preserved',
  propertyId: property.id,
  category: 'HOME_INSURANCE',
  label: 'Preserved insurance rule',
  amount: 185,
  currency: 'EUR',
  frequency: 'ANNUAL',
  startDate: '2026-01-01',
  trackingStartDate: '2026-01-01',
  dueDay: 10,
  dueMonth: 9,
  isActive: true,
};

const makeCleanupFixture = () => {
  const connection = sandboxConnection();
  const account = sandboxAccount(connection);
  const rentTransaction = transactionFor(connection, account, {});
  const expenseTransaction = transactionFor(connection, account, {
    externalTransactionId: 'sandbox-expense-transaction',
    amount: 185,
    direction: 'debit',
    description: 'Sandbox insurance test payment',
    counterparty: 'Sandbox insurer',
  });
  const oneTimeObligation: ExpenseObligation = {
    id: `bank-expense:${encodeURIComponent(expenseTransaction.id)}`,
    propertyId: property.id,
    category: 'HOME_INSURANCE',
    label: 'Sandbox one-time insurance',
    dueDate: '2026-09-10',
    expectedAmount: 185,
    currency: 'EUR',
  };
  const manualRentPayment: RentPayment = {
    id: 'manual-rent-payment-preserved',
    propertyId: property.id,
    leaseId: property.leases![0].id,
    receivedDate: '2026-09-10',
    amount: 1200,
    currency: 'EUR',
    source: 'manual',
    allocations: [{ receivableId: receivable.id, amount: 1200 }],
  };
  const sandboxExpensePayment: ExpensePayment = {
    id: `bank-payment:${encodeURIComponent(expenseTransaction.id)}`,
    propertyId: property.id,
    paidDate: '2026-09-10',
    amount: 185,
    currency: 'EUR',
    source: 'bank_sync',
    allocations: [{ obligationId: oneTimeObligation.id, amount: 185 }],
  };
  const reconciliations: BankTransactionReconciliation[] = [
    {
      bankTransactionId: rentTransaction.id,
      status: 'matched',
      targetType: 'rent-receivable',
      targetId: receivable.id,
      paymentId: manualRentPayment.id,
      paymentLinkType: 'linked-manual',
      createdAt: '2026-09-10T12:00:00.000Z',
      updatedAt: '2026-09-10T12:00:00.000Z',
    },
    {
      bankTransactionId: expenseTransaction.id,
      status: 'matched',
      targetType: 'expense-obligation',
      targetId: oneTimeObligation.id,
      expenseCategory: 'HOME_INSURANCE',
      paymentId: sandboxExpensePayment.id,
      paymentLinkType: 'created-bank-sync',
      createdAt: '2026-09-10T12:00:00.000Z',
      updatedAt: '2026-09-10T12:00:00.000Z',
    },
  ];

  const santanderAccount: CashAccount = {
    ...createManualCashAccount({ id: 'santander-statement-account', currentBalance: 4321 }),
    sourceType: 'statement-import',
    providerName: 'other',
    providerEnvironment: null,
    externalAccountId: 'santander-fingerprint',
    statementAccountFingerprint: 'santander-fingerprint',
    connectionId: 'statement:santander-es:santander-fingerprint',
    institutionName: 'Santander Spain',
  };
  const santanderTransaction = transactionFor(
    createBankConnection({
      id: santanderAccount.connectionId!,
      providerName: 'other',
      institutionId: 'santander-statement',
      institutionName: 'Santander Spain statement import',
    }),
    { ...santanderAccount, sourceType: 'linked' },
    {
      externalTransactionId: 'santander-statement-transaction',
      amount: 250,
      description: 'Real imported Santander statement row',
    }
  );
  const otherConnection = sandboxConnection({
    id: 'plaid-sandbox-other',
    institutionId: 'ins_sandbox_other',
    institutionName: 'Other Plaid Sandbox connection',
    connectionStatus: 'connected',
  });
  const otherAccount = sandboxAccount(otherConnection);
  const otherTransaction = transactionFor(otherConnection, otherAccount, {
    externalTransactionId: 'other-connection-transaction',
  });

  const state: BankingConnectionOperationState = {
    cashAccounts: [account, santanderAccount, otherAccount],
    bankConnections: [connection, otherConnection],
    bankTransactions: [rentTransaction, expenseTransaction, santanderTransaction, otherTransaction],
    bankTransactionReconciliations: reconciliations,
    bankTransactionSyncStates: [{
      connectionId: connection.id,
      providerName: 'plaid',
      providerEnvironment: 'sandbox',
      syncStatus: 'success',
      updatedAt: '2026-09-10T12:00:00.000Z',
    }],
    rentPayments: [manualRentPayment],
    expensePayments: [sandboxExpensePayment],
    expenseObligations: [oneTimeObligation],
  };
  return {
    state,
    connection,
    account,
    rentTransaction,
    expenseTransaction,
    manualRentPayment,
    sandboxExpensePayment,
    oneTimeObligation,
    santanderAccount,
    santanderTransaction,
    otherConnection,
    otherAccount,
    otherTransaction,
  };
};

test('disconnected Plaid Sandbox cleanup removes only connection-owned test data and unlinks manual provenance', () => {
  const fixture = makeCleanupFixture();
  const audit = auditSandboxConnectionCleanup(fixture.state, fixture.connection.id);
  assert.equal(audit.eligible, true);
  assert.deepEqual(
    audit.dependencies.sandboxOwnedDisposable.bankTransactionIds,
    [fixture.expenseTransaction.id, fixture.rentTransaction.id].sort()
  );
  assert.deepEqual(audit.dependencies.canonicalUnlinked.rentPaymentIds, [fixture.manualRentPayment.id]);
  assert.deepEqual(audit.dependencies.canonicalPreserved.rentReceivableIds, [receivable.id]);

  const result = applySandboxConnectionCleanup(fixture.state, fixture.connection.id);
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.state.bankConnections.some((item) => item.id === fixture.connection.id), false);
  assert.equal(result.state.cashAccounts.some((item) => item.id === fixture.account.id), false);
  assert.equal(result.state.bankTransactions.some((item) => item.id === fixture.rentTransaction.id), false);
  assert.equal(result.state.bankTransactions.some((item) => item.id === fixture.expenseTransaction.id), false);
  assert.equal(result.state.bankTransactionReconciliations.length, 0);
  assert.equal(result.state.bankTransactionSyncStates.length, 0);
  assert.deepEqual(result.state.rentPayments, [fixture.manualRentPayment]);
  assert.equal(result.state.expensePayments.length, 0);
  assert.equal(result.state.expenseObligations?.length, 0);

  assert.ok(result.state.cashAccounts.some((item) => item.id === fixture.santanderAccount.id));
  assert.ok(result.state.bankTransactions.some((item) => item.id === fixture.santanderTransaction.id));
  assert.ok(result.state.bankConnections.some((item) => item.id === fixture.otherConnection.id));
  assert.ok(result.state.cashAccounts.some((item) => item.id === fixture.otherAccount.id));
  assert.ok(result.state.bankTransactions.some((item) => item.id === fixture.otherTransaction.id));
});

test('Sandbox-derived learned evidence disappears when its confirmed transaction is cleaned up', () => {
  const fixture = makeCleanupFixture();
  const context = {
    properties: [property],
    rentReceivables: [receivable],
    rentPayments: fixture.state.rentPayments,
    expenseObligations: fixture.state.expenseObligations ?? [],
    expensePayments: fixture.state.expensePayments,
    propertyExpenseRules: [expenseRule],
    cashAccounts: fixture.state.cashAccounts,
    bankTransactions: fixture.state.bankTransactions,
    reportingCurrency: 'EUR' as const,
    fxRates: { EUR: 1 },
  };
  const before = extractConfirmedBankTransactionPatterns(
    context,
    fixture.state.bankTransactionReconciliations
  );
  assert.ok(before.rent.length > 0);

  const cleaned = applySandboxConnectionCleanup(fixture.state, fixture.connection.id);
  assert.equal(cleaned.ok, true);
  const after = extractConfirmedBankTransactionPatterns({
    ...context,
    rentPayments: cleaned.state.rentPayments,
    expenseObligations: cleaned.state.expenseObligations ?? [],
    expensePayments: cleaned.state.expensePayments,
    cashAccounts: cleaned.state.cashAccounts,
    bankTransactions: cleaned.state.bankTransactions,
  }, cleaned.state.bankTransactionReconciliations);
  assert.deepEqual(after.rent, []);
  assert.deepEqual(after.expense, []);
});

test('Production Plaid connections cannot use Sandbox cleanup', () => {
  const production = sandboxConnection({
    id: 'plaid-production',
    providerEnvironment: 'production',
    institutionId: 'ins_65',
  });
  const state: BankingConnectionOperationState = {
    cashAccounts: [],
    bankConnections: [production],
    bankTransactions: [],
    bankTransactionReconciliations: [],
    bankTransactionSyncStates: [],
    rentPayments: [],
    expensePayments: [],
    expenseObligations: [],
  };
  const result = applySandboxConnectionCleanup(state, production.id);
  assert.equal(result.ok, false);
  assert.equal(result.audit.eligible, false);
  assert.equal(result.audit.eligible ? null : result.audit.reason, 'not-plaid-sandbox');
  assert.strictEqual(result.state, state);
});

test('ambiguous canonical payment provenance fails closed with no partial cleanup', () => {
  const fixture = makeCleanupFixture();
  const corrupted: BankingConnectionOperationState = {
    ...fixture.state,
    bankTransactionReconciliations: fixture.state.bankTransactionReconciliations.map(
      (reconciliation) => reconciliation.bankTransactionId === fixture.rentTransaction.id
        ? { ...reconciliation, paymentLinkType: 'created-bank-sync' }
        : reconciliation
    ),
  };
  const result = applySandboxConnectionCleanup(corrupted, fixture.connection.id);
  assert.equal(result.ok, false);
  assert.equal(result.audit.eligible, false);
  assert.equal(result.audit.eligible ? null : result.audit.reason, 'ambiguous-dependency');
  assert.ok(result.audit.dependencies.ambiguous.some((item) => item.includes('created-payment-provenance')));
  assert.strictEqual(result.state, corrupted);
});

test('Sandbox cleanup is idempotent and survives an IndexedDB round trip with canonical data intact', async () => {
  const fixture = makeCleanupFixture();
  const first = applySandboxConnectionCleanup(fixture.state, fixture.connection.id);
  assert.equal(first.ok, true);
  const second = applySandboxConnectionCleanup(first.state, fixture.connection.id);
  assert.equal(second.ok, true);
  assert.equal(second.changed, false);
  assert.strictEqual(second.state, first.state);

  const manualAccount = createManualCashAccount({ id: 'manual-account-preserved', currentBalance: 9000 });
  const portfolio = {
    ...structuredClone(emptyPortfolioData),
    properties: [property],
    cashAccounts: [...first.state.cashAccounts, manualAccount],
    bankConnections: first.state.bankConnections,
    bankTransactions: first.state.bankTransactions,
    bankTransactionReconciliations: first.state.bankTransactionReconciliations,
    bankTransactionSyncStates: first.state.bankTransactionSyncStates,
    rentReceivables: [receivable],
    rentPayments: first.state.rentPayments,
    propertyExpenseRules: [expenseRule],
    expenseObligations: first.state.expenseObligations,
    expensePayments: first.state.expensePayments,
  };
  await saveUserPortfolio('sandbox-cleanup-round-trip', portfolio);
  const reloaded = await loadUserPortfolio('sandbox-cleanup-round-trip');
  assert.deepEqual(reloaded.properties, [property]);
  assert.deepEqual(reloaded.rentReceivables, [receivable]);
  assert.deepEqual(reloaded.rentPayments, [fixture.manualRentPayment]);
  assert.deepEqual(reloaded.propertyExpenseRules, [expenseRule]);
  assert.ok(reloaded.cashAccounts.some((account) => account.id === manualAccount.id));
  assert.ok(reloaded.cashAccounts.some((account) => account.id === fixture.santanderAccount.id));
  assert.ok(reloaded.bankTransactions?.some((item) => item.id === fixture.santanderTransaction.id));
  assert.ok(reloaded.bankConnections.some((item) => item.id === fixture.otherConnection.id));
  assert.equal(reloaded.bankConnections.some((item) => item.id === fixture.connection.id), false);
});

test('Sandbox cleanup UI is explicitly scoped and confirmed in a modal', () => {
  const source = readFileSync('src/platforms/web/pages/CashAccountsPage.tsx', 'utf8');
  assert.match(source, /isPlaidSandboxTestConnection/);
  assert.match(source, /cashAccounts\.deleteTestConnection/);
  assert.match(source, /role="dialog" aria-modal="true"/);
  assert.match(source, /confirmSandboxConnectionCleanup/);
  assert.doesNotMatch(source, /window\.confirm\(t\('cashAccounts\.deleteTestConnection/);
});
