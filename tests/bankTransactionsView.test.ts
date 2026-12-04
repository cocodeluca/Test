import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import type { BankTransaction, CashAccount, Property, RentReceivable, BankTransactionClassificationRule } from '../src/common/types';
import { createBankConnection, createLinkedCashAccount } from '../src/common/utils/cashAccounts';
import {
  applyBankTransactionProviderLifecycle,
  normalizeProviderTransactions,
  upsertBankTransactions,
} from '../src/common/utils/bankTransactions';
import { BankTransactionsView } from '../src/platforms/web/components/BankTransactionsView';
import { enExtra } from '../src/platforms/web/i18n/locales/en-extra';
import { esExtra } from '../src/platforms/web/i18n/locales/es-extra';
import { ptExtra } from '../src/platforms/web/i18n/locales/pt-extra';
import { openBankingAdapters } from '../src/platforms/web/services/openBanking';

const { renderToStaticMarkup } = require('react-dom/server') as {
  renderToStaticMarkup: (element: React.ReactNode) => string;
};

const account = createLinkedCashAccount({
  id: 'cash-account-1',
  userId: 'transactions-ui-user',
  nickname: 'Main Checking',
  institutionName: 'Mock Institution',
  institutionId: 'mock-institution-ui',
  connectionId: 'connection-ui',
  providerName: 'mock-bank',
  externalAccountId: 'mock-institution-ui:checking',
  currency: 'EUR',
});

const transaction = (overrides: Partial<BankTransaction> = {}): BankTransaction => ({
  id: 'mock-bank:provider-transaction-1',
  providerName: 'mock-bank',
  connectionId: 'connection-ui',
  externalTransactionId: 'provider-transaction-1',
  cashAccountId: account.id,
  externalAccountId: account.externalAccountId,
  bookingDate: '2026-09-15',
  authorizedDate: null,
  amount: 1450,
  currency: 'EUR',
  normalizedAmount: 1450,
  normalizedCurrency: 'EUR',
  fxCoverage: 'same-currency',
  fxRate: 1,
  fxRateTimestamp: null,
  description: 'September rent',
  counterparty: 'Tenant transfer',
  pending: false,
  createdAt: '2026-09-16T12:00:00.000Z',
  updatedAt: '2026-09-16T12:00:00.000Z',
  syncedAt: '2026-09-16T12:00:00.000Z',
  ...overrides,
});

const translations: Record<string, string> = {
  'cashAccounts.transactionsTitle': 'Bank transactions',
  'cashAccounts.transactionsDescription': 'Synced transaction records.',
  'cashAccounts.transactionDate': 'Date',
  'cashAccounts.transactionAccount': 'Account',
  'cashAccounts.transactionDescription': 'Description',
  'cashAccounts.transactionAmount': 'Amount',
  'cashAccounts.transactionCurrency': 'Currency',
  'cashAccounts.transactionState': 'State',
  'cashAccounts.transactionPending': 'Pending',
  'cashAccounts.transactionPosted': 'Posted',
  'cashAccounts.transactionLifecycle.pending': 'Pending',
  'cashAccounts.transactionLifecycle.posted': 'Posted',
  'cashAccounts.transactionLifecycle.removed': 'Removed',
  'cashAccounts.transactionLifecycle.reversed': 'Reversed',
  'cashAccounts.transactionLifecycle.reversal': 'Reversal',
  'cashAccounts.transactionEmptyTitle': 'No bank transactions yet',
  'cashAccounts.transactionEmptyBody': 'Connect or refresh a bank account to sync transactions.',
  'cashAccounts.transactionAllAccounts': 'All accounts',
  'cashAccounts.transactionUnknownAccount': 'Unknown account',
  'cashAccounts.transactionSyncMock': 'Sync transactions',
  'cashAccounts.transactionSyncing': 'Syncing...',
  'cashAccounts.reconciliation': 'Reconciliation',
  'cashAccounts.reconciliationConfirm': 'Confirm',
  'cashAccounts.reconciliationIgnore': 'Ignore',
  'cashAccounts.reconciliationUnmatch': 'Undo match',
  'cashAccounts.reconciliationPeriod': 'Period',
  'cashAccounts.reconciliationDueDate': 'Due',
  'cashAccounts.reconciliationExpectedAmount': 'Expected',
  'cashAccounts.reconciliationReceivedAmount': 'Received',
  'cashAccounts.reconciliationOutstanding': 'Outstanding',
  'cashAccounts.reconciliationTransactionAmount': 'Transaction',
  'cashAccounts.reconciliationDays': 'days',
  'cashAccounts.reconciliationStatus.suggested': 'Suggested match',
  'learning.suggestedByRule': 'Suggested by saved rule: Utility rule',
  'learning.ruleDetails': 'Matching details',
  'learning.cannotConfirmRule': 'Cannot confirm safely',
  'learning.noUniqueRentTarget': 'No single eligible rent obligation',
  'cashAccounts.reconciliationTarget.rent-receivable': 'Rent',
  'cashAccounts.reconciliationReason.exact-amount': 'Exact amount',
  'cashAccounts.reconciliationReason.same-currency': 'Same currency',
  'cashAccounts.reconciliationReason.date-proximity': 'Nearby date',
  'cashAccounts.reconciliationReason.unique-eligible-obligation': 'Unique eligible obligation',
};

