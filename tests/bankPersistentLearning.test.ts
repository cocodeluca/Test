import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { IDBFactory } from 'fake-indexeddb';
import { mockProperties } from '../src/common/data/mockData';
import type { BankTransaction, BankTransactionClassificationRule, BankTransactionReconciliation } from '../src/common/types';
import { applySantanderStatementImport, type SantanderStatement } from '../src/common/utils/santanderSpainStatement';
import { createLinkedCashAccount } from '../src/common/utils/cashAccounts';
import { createBankTransactionRule, matchBankTransactionRules, getBankTransactionRuleConflicts, validateBankTransactionRule, extractConfirmedBankTransactionPatterns } from '../src/common/utils/bankTransactionPatterns';
import { applyPermanentBankTransactionIgnores, getBankReconciliationView, recordBankTransactionLearningDecision, categorizeBankTransaction, confirmBankTransactionMatch, type BankReconciliationContext } from '../src/common/utils/bankReconciliation';
import { emptyPortfolioData, saveUserPortfolio, loadUserPortfolio, loadUserPortfolioHydrationSnapshot, exportUserAccountBackup, importUserAccountBackup, type UserPortfolioData } from '../src/platforms/web/services/localAccountStore';
import { BankTransactionsView } from '../src/platforms/web/components/BankTransactionsView';
import { BankTransactionRulesEditor } from '../src/platforms/web/components/BankTransactionRulesEditor';
const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup: (element: React.ReactNode) => string };

const property = { ...mockProperties[0], id: 'synthetic-rule-property', name: 'Synthetic property', leases: [], activeLeaseId: null };
const account = createLinkedCashAccount({ id: 'synthetic-rule-account', connectionId: 'synthetic-link', providerName: 'mock-bank', externalAccountId: 'synthetic-external-account', currency: 'EUR' });
const transaction = (overrides: Partial<BankTransaction> = {}): BankTransaction => ({
  id: 'synthetic-tx', providerName: 'mock-bank', connectionId: account.connectionId!, externalTransactionId: 'synthetic-external',
  cashAccountId: account.id, externalAccountId: account.externalAccountId!, bookingDate: '2026-09-01', amount: -80,
  currency: 'EUR', normalizedAmount: -80, normalizedCurrency: 'EUR', fxCoverage: 'same-currency',
  description: 'Synthetic supplier invoice 1001', counterparty: 'Synthetic Supplier', pending: false, lifecycleStatus: 'active',
  createdAt: '2026-09-01', updatedAt: '2026-09-01', syncedAt: '2026-09-01', ...overrides,
});
const context = (overrides: Partial<BankReconciliationContext> = {}): BankReconciliationContext => ({
  properties: [property], cashAccounts: [account], bankTransactions: [transaction()], rentReceivables: [], rentPayments: [],
  propertyExpenseRules: [], expenseObligations: [], expensePayments: [], ...overrides,
});
const rule = (overrides: Partial<BankTransactionClassificationRule> = {}) => ({
  ...createBankTransactionRule({ transaction: transaction(), action: 'classify', propertyId: property.id, category: 'MAINTENANCE', recurring: true, id: 'synthetic-rule' }), ...overrides,
});
const user = { id: 'synthetic-learning-user', name: 'Synthetic', email: 'synthetic-learning@example.test', createdAt: '2026-01-01' };

test.beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key),
  } } });
});

test('learning choices persist explicit rules; this transaction only creates no rule or financial records', () => {
  const tx = transaction(); const base = context(); const snapshot = structuredClone(base);
  const once = recordBankTransactionLearningDecision({ transaction: tx, context: base, reconciliations: [], rules: [], action: 'classify', choice: 'once', propertyId: property.id, category: 'MAINTENANCE' })!;
  assert.equal(once.rules.length, 0);
  assert.equal(once.reconciliations[0].classification?.propertyId, property.id);
  const remembered = recordBankTransactionLearningDecision({ transaction: tx, context: base, reconciliations: [], rules: [], action: 'classify', choice: 'remember', propertyId: property.id, category: 'MAINTENANCE', recurring: true })!;
  assert.equal(remembered.rules.length, 1);
  assert.equal(remembered.rules[0].recurring, true);
  assert.deepEqual(base, snapshot);
  assert.deepEqual(extractConfirmedBankTransactionPatterns(base, []), extractConfirmedBankTransactionPatterns(snapshot, []));
});