const t = (key: string) => translations[key] ?? key;

test('unmatched posted income and expense offer categorization alongside Ignore', () => {
  const property = { id: 'synthetic-property', name: 'Test Property' } as Property;
  const html = renderToStaticMarkup(React.createElement(BankTransactionsView, {
    transactions: [transaction({ id: 'outgoing', amount: -42, description: 'Electric Utility Direct Debit' }),
      transaction({ id: 'incoming', amount: 42 })],
    cashAccounts: [account], reconciliations: [],
    reconciliationContext: { properties: [property], rentReceivables: [], rentPayments: [],
      expenseObligations: [], expensePayments: [], cashAccounts: [account] },
    selectedAccountId: 'all', onSelectedAccountIdChange: () => undefined,
    onCategorize: () => undefined, onIgnore: () => undefined,
    isSyncing: false, language: 'en', t,
  }));
  assert.equal((html.match(/cashAccounts\.reconciliationCategorize/g) ?? []).length, 2);
  assert.equal((html.match(/>Ignore</g) ?? []).length, 2);
});

test('rule-based classification suggestions expose a guarded Confirm action and concise explanation', () => {
  const property = { id: 'synthetic-property', name: 'Test Property' } as Property;
  const outgoing = transaction({ id: 'rule-outgoing', amount: -42, counterparty: 'Utility Co', description: 'SEPA invoice 987' });
  const rule: BankTransactionClassificationRule = { id: 'utility-rule', name: 'Utility rule', enabled: true, priority: 10,
    action: 'classify', counterparty: 'utility co', direction: 'outflow', currency: 'EUR', propertyId: property.id,
    category: 'ELECTRICITY', recurring: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
  const html = renderToStaticMarkup(React.createElement(BankTransactionsView, {
    transactions: [outgoing], cashAccounts: [account], reconciliations: [], rules: [rule],
    reconciliationContext: { properties: [property], rentReceivables: [], rentPayments: [], expenseObligations: [],
      expensePayments: [], cashAccounts: [account], bankTransactions: [outgoing], bankTransactionRules: [rule] },
    selectedAccountId: 'all', onSelectedAccountIdChange: () => undefined,
    onConfirmRuleSuggestion: () => null, onIgnore: () => undefined,
    isSyncing: false, language: 'en', t,
  }));
  assert.match(html, />Confirm</);
  assert.match(html, /Suggested by saved rule: Utility rule/);
  assert.match(html, /<details/);
  const metadataIndex = html.indexOf('priority 10');
  assert.ok(metadataIndex >= 0 && html.lastIndexOf('<details', metadataIndex) > html.lastIndexOf('</details>', metadataIndex));
});

test('a rent rule confirmation states whether it creates a payment', () => {
  const property = { id: 'rent-rule-property', name: 'Central Apartment' } as Property;
  const receivable: RentReceivable = { id: 'rent-rule-receivable', propertyId: property.id, leaseId: 'rent-rule-lease',
    period: '2026-09', dueDate: '2026-09-15', expectedAmount: 1450, currency: 'EUR' };
  const rule: BankTransactionClassificationRule = { id: 'rent-rule', name: 'Tenant rule', enabled: true,
    priority: 10, action: 'classify', counterparty: 'Tenant transfer', direction: 'inflow', currency: 'EUR',
    propertyId: property.id, category: 'RENT', recurring: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
  const html = renderToStaticMarkup(React.createElement(BankTransactionsView, {
    transactions: [transaction()], cashAccounts: [account], reconciliations: [], rules: [rule],
    reconciliationContext: { properties: [property], rentReceivables: [receivable], rentPayments: [],
      expenseObligations: [], expensePayments: [], cashAccounts: [account], bankTransactions: [transaction()],
      bankTransactionRules: [rule], today: new Date('2026-09-16T12:00:00Z') },
    selectedAccountId: 'all', onSelectedAccountIdChange: () => undefined,
    onConfirmRuleSuggestion: () => null, onConfirmMatch: () => undefined, onIgnore: () => undefined,
    isSyncing: false, language: 'en', t,
  }));
  assert.match(html, /Confirm · learning.createBankPayment/);
});

const renderView = (
  transactions: BankTransaction[],
  cashAccounts: CashAccount[] = [account],
  selectedAccountId = 'all'
) => renderToStaticMarkup(React.createElement(BankTransactionsView, {
  transactions,
  cashAccounts,
  selectedAccountId,
  onSelectedAccountIdChange: () => undefined,
  isSyncing: false,
  language: 'en',
  t,
}));

test.beforeEach(() => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { setTimeout },
  });
});

test('uses provider-neutral transaction terminology in every supported locale', () => {
  const expectations = [
    [enExtra, 'Review transactions synced from your connected bank accounts.', 'Connect or refresh a bank account to sync transactions.'],
    [esExtra, 'Revisa las transacciones sincronizadas desde tus cuentas bancarias conectadas.', 'Conecta o actualiza una cuenta bancaria para sincronizar transacciones.'],
    [ptExtra, 'Consulte as transações sincronizadas das suas contas bancárias ligadas.', 'Ligue ou atualize uma conta bancária para sincronizar transações.'],
  ] as const;

  for (const [locale, description, emptyBody] of expectations) {
    const cashAccounts = locale.cashAccounts as Record<string, unknown>;
    assert.equal(cashAccounts.transactionsDescription, description);
    assert.equal(cashAccounts.transactionEmptyBody, emptyBody);
  }
});

test('renders persisted transaction details with the stable linked account', () => {
  const html = renderView([transaction()]);

  assert.match(html, /September rent/);
  assert.match(html, /Tenant transfer/);
  assert.match(html, /Main Checking/);
  assert.match(html, /EUR/);
  assert.match(html, /Sep 15, 2026/);
  assert.match(html, /data-bank-transaction-id="mock-bank:provider-transaction-1"/);
});

test('account filter does not leak transactions from another account', () => {
  const savings = createLinkedCashAccount({
    ...account,
    id: 'cash-account-2',
    nickname: 'Reserve Savings',
    externalAccountId: 'mock-institution-ui:savings',
    currency: 'USD',
  });
  const checkingTransaction = transaction({ description: 'Checking only' });
  const savingsTransaction = transaction({
    id: 'mock-bank:provider-transaction-2',
    externalTransactionId: 'provider-transaction-2',
    cashAccountId: savings.id,
    externalAccountId: savings.externalAccountId,
    description: 'Savings only',
    amount: 25,
    currency: 'USD',
    normalizedAmount: 22.5,
  });
  const html = renderView(
    [checkingTransaction, savingsTransaction],
    [account, savings],
    savings.id
  );

  assert.match(html, /Savings only/);
  assert.match(html, /Reserve Savings/);
  assert.doesNotMatch(html, /Checking only/);
  assert.equal((html.match(/data-bank-transaction-id=/g) ?? []).length, 1);
});

test('renders pending state and signed inflow and outflow amounts', () => {
  const html = renderView([
    transaction({ pending: true }),
    transaction({
      id: 'mock-bank:provider-transaction-2',
      externalTransactionId: 'provider-transaction-2',
      amount: -185,
      description: 'Property insurance',
    }),
  ]);

  assert.match(html, /data-state="pending"/);
  assert.match(html, />Pending</);
  assert.match(html, /data-direction="inflow"/);
  assert.match(html, /data-raw-amount="1450"/);
  assert.match(html, /\+1450/);
  assert.match(html, /data-direction="outflow"/);
  assert.match(html, /data-raw-amount="-185"/);
  assert.match(html, /−185/);
});

test('renders an empty state when no persisted transactions exist', () => {
  const html = renderView([]);

  assert.match(html, /No bank transactions yet/);
  assert.match(html, /Connect or refresh a bank account to sync transactions/);
  assert.doesNotMatch(html, /data-bank-transaction-id=/);
});