test('recurring suppliers match changing amounts and normalized invoice descriptions', () => {
  const next = transaction({ id: 'synthetic-next', amount: -299, normalizedAmount: -299, description: 'Synthetic supplier invoice 9999' });
  const saved = rule();
  const view = getBankReconciliationView(next, [], context({ bankTransactions: [next], bankTransactionRules: [saved] }));
  assert.equal(view.status, 'suggested');
  assert.equal(view.suggestion, null);
  assert.equal(view.learningSuggestion?.category, 'MAINTENANCE');
  assert.equal(view.learningSuggestion?.recurring, true);
  assert.match(view.learningSuggestion!.explanation, /counterparty matches.*EUR.*any amount/);
  const descriptionOnly = rule({ counterparty: undefined, description: 'Synthetic supplier invoice 1234' });
  assert.ok(matchBankTransactionRules(next, [descriptionOnly]).suggestion);
  assert.equal(matchBankTransactionRules({ ...next, description: 'Different supplier invoice 1234' }, [descriptionOnly]).suggestion, null);
});

test('rules enforce direction, currency, both matchers, account scope and inclusive absolute amount bounds', () => {
  const saved = rule({ description: 'Synthetic supplier invoice 555', cashAccountId: account.id, minAmount: 80, maxAmount: 120 });
  assert.ok(matchBankTransactionRules(transaction(), [saved]).suggestion);
  assert.ok(matchBankTransactionRules(transaction({ amount: -120 }), [saved]).suggestion);
  for (const change of [{ amount: 80 }, { currency: 'USD' as const }, { cashAccountId: 'other' }, { amount: -79 }, { amount: -121 }, { description: 'Different invoice' }, { counterparty: 'Different supplier' }, { pending: true }, { lifecycleStatus: 'removed' as const }])
    assert.equal(matchBankTransactionRules(transaction(change), [saved]).suggestion, null);
  assert.ok(validateBankTransactionRule(rule({ minAmount: 90, maxAmount: 20 })));
  assert.ok(validateBankTransactionRule(rule({ counterparty: undefined, description: undefined })));
  assert.equal(matchBankTransactionRules(transaction(), [rule({ enabled: false })]).suggestion, null);
});

test('priority selects same-property rules but never resolves ambiguous property assignments or ignore conflicts', () => {
  const low = rule({ id: 'low', priority: 1, category: 'OTHER' });
  const high = rule({ id: 'high', priority: 200 });
  assert.equal(matchBankTransactionRules(transaction(), [low, high]).suggestion?.ruleId, 'high');
  const otherProperty = rule({ id: 'other-property', priority: -1000, propertyId: 'synthetic-other-property' });
  assert.equal(matchBankTransactionRules(transaction(), [high, otherProperty]).suggestion, null);
  assert.equal(matchBankTransactionRules(transaction(), [high, rule({ id: 'same-priority', priority: 200, category: 'OTHER' })]).conflictingRuleIds.length, 2);
  assert.equal(getBankTransactionRuleConflicts([high, otherProperty]).length, 1);
  const ignore = rule({ id: 'ignore', action: 'ignore' });
  const ctx = context({ bankTransactionRules: [high, ignore] });
  assert.equal(getBankReconciliationView(transaction(), [], ctx).status, 'unmatched');
  assert.equal(getBankReconciliationView(transaction(), [], ctx).conflictingRuleIds?.length, 2);
  assert.equal(getBankTransactionRuleConflicts([high, { ...otherProperty, enabled: false }]).length, 0);
});