test('renders a conservative rent suggestion with explicit confirm and ignore actions', () => {
  const receivable: RentReceivable = {
    id: 'rent-receivable-ui',
    propertyId: 'property-ui',
    leaseId: 'lease-ui',
    period: '2026-09',
    dueDate: '2026-09-15',
    expectedAmount: 1450,
    currency: 'EUR',
  };
  const html = renderToStaticMarkup(React.createElement(BankTransactionsView, {
    transactions: [transaction()],
    cashAccounts: [account],
    reconciliations: [],
    reconciliationContext: {
      properties: [{ id: 'property-ui', name: 'Central Apartment' } as Property],
      rentReceivables: [receivable],
      rentPayments: [],
      expenseObligations: [],
      expensePayments: [],
      today: new Date('2026-09-16T12:00:00Z'),
    },
    selectedAccountId: 'all',
    onSelectedAccountIdChange: () => undefined,
    onConfirmMatch: () => undefined,
    onIgnore: () => undefined,
    isSyncing: false,
    language: 'en',
    t,
  }));

  assert.match(html, /data-reconciliation-status="suggested"/);
  assert.match(html, /Suggested match/);
  assert.match(html, /Central Apartment/);
  assert.match(html, /data-reconciliation-obligation-details/);
  assert.match(html, /Period: 2026-09/);
  assert.match(html, /Due: Sep 15, 2026/);
  assert.match(html, /data-reconciliation-amount-details/);
  assert.match(html, /Expected: 1450/);
  assert.match(html, /Received: 1450/);
  assert.match(html, />Confirm · learning.createBankPayment</);
  assert.match(html, /learning.selectRentPeriod/);
  assert.match(html, />Ignore</);
});

test('orphaned reconciliation returns to review without Undo match', () => {
  const html = renderToStaticMarkup(React.createElement(BankTransactionsView, {
    transactions: [transaction()],
    cashAccounts: [account],
    reconciliations: [{
      bankTransactionId: transaction().id,
      status: 'matched',
      targetType: 'rent-receivable',
      targetId: 'rent-receivable-ui',
      paymentId: 'bank-payment-ui',
      createdAt: '2026-09-16T12:00:00.000Z',
      updatedAt: '2026-09-16T12:00:00.000Z',
    }],
    reconciliationContext: {
      properties: [],
      rentReceivables: [],
      rentPayments: [],
      expenseObligations: [],
      expensePayments: [],
    },
    selectedAccountId: 'all',
    onSelectedAccountIdChange: () => undefined,
    onUnmatch: () => undefined,
    isSyncing: false,
    language: 'en',
    t,
  }));

  assert.match(html, /data-reconciliation-status="unmatched"/);
  assert.doesNotMatch(html, />Undo match</);
  assert.doesNotMatch(html, />Confirm</);
});

test('repeated mock sync remains idempotent in the rendered rows', async () => {
  const connection = createBankConnection({
    id: 'connection-ui',
    userId: 'transactions-ui-user',
    providerName: 'mock-bank',
    institutionName: 'Mock Institution',
    institutionId: 'mock-institution-ui',
  });
  const savings = createLinkedCashAccount({
    ...account,
    id: 'cash-account-2',
    nickname: 'Reserve Savings',
    externalAccountId: 'mock-institution-ui:savings',
    currency: 'USD',
  });
  const accounts = [account, savings];
  const adapter = openBankingAdapters['mock-bank'];
  assert.ok(adapter.fetchTransactions);
  const firstPage = await adapter.fetchTransactions(connection, accounts, null);
  const first = upsertBankTransactions([], normalizeProviderTransactions(firstPage.transactions, {
    providerName: 'mock-bank',
    connectionId: connection.id,
    accounts,
    reportingCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9 },
    fxRateTimestamp: '2026-09-16T00:00:00.000Z',
    syncedAt: '2026-09-16T12:00:00.000Z',
  }));
  const secondPage = await adapter.fetchTransactions(connection, accounts, firstPage.nextCursor);
  const normalized = normalizeProviderTransactions(secondPage.transactions, {
    providerName: 'mock-bank',
    connectionId: connection.id,
    accounts,
    reportingCurrency: 'EUR',
    fxRates: { EUR: 1, USD: 0.9 },
    fxRateTimestamp: '2026-09-16T00:00:00.000Z',
    syncedAt: '2026-09-16T13:00:00.000Z',
  });
  const twiceSynced = applyBankTransactionProviderLifecycle({
    existingTransactions: first,
    incomingTransactions: normalized,
    removedTransactions: secondPage.removedTransactions,
    providerName: 'mock-bank',
    connectionId: connection.id,
    syncedAt: '2026-09-16T13:00:00.000Z',
  }).transactions;
  const html = renderView(twiceSynced, accounts);

  assert.equal(twiceSynced.length, 8);
  assert.equal((html.match(/data-bank-transaction-id=/g) ?? []).length, 8);
  assert.match(html, /data-state="removed"/);
  assert.match(html, /data-state="reversed"/);
  assert.match(html, /data-state="reversal"/);
});