test('recurring income rules suggest property and rent category without creating rent payments', () => {
  const incoming = transaction({ amount: 1000, counterparty: 'Synthetic tenant' });
  const decision = recordBankTransactionLearningDecision({ transaction: incoming, context: context({ bankTransactions: [incoming] }), reconciliations: [], rules: [], action: 'classify', choice: 'remember', propertyId: property.id, category: 'RENT', recurring: true })!;
  const view = getBankReconciliationView({ ...incoming, id: 'synthetic-next-income', amount: 1150 }, [], context({ bankTransactionRules: decision.rules }));
  assert.equal(view.learningSuggestion?.category, 'RENT');
  assert.equal(view.learningSuggestion?.propertyId, property.id);
  assert.equal(view.suggestion, null);
});

test('permanent ignores persist applied decisions and preserve manual classifications and confirmations', () => {
  const tx = transaction();
  const ignored = recordBankTransactionLearningDecision({ transaction: tx, context: context(), reconciliations: [], rules: [], action: 'ignore', choice: 'always-ignore' })!;
  const next = transaction({ id: 'synthetic-future', amount: -190 });
  const persisted = applyPermanentBankTransactionIgnores([next], ignored.reconciliations, ignored.rules, context());
  assert.equal(persisted.find(item => item.bankTransactionId === next.id)?.ignoredByRuleId, ignored.rules[0].id);
  assert.equal(getBankReconciliationView(next, persisted, context({ bankTransactionRules: [] })).status, 'ignored');
  assert.deepEqual(applyPermanentBankTransactionIgnores([next], persisted, ignored.rules, context()), persisted);
  const manual: BankTransactionReconciliation[] = [{ bankTransactionId: next.id, status: 'unmatched', classification: { propertyId: property.id, category: 'OTHER', recurring: false }, createdAt: '2026-01-01', updatedAt: '2026-01-01' }];
  assert.deepEqual(applyPermanentBankTransactionIgnores([next], manual, ignored.rules, context()), manual);
  const matched: BankTransactionReconciliation[] = [{ ...manual[0], status: 'matched', classification: undefined }];
  assert.deepEqual(applyPermanentBankTransactionIgnores([next], matched, ignored.rules, context()), matched);
  assert.equal(recordBankTransactionLearningDecision({ transaction: next, context: context(), reconciliations: matched, rules: ignored.rules, action: 'ignore', choice: 'always-ignore' }), null);
});

test('unresolved overlapping cross-source duplicates block rules, classification, ignores and financial reconciliation', () => {
  const tx = transaction(); const duplicate = transaction({ id: 'synthetic-statement-duplicate', providerName: 'other', connectionId: 'statement:synthetic', externalTransactionId: 'different-source' });
  const base = context({ bankTransactions: [tx, duplicate], bankTransactionRules: [rule({ action: 'ignore' })] });
  assert.equal(getBankReconciliationView(tx, [], base).status, 'duplicate-review');
  assert.deepEqual(applyPermanentBankTransactionIgnores([tx, duplicate], [], base.bankTransactionRules!, base), []);
  assert.equal(recordBankTransactionLearningDecision({ transaction: tx, context: base, reconciliations: [], rules: base.bankTransactionRules!, action: 'ignore', choice: 'always-ignore' }), null);
  assert.equal(categorizeBankTransaction({ transaction: tx, context: base, reconciliations: [], propertyId: property.id, category: 'OTHER' }), null);
  assert.equal(confirmBankTransactionMatch({ transaction: tx, context: base, reconciliations: [], targetType: 'expense-obligation', targetId: 'synthetic-target' }), null);
});

test('rules, manual classifications, matched, ignored and duplicate audit decisions survive reload and backup restoration', async () => {
  const decisions: BankTransactionReconciliation[] = ['matched', 'ignored', 'unmatched'].map((status, i) => ({ bankTransactionId: 'synthetic-decision-' + i, status: status as BankTransactionReconciliation['status'], createdAt: '2026-01-01', updatedAt: '2026-01-01', ...(i === 2 ? { duplicateResolution: { transactionId: 'synthetic-peer', canonicalTransactionId: 'synthetic-decision-2', status: 'confirmed' as const } } : {}) }));
  decisions.push({ bankTransactionId: 'synthetic-manual-classification', status: 'unmatched', classification: { propertyId: property.id, category: 'OTHER', recurring: true }, createdAt: '2026-01-01', updatedAt: '2026-01-01' });
  const portfolio: UserPortfolioData = { ...structuredClone(emptyPortfolioData), properties: [property], cashAccounts: [account], bankTransactions: [transaction()], bankTransactionRules: [rule(), rule({ id: 'disabled', enabled: false }), rule({ id: 'permanent', action: 'ignore' })], bankTransactionReconciliations: decisions };
  await saveUserPortfolio(user.id, portfolio);
  assert.deepEqual((await loadUserPortfolio(user.id)).bankTransactionRules, portfolio.bankTransactionRules);
  const backup = await exportUserAccountBackup(user);
  await importUserAccountBackup(user, backup, (await loadUserPortfolioHydrationSnapshot(user.id)).revision);
  const reloaded = await loadUserPortfolio(user.id);
  assert.deepEqual(reloaded.bankTransactionRules, portfolio.bankTransactionRules);
  assert.deepEqual(reloaded.bankTransactionReconciliations, decisions);
  const edited = { ...reloaded, bankTransactionRules: [{ ...rule(), name: 'Edited supplier', minAmount: 10, maxAmount: 500, cashAccountId: account.id, priority: 250 }] };
  await saveUserPortfolio(user.id, edited, (await loadUserPortfolioHydrationSnapshot(user.id)).revision);
  assert.deepEqual((await loadUserPortfolio(user.id)).bankTransactionRules, edited.bankTransactionRules);
  await saveUserPortfolio(user.id, { ...edited, bankTransactionRules: [] }, (await loadUserPortfolioHydrationSnapshot(user.id)).revision);
  assert.deepEqual((await loadUserPortfolio(user.id)).bankTransactionRules, []);
});

test('rule manager renders inspection and edit/disable/delete controls; transactions explain saved suggestions', () => {
  const saved = rule();
  const manager = renderToStaticMarkup(React.createElement(BankTransactionRulesEditor, { rules: [saved], properties: [property], cashAccounts: [account], onUpdate: () => {}, t: key => key }));
  for (const expected of ['learning.edit', 'learning.disable', 'learning.delete', 'Synthetic Supplier', 'MAINTENANCE']) assert.ok(manager.includes(expected));
  const html = renderToStaticMarkup(React.createElement(BankTransactionsView, { transactions: [transaction()], cashAccounts: [account], reconciliations: [], reconciliationContext: context({ bankTransactionRules: [saved] }), selectedAccountId: 'all', onSelectedAccountIdChange: () => {}, isSyncing: false, language: 'en', t: key => key, onIgnore: () => {}, onCategorize: () => {} }));
  assert.match(html, /data-learning-suggestion="synthetic-rule"/);
  assert.match(html, /counterparty matches/);
  assert.match(html, /Synthetic property/);
});

test('historical rule preview exposes explicit bulk selection without posting during render', () => {
  const saved = rule();
  let calls = 0;
  const html = renderToStaticMarkup(React.createElement(BankTransactionRulesEditor, {
    rules: [saved], properties: [property], cashAccounts: [account], transactions: [transaction()],
    reconciliations: [], context: context({ bankTransactionRules: [saved] }), onUpdate: () => {},
    onApplyHistoricalRule: () => { calls++; return { posted: 0, review: 0 }; }, t: key => key,
  }));
  assert.match(html, /data-historical-rule-preview="synthetic-rule"/);
  assert.match(html, /learning.selectAllPreview/);
  assert.match(html, /learning.applySelectedHistory/);
  assert.equal(calls, 0);
});


test('overlapping statements retain learned rules and ignored decisions without duplicating transactions or payments', async () => {
  const statement: SantanderStatement = { accountFingerprint: 'synthetic-statement-account', maskedReference: '0000', statementAt: '2026-09-03T12:00:00', statementBalanceMinorUnits: 10000, rejectedRows: 0, balanceCompatible: true,
    rows: [{ operationDate: '2026-09-01', valueDate: '2026-09-01', description: 'Synthetic supplier invoice 1001', amountMinorUnits: -8000, balanceMinorUnits: 10000, currency: 'EUR', source: 'statement-import', importer: 'santander-es', posted: true, externalTransactionId: 'synthetic-row-one' }] };
  const first = applySantanderStatementImport(statement, [], [], user.id, 'EUR', { EUR: 1 });
  const saved = createBankTransactionRule({ transaction: first.transactions[0], action: 'ignore', id: 'synthetic-ignore-statement' });
  const ignored = applyPermanentBankTransactionIgnores(first.transactions, [], [saved], context({ cashAccounts: first.accounts, bankTransactions: first.transactions }));
  const overlapping = { ...statement, rows: [...statement.rows, { ...statement.rows[0], operationDate: '2026-10-01', valueDate: '2026-10-01', externalTransactionId: 'synthetic-row-two', amountMinorUnits: -19900, description: 'Synthetic supplier invoice 2002' }] };
  const second = applySantanderStatementImport(overlapping, first.accounts, first.transactions, user.id, 'EUR', { EUR: 1 });
  assert.equal(second.transactions.length, 2);
  const decisions = applyPermanentBankTransactionIgnores(second.transactions, ignored, [saved], context({ cashAccounts: second.accounts }));
  assert.equal(decisions.length, 2);
  assert.equal(decisions.every(item => item.status === 'ignored'), true);
  await saveUserPortfolio(user.id, { ...structuredClone(emptyPortfolioData), cashAccounts: second.accounts, bankTransactions: second.transactions, bankTransactionRules: [saved], bankTransactionReconciliations: decisions });
  const reloaded = await loadUserPortfolio(user.id);
  const third = applySantanderStatementImport(overlapping, reloaded.cashAccounts, reloaded.bankTransactions!, user.id, 'EUR', { EUR: 1 });
  assert.equal(third.transactions.length, 2);
  assert.deepEqual(reloaded.bankTransactionRules, [saved]);
  assert.deepEqual(reloaded.bankTransactionReconciliations, decisions);
  assert.equal(reloaded.expensePayments?.length, 0);
  assert.equal(reloaded.rentPayments?.length, 0);
});

test('saved rules cannot replace a valid manually confirmed financial decision', () => {
  const tx = transaction();
  const result = categorizeBankTransaction({ transaction: tx, propertyId: property.id, category: 'MAINTENANCE', reconciliations: [], context: context() })!;
  assert.ok(result);
  const base = context({ expenseObligations: result.expenseObligations, expensePayments: result.expensePayments, bankTransactionRules: [rule({ action: 'ignore' })] });
  const view = getBankReconciliationView(tx, result.reconciliations, base);
  assert.equal(view.status, 'matched');
  assert.equal(view.learningSuggestion, undefined);
  assert.deepEqual(applyPermanentBankTransactionIgnores([tx], result.reconciliations, base.bankTransactionRules!, base), result.reconciliations);
});


test('remembered ignore suggests review while always-ignore applies a permanent decision', () => {
  const tx = transaction(); const future = transaction({ id: 'synthetic-future-ignore', amount: -120 });
  const remembered = recordBankTransactionLearningDecision({ transaction: tx, context: context(), reconciliations: [], rules: [], action: 'ignore', choice: 'remember' })!;
  const view = getBankReconciliationView(future, [], context({ bankTransactionRules: remembered.rules }));
  assert.equal(view.status, 'suggested');
  assert.equal(view.learningSuggestion?.action, 'ignore');
  assert.equal(view.learningSuggestion?.permanentIgnore, false);
  assert.deepEqual(applyPermanentBankTransactionIgnores([future], [], remembered.rules, context()), []);
  const permanent = recordBankTransactionLearningDecision({ transaction: tx, context: context(), reconciliations: [], rules: [], action: 'ignore', choice: 'always-ignore' })!;
  assert.equal(applyPermanentBankTransactionIgnores([future], [], permanent.rules, context())[0].status, 'ignored');
});
