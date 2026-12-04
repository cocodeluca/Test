import React, { useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Receipt, RefreshCw } from 'lucide-react';
import type {
  BankReconciliationTargetType,
  BankTransaction,
  BankTransactionReconciliation,
  BankTransactionClassificationRule,
  BankTransactionCategory,
  BankTransactionLearningChoice,
  CashAccount,
  PropertyExpenseCategory,
} from '../../../common/types';
import type { AppLanguage } from '../../../common/types/settings';
import { BankTransactionRulesEditor } from './BankTransactionRulesEditor';
import type { BankImportSummary } from '../../../common/utils/automaticBankReconciliation';
import { createBankTransactionRule } from '../../../common/utils/bankTransactionPatterns';
import type { BankTransactionRuleSuggestion } from '../../../common/utils/bankTransactionPatterns';
import {
  getBankReconciliationView,
  getExplicitRentPeriod,
  suggestBankTransactionMatch,
  type BankReconciliationContext,
} from '../../../common/utils/bankReconciliation';
import { deriveBankReconciliationTargets } from '../../../common/utils/bankReconciliationTargets';
import { getCashAccountDisplayName } from '../../../common/utils/cashAccounts';
import { formatCurrencyValue } from '../../../common/utils/formatting';
import {
  appBorderClass,
  appButtonMutedClass,
  appInputClass,
  appPanelInsetClass,
  appTextMutedClass,
  appTextSoftClass,
  appTextStrongClass,
} from '../styles/dashboardTheme';

interface BankTransactionsViewProps {
  importSummary?: BankImportSummary | null;
  automaticReconciliationEnabled?: boolean;
  onAutomaticReconciliationChange?: (enabled: boolean) => void;
  transactions: BankTransaction[];
  cashAccounts: CashAccount[];
  reconciliations?: BankTransactionReconciliation[];
  reconciliationContext?: BankReconciliationContext;
  selectedAccountId: string;
  onSelectedAccountIdChange: (accountId: string) => void;
  onSyncMock?: () => void;
  onConfirmMatch?: (transaction: BankTransaction, targetType: BankReconciliationTargetType, targetId: string, manualPeriodSelection?: boolean) => boolean | void;
  onConfirmRuleSuggestion?: (transaction: BankTransaction, suggestion: BankTransactionRuleSuggestion) => string | null;
  onApplyHistoricalRule?: (ruleId: string, transactionIds: string[]) => { posted: number; review: number };
  onIgnore?: (transaction: BankTransaction, choice?: BankTransactionLearningChoice) => void;
  onUnmatch?: (transaction: BankTransaction) => void;
  onCategorize?: (transaction: BankTransaction, propertyId: string, category: BankTransactionCategory, choice?: BankTransactionLearningChoice, recurring?: boolean) => void;
  rules?: BankTransactionClassificationRule[];
  onUpdateRules?: (rules: BankTransactionClassificationRule[]) => void;
  onResolveDuplicate?: (transaction: BankTransaction, candidate: BankTransaction, confirmed: boolean) => void;
  isSyncing: boolean;
  language: AppLanguage;
  t: (key: string, replacements?: Record<string, string | number>) => string;
}

const localeByLanguage: Record<AppLanguage, string> = {
  en: 'en-US',
  es: 'es-ES',
  pt: 'pt-PT',
};

const expenseCategories: PropertyExpenseCategory[] = [
  'COMMUNITY', 'PROPERTY_TAX', 'HOME_INSURANCE', 'RENT_DEFAULT_INSURANCE',
  'PROPERTY_MANAGEMENT', 'MAINTENANCE', 'ELECTRICITY', 'WATER', 'GAS',
  'UTILITIES', 'INTERNET', 'MUNICIPAL_TAX', 'SPECIAL_ASSESSMENT', 'OTHER',
];

const formatTransactionDate = (date: string, language: AppLanguage) => {
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T12:00:00` : date);
  return Number.isNaN(parsed.getTime())
    ? date
    : new Intl.DateTimeFormat(localeByLanguage[language], { dateStyle: 'medium' }).format(parsed);
};

export const BankTransactionsView: React.FC<BankTransactionsViewProps> = ({
  transactions,
  cashAccounts,
  reconciliations = [],
  reconciliationContext,
  selectedAccountId,
  onSelectedAccountIdChange,
  onSyncMock,
  onConfirmMatch,
  onConfirmRuleSuggestion,
  onApplyHistoricalRule,
  onIgnore,
  onUnmatch,
  onCategorize,
  rules = [],
  onUpdateRules,
  onResolveDuplicate,
  importSummary,
  automaticReconciliationEnabled = false,
  onAutomaticReconciliationChange,
  isSyncing,
  language,
  t,
}) => {
  const [assignment, setAssignment] = useState<{
    transaction: BankTransaction; propertyId: string; category: BankTransactionCategory;
    action: 'classify' | 'ignore'; choice: BankTransactionLearningChoice; recurring: boolean;
  } | null>(null);
  const [assignmentError, setAssignmentError] = useState('');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [confirmErrors, setConfirmErrors] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [periodSelection, setPeriodSelection] = useState<{ transaction: BankTransaction; propertyId: string; targetId: string } | null>(null);
  const rentTargets = useMemo(() => reconciliationContext
    ? deriveBankReconciliationTargets(reconciliationContext, { includeHistoricalLeasePeriods: true }).rentReceivableViews
    : [], [reconciliationContext]);
  const manualLinksFor = (transaction: BankTransaction, targetId: string) => {
    const target = rentTargets.find(item => item.id === targetId);
    if (!target || !reconciliationContext) return [];
    const linkedIds = new Set(reconciliations.filter(item => item.status === 'matched').map(item => item.paymentId));
    return reconciliationContext.rentPayments.filter(payment => payment.source === 'manual' && !linkedIds.has(payment.id) &&
      payment.propertyId === target.propertyId && payment.leaseId === target.leaseId && payment.currency === transaction.currency &&
      payment.allocations.length === 1 && payment.allocations[0].receivableId === target.id &&
      Math.abs(payment.amount - transaction.amount) <= 0.01 &&
      Math.abs(payment.allocations[0].amount - transaction.amount) <= 0.01 &&
      Math.abs(Date.parse(payment.receivedDate) - Date.parse(transaction.bookingDate)) <= 14 * 86_400_000);
  };
  const eligibleManualRentTarget = (transaction: BankTransaction, target: typeof rentTargets[number]) =>
    target.currency === transaction.currency &&
    (target.outstandingAmount + 0.01 >= transaction.amount || manualLinksFor(transaction, target.id).length === 1) &&
    (!getExplicitRentPeriod(transaction) || target.period === getExplicitRentPeriod(transaction));
  const statusCounts = useMemo(() => transactions.reduce<Record<string, number>>((counts, transaction) => {
    const status = reconciliationContext ? getBankReconciliationView(transaction, reconciliations, reconciliationContext).status : 'unmatched';
    counts[status] = (counts[status] ?? 0) + 1; return counts;
  }, {}), [transactions, reconciliations, reconciliationContext]);
  const accountsById = useMemo(
    () => new Map(cashAccounts.map((account) => [account.id, account])),
    [cashAccounts]
  );
  const visibleTransactions = useMemo(
    () => transactions
      .filter((transaction) => selectedAccountId === 'all' || transaction.cashAccountId === selectedAccountId)
      .filter(transaction => !attentionOnly || !reconciliationContext ||
        ['unmatched', 'suggested', 'duplicate-review'].includes(getBankReconciliationView(transaction, reconciliations, reconciliationContext).status))
      .filter(transaction => statusFilter === 'all' || (reconciliationContext && getBankReconciliationView(transaction, reconciliations, reconciliationContext).status === statusFilter))
      .filter(transaction => !search.trim() || `${transaction.description} ${transaction.counterparty ?? ''} ${transaction.bookingDate} ${transaction.amount}`
        .toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
      .sort((left, right) => right.bookingDate.localeCompare(left.bookingDate) || left.id.localeCompare(right.id)),
    [selectedAccountId, transactions, attentionOnly, statusFilter, search, reconciliations, reconciliationContext]
  );

  return (
    <div className="mt-6">
      {onAutomaticReconciliationChange && <label className={`block mb-3 text-sm ${appTextStrongClass}`}><input type="checkbox"
        checked={automaticReconciliationEnabled} onChange={event => onAutomaticReconciliationChange(event.target.checked)} /> {t('learning.enableAutomatic')}</label>}
      {importSummary && <div role="status" data-import-summary className={`mb-3 text-sm ${appTextStrongClass}`}>
        {(['new', 'duplicate', 'automaticallyMatched', 'ignored', 'reviewRequired'] as const).map(key => <span key={key} className="mr-4">{t('learning.summary.' + key)}: {importSummary[key]}</span>)}
      </div>}
      <label className={`block mb-3 text-sm ${appTextStrongClass}`}><input type="checkbox" checked={attentionOnly} onChange={event => setAttentionOnly(event.target.checked)} /> {t('learning.attentionOnly')}</label>
      <label className={`mb-3 block text-sm ${appTextStrongClass}`}>{t('learning.searchTransactions')}
        <input type="search" value={search} onChange={event => setSearch(event.target.value)} className={`ml-2 ${appInputClass}`} />
      </label>
      <div className={`mb-3 flex flex-wrap gap-3 text-xs ${appTextStrongClass}`} data-reconciliation-counters>
        <span>{t('learning.totalTransactions')}: {transactions.length}</span>
        <span>{t('learning.visibleTransactions')}: {visibleTransactions.length}</span>
        {Object.entries(statusCounts).map(([status, count]) => <span key={status}>{t(`cashAccounts.reconciliationStatus.${status}`)}: {count}</span>)}
        <label>{t('cashAccounts.transactionState')} <select className={appInputClass} value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
          <option value="all">{t('cashAccounts.transactionAllAccounts')}</option>{Object.keys(statusCounts).map(status => <option key={status} value={status}>{t(`cashAccounts.reconciliationStatus.${status}`)}</option>)}
        </select></label>
      </div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className={`text-xl font-semibold ${appTextStrongClass}`}>{t('cashAccounts.transactionsTitle')}</h2>
          <p className={`mt-2 max-w-2xl text-sm leading-6 ${appTextMutedClass}`}>{t('cashAccounts.transactionsDescription')}</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          {onUpdateRules && <a href="#transaction-rules" onClick={() => document.getElementById('transaction-rules')?.setAttribute('open', '')}
            className={`inline-flex items-center rounded-xl px-4 py-2.5 text-sm font-semibold ${appButtonMutedClass} ${appTextStrongClass}`}>{t('learning.rules')}</a>}
          {cashAccounts.length > 1 ? (
            <label className={`text-xs font-semibold uppercase tracking-[0.14em] ${appTextSoftClass}`}>
              {t('cashAccounts.transactionAccount')}
              <select
                aria-label={t('cashAccounts.transactionAccount')}
                value={selectedAccountId}
                onChange={(event) => onSelectedAccountIdChange(event.target.value)}
                className={`mt-2 min-w-48 ${appInputClass}`}
              >
                <option value="all">{t('cashAccounts.transactionAllAccounts')}</option>
                {cashAccounts.map((account) => (
                  <option key={account.id} value={account.id}>{getCashAccountDisplayName(account)}</option>
                ))}
              </select>
            </label>
          ) : null}
          {onSyncMock ? (
            <button
              type="button"
              disabled={isSyncing}
              onClick={onSyncMock}
              className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 ${appButtonMutedClass} ${appTextStrongClass}`}
            >
              <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
              {isSyncing ? t('cashAccounts.transactionSyncing') : t('cashAccounts.transactionSyncMock')}
            </button>
          ) : null}
        </div>
      </div>

      {visibleTransactions.length === 0 ? (
        <div className={`mt-6 rounded-[28px] border border-dashed p-10 text-center ${appBorderClass}`}>
          <Receipt className="mx-auto h-10 w-10 text-cyan-600 dark:text-cyan-300" />
          <h3 className={`mt-5 text-[1.5rem] font-semibold ${appTextStrongClass}`}>{t('cashAccounts.transactionEmptyTitle')}</h3>
          <p className={`mx-auto mt-3 max-w-xl text-sm leading-6 ${appTextMutedClass}`}>{t('cashAccounts.transactionEmptyBody')}</p>
        </div>
      ) : (
        <div className={`mt-6 overflow-x-auto rounded-[24px] ${appPanelInsetClass}`}>
          <table className="min-w-full border-collapse text-left">
            <thead>
              <tr className={`border-b ${appBorderClass}`}>
                {[
                  t('cashAccounts.transactionDate'),
                  t('cashAccounts.transactionAccount'),
                  t('cashAccounts.transactionDescription'),
                  t('cashAccounts.transactionAmount'),
                  t('cashAccounts.transactionCurrency'),
                  t('cashAccounts.transactionState'),
                  t('cashAccounts.reconciliation'),
                ].map((label) => (
                  <th key={label} scope="col" className={`whitespace-nowrap px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.14em] ${appTextSoftClass}`}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleTransactions.map((transaction) => {
                const account = accountsById.get(transaction.cashAccountId);
                const isInflow = transaction.amount > 0;
                const isOutflow = transaction.amount < 0;
                const direction = isInflow ? 'inflow' : isOutflow ? 'outflow' : 'neutral';
                const amountPrefix = isInflow ? '+' : isOutflow ? '\u2212' : '';
                const transactionState = transaction.lifecycleStatus === 'removed'
                  ? 'removed'
                  : transaction.lifecycleStatus === 'reversed'
                    ? 'reversed'
                    : transaction.lifecycleStatus === 'reversal'
                      ? 'reversal'
                      : transaction.pending ? 'pending' : 'posted';
                const transactionStateClass = transactionState === 'pending'
                  ? 'border-amber-300/70 bg-amber-50/80 text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300'
                  : transactionState === 'posted'
                    ? 'border-emerald-300/70 bg-emerald-50/80 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300'
                    : 'border-slate-300/80 bg-white/80 text-slate-700 dark:border-slate-700 dark:bg-slate-950/50 dark:text-slate-300';
                const reconciliation = reconciliationContext
                  ? getBankReconciliationView(transaction, reconciliations, reconciliationContext)
                  : null;
                const ruleRentMatch = reconciliation?.learningSuggestion?.category === 'RENT' && reconciliationContext
                  ? suggestBankTransactionMatch(transaction, reconciliationContext, reconciliations) : null;
                const matchedObligation = reconciliation?.reconciliation?.targetType === 'expense-obligation'
                  ? reconciliationContext?.expenseObligations.find((item) => item.id === reconciliation.reconciliation?.targetId)
                  : null;
                const suggestedObligation = reconciliation?.suggestion?.targetType === 'expense-obligation'
                  ? reconciliationContext?.expenseObligations.find((item) => item.id === reconciliation.suggestion?.targetId)
                  : null;
                const matchedReceivable = reconciliation?.reconciliation?.targetType === 'rent-receivable'
                  ? reconciliationContext?.rentReceivables.find(item => item.id === reconciliation.reconciliation?.targetId)
                  : null;
                const matchedRentReceived = matchedReceivable ? reconciliationContext?.rentPayments.reduce((total, payment) =>
                  total + payment.allocations.filter(allocation => allocation.receivableId === matchedReceivable.id).reduce((sum, allocation) => sum + allocation.amount, 0), 0) ?? 0 : 0;
                const matchedRentOutstanding = matchedReceivable ? Math.max(0, matchedReceivable.expectedAmount - matchedRentReceived) : 0;
                const openAssignment = () => setAssignment({
                  transaction, action: 'classify', choice: 'once',
                  recurring: reconciliation?.reconciliation?.classification?.recurring ?? reconciliation?.learningSuggestion?.recurring ?? false,
                  propertyId: reconciliation?.reconciliation?.classification?.propertyId ?? reconciliation?.learningSuggestion?.propertyId ?? matchedObligation?.propertyId ?? reconciliation?.suggestion?.propertyId ?? '',
                  category: transaction.amount > 0 ? 'RENT' : reconciliation?.reconciliation?.classification?.category ?? reconciliation?.learningSuggestion?.category ?? reconciliation?.reconciliation?.expenseCategory ?? matchedObligation?.category ?? reconciliation?.suggestion?.expenseCategory ?? suggestedObligation?.category ??
                    (expenseCategories.includes(reconciliation?.suggestion?.targetLabel as PropertyExpenseCategory)
                      ? reconciliation!.suggestion!.targetLabel as PropertyExpenseCategory : 'OTHER'),
                });
                return (
                  <tr
                    key={transaction.id}
                    data-bank-transaction-id={transaction.id}
                    data-direction={direction}
                    data-state={transactionState}
                    className={`border-b last:border-b-0 ${appBorderClass}`}
                  >
                <td className={`whitespace-nowrap px-3 py-2 text-sm ${appTextStrongClass}`}>{formatTransactionDate(transaction.bookingDate, language)}</td>
                    <td className={`whitespace-nowrap px-3 py-2 text-sm font-medium ${appTextStrongClass}`}>{account ? getCashAccountDisplayName(account) : t('cashAccounts.transactionUnknownAccount')}</td>
                    <td className="min-w-56 px-3 py-2">
                      <p className={`text-sm font-medium ${appTextStrongClass}`}>{transaction.counterparty || transaction.description}</p>
                      <details className={`mt-1 text-xs ${appTextMutedClass}`}><summary className="cursor-pointer">{t('cashAccounts.transactionDescription')}</summary><p className="mt-1 break-words">{transaction.description}</p></details>
                    </td>
                    <td
                      data-raw-amount={transaction.amount}
                      className={`whitespace-nowrap px-4 py-4 text-sm font-semibold ${isInflow ? 'text-emerald-600 dark:text-emerald-300' : isOutflow ? 'text-rose-600 dark:text-rose-300' : appTextStrongClass}`}
                    >
                      <span className="inline-flex items-center gap-1">
                        {isInflow ? <ArrowDownLeft className="h-4 w-4" /> : isOutflow ? <ArrowUpRight className="h-4 w-4" /> : null}
                        {amountPrefix}{formatCurrencyValue(Math.abs(transaction.amount), transaction.currency)}
                      </span>
                    </td>
                    <td className={`whitespace-nowrap px-4 py-4 text-sm ${appTextMutedClass}`}>{transaction.currency}</td>
                    <td className="whitespace-nowrap px-4 py-4">
                      <span className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${transactionStateClass}`}>
                        {t(`cashAccounts.transactionLifecycle.${transactionState}`)}
                      </span>
                    </td>
                    <td className="min-w-72 px-4 py-4">
                      {reconciliation ? (
                        <div data-reconciliation-status={reconciliation.status}>
                          {reconciliation.reconciliation?.automation && <p data-automatic-rule={reconciliation.reconciliation.automation.ruleId} className={`mt-2 text-xs ${appTextMutedClass}`}>
                            {t('learning.automaticReason')}: {reconciliation.reconciliation.automation.reason}
                          </p>}
                          <span className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${reconciliation.status === 'matched' ? 'border-emerald-300/70 bg-emerald-50/80 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300' : reconciliation.status === 'suggested' ? 'border-cyan-300/70 bg-cyan-50/80 text-cyan-700 dark:border-cyan-500/25 dark:bg-cyan-500/10 dark:text-cyan-300' : 'border-slate-300/80 bg-white/80 text-slate-700 dark:border-slate-700 dark:bg-slate-950/50 dark:text-slate-300'}`}>
                            {t(`cashAccounts.reconciliationStatus.${reconciliation.status}`)}
                          </span>
                          {reconciliation.duplicateCandidates?.map((candidate) => (
                            <div key={candidate.id} className="mt-2 rounded-lg border border-amber-300/70 p-2 text-xs" data-duplicate-candidate={candidate.id}>
                              <p>{t('cashAccounts.transactionDescription')}: {candidate.description} · {candidate.bookingDate} · {formatCurrencyValue(Math.abs(candidate.amount), candidate.currency)}</p>
                              {onResolveDuplicate ? <div className="mt-2 flex gap-2">
                                <button type="button" onClick={() => onResolveDuplicate(transaction, candidate, true)} className="rounded-lg bg-amber-600 px-2 py-1 text-white">{t('cashAccounts.duplicateConfirm')}</button>
                                <button type="button" onClick={() => onResolveDuplicate(transaction, candidate, false)} className={`rounded-lg px-2 py-1 ${appButtonMutedClass}`}>{t('cashAccounts.duplicateReject')}</button>
                              </div> : null}
                            </div>
                          ))}
                          {reconciliation.suggestion ? (
                            <div className="mt-3">
                              <p className={`text-sm font-medium ${appTextStrongClass}`}>
                                {t(`cashAccounts.reconciliationTarget.${reconciliation.suggestion.targetType}`)}: {reconciliation.suggestion.propertyName} · {reconciliation.suggestion.expenseCategory
                                  ? t(`cashAccounts.expenseCategory.${reconciliation.suggestion.expenseCategory}`)
                                  : suggestedObligation
                                  ? t(`cashAccounts.expenseCategory.${suggestedObligation.category}`)
                                  : expenseCategories.includes(reconciliation.suggestion.targetLabel as PropertyExpenseCategory)
                                    ? t(`cashAccounts.expenseCategory.${reconciliation.suggestion.targetLabel}`)
                                    : reconciliation.suggestion.targetLabel}
                              </p>
                              <p className={`mt-1 text-xs ${appTextMutedClass}`} data-reconciliation-obligation-details>
                                {reconciliation.suggestion.period
                                  ? `${t('cashAccounts.reconciliationPeriod')}: ${reconciliation.suggestion.period} · `
                                  : ''}
                                {t('cashAccounts.reconciliationDueDate')}: {formatTransactionDate(reconciliation.suggestion.dueDate, language)}
                              </p>
                              <p className={`mt-1 text-xs ${appTextMutedClass}`} data-reconciliation-amount-details>
                                {t('cashAccounts.reconciliationExpectedAmount')}: {formatCurrencyValue(reconciliation.suggestion.expectedAmount, reconciliation.suggestion.currency)} ·{' '}
                                {t(transaction.amount > 0 ? 'cashAccounts.reconciliationReceivedAmount' : 'cashAccounts.reconciliationTransactionAmount')}: {formatCurrencyValue(reconciliation.suggestion.transactionAmount, reconciliation.suggestion.currency)} ·{' '}
                                {t('cashAccounts.reconciliationOutstanding')}: {formatCurrencyValue(reconciliation.suggestion.outstandingAmount, reconciliation.suggestion.currency)}
                              </p>
                              {Math.abs(reconciliation.suggestion.expectedAmount - reconciliation.suggestion.transactionAmount) > 0.01 && <p className={`mt-1 text-xs ${appTextStrongClass}`} data-reconciliation-variance>
                                {t('cashAccounts.reconciliationVariance')}: {formatCurrencyValue(Math.abs(reconciliation.suggestion.expectedAmount - reconciliation.suggestion.transactionAmount), reconciliation.suggestion.currency)}
                              </p>}
                              <p className={`mt-1 text-xs ${appTextMutedClass}`}>
                                {reconciliation.suggestion.reasons.map((reason) =>
                                  reason === 'date-proximity'
                                    ? `${t(`cashAccounts.reconciliationReason.${reason}`)} (${reconciliation.suggestion!.dateDistanceDays} ${t('cashAccounts.reconciliationDays')})`
                                    : t(`cashAccounts.reconciliationReason.${reason}`)
                                ).join(' · ')}
                              </p>
                            </div>
                          ) : null}
                          {reconciliation.status === 'matched' && (matchedObligation || matchedReceivable) ? (
                            <p className={`mt-3 text-sm ${appTextStrongClass}`}>
                              {reconciliationContext?.properties.find((item) => item.id === (matchedObligation?.propertyId ?? matchedReceivable?.propertyId))?.name ?? ''} · {matchedObligation ? t(`cashAccounts.expenseCategory.${reconciliation.reconciliation?.expenseCategory ?? matchedObligation.category}`) : t('learning.rent')}
                            </p>
                          ) : null}
                          {matchedReceivable && reconciliation.status === 'matched' && <p className={`mt-1 text-xs ${appTextMutedClass}`} data-matched-rent-details>
                            {t('cashAccounts.reconciliationPeriod')}: {matchedReceivable.period} · {t('cashAccounts.reconciliationExpectedAmount')}: {formatCurrencyValue(matchedReceivable.expectedAmount, matchedReceivable.currency)} · {t('cashAccounts.reconciliationReceivedAmount')}: {formatCurrencyValue(matchedRentReceived, matchedReceivable.currency)} · {t('cashAccounts.reconciliationOutstanding')}: {formatCurrencyValue(matchedRentOutstanding, matchedReceivable.currency)}
                          </p>}
                          {(reconciliation.status === 'unmatched' || reconciliation.status === 'suggested') && onIgnore ? (
                            <div className="mt-3 flex flex-wrap gap-2">
                              {reconciliation.suggestion && onConfirmMatch ? (
                                <button
                                  type="button"
                                  onClick={() => onConfirmMatch(transaction, reconciliation.suggestion!.targetType, reconciliation.suggestion!.targetId)}
                                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700"
                                >
                                  {t('cashAccounts.reconciliationConfirm')} · {t(reconciliation.suggestion.existingPaymentId ? 'learning.linkExistingPayment' : 'learning.createBankPayment')}
                                </button>
                              ) : null}
                              {transaction.amount > 0 && onConfirmMatch && rentTargets.some(target => eligibleManualRentTarget(transaction, target)) ?
                                <button type="button" onClick={() => setPeriodSelection({ transaction, propertyId: '', targetId: '' })}
                                  className={`rounded-lg px-3 py-1.5 text-xs ${appButtonMutedClass} ${appTextStrongClass}`}>
                                  {t('learning.selectRentPeriod')}
                                </button> : null}
                              {reconciliation.learningSuggestion?.action === 'classify' && onConfirmRuleSuggestion && (() => {
                                const ruleSuggestion = reconciliation.learningSuggestion!;
                                const supported = transaction.amount < 0
                                  ? Boolean(ruleSuggestion.category && !['RENT', 'OTHER_INCOME'].includes(ruleSuggestion.category))
                                  : transaction.amount > 0 && ruleSuggestion.category === 'RENT' &&
                                    ruleRentMatch?.targetType === 'rent-receivable' && ruleRentMatch.propertyId === ruleSuggestion.propertyId;
                                return <>
                                  <button type="button" disabled={!supported || transaction.pending || transactionState !== 'posted'}
                                    onClick={() => {
                                      const error = onConfirmRuleSuggestion(transaction, ruleSuggestion);
                                      setConfirmErrors(current => ({ ...current, [transaction.id]: error ?? '' }));
                                    }}
                                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
                                    {t('cashAccounts.reconciliationConfirm')}
                                    {ruleRentMatch?.targetType === 'rent-receivable' && ` · ${t(ruleRentMatch.existingPaymentId ? 'learning.linkExistingPayment' : 'learning.createBankPayment')}`}
                                  </button>
                                  {!supported && <span className={`self-center text-xs ${appTextMutedClass}`}>{t('learning.cannotConfirmRule')}</span>}
                                  {confirmErrors[transaction.id] && <span role="alert" className="self-center text-xs text-amber-700">{confirmErrors[transaction.id]}</span>}
                                </>;
                              })()}
                              {transaction.amount !== 0 && !transaction.pending && transactionState === 'posted' && onCategorize ? (
                                <button type="button" onClick={openAssignment}
                                  className={`rounded-lg px-3 py-1.5 text-xs ${appButtonMutedClass} ${appTextStrongClass}`}>
                                  {t(reconciliation.status === 'suggested' ? 'cashAccounts.reconciliationChange' : 'cashAccounts.reconciliationCategorize')}
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => { setAssignmentError(''); setAssignment({ transaction, propertyId: '', category: 'OTHER', action: 'ignore', choice: 'once', recurring: false }); }}
                                className={`rounded-lg px-3 py-1.5 text-xs ${appButtonMutedClass} ${appTextStrongClass}`}
                              >
                                {t('cashAccounts.reconciliationIgnore')}
                              </button>
                            </div>
                          ) : null}
                          {reconciliation.learningSuggestion && <div data-learning-suggestion={reconciliation.learningSuggestion.ruleId} className="mt-2 text-sm">
                            <p>{t('learning.suggestedByRule', { name: reconciliation.learningSuggestion.ruleName })}</p>
                            {reconciliation.learningSuggestion.action === 'classify' && <p>{reconciliationContext?.properties.find(item => item.id === reconciliation.learningSuggestion?.propertyId)?.name} · {reconciliation.learningSuggestion.category}</p>}
                            <details className="mt-1 text-xs"><summary className="cursor-pointer underline">{t('learning.ruleDetails')}</summary><p className="mt-1">{reconciliation.learningSuggestion.explanation}</p></details>
                          </div>}
                          {Boolean(reconciliation.conflictingRuleIds?.length) && <p role="alert" className="mt-2 text-sm text-amber-600">{t('learning.conflict')}</p>}
                          {reconciliation.reconciliation?.classification && <p className="mt-2 text-sm">{reconciliationContext?.properties.find(item => item.id === reconciliation.reconciliation?.classification?.propertyId)?.name} · {reconciliation.reconciliation.classification.category}</p>}
                          {(reconciliation.status === 'matched' || (reconciliation.status === 'ignored' && reconciliation.reconciliation?.ignoredByRuleId)) && (onUnmatch || (matchedObligation && onCategorize)) ? (
                            <div className="mt-3 flex gap-2">{matchedObligation && onCategorize ? <button type="button" onClick={openAssignment}
                              className={`rounded-lg px-3 py-1.5 text-xs ${appButtonMutedClass} ${appTextStrongClass}`}>
                              {t('cashAccounts.reconciliationChange')}
                            </button> : null}{onUnmatch ? <button
                              type="button"
                              onClick={() => onUnmatch(transaction)}
                              className={`rounded-lg px-3 py-1.5 text-xs ${appButtonMutedClass} ${appTextStrongClass}`}
                            >
                              {t('cashAccounts.reconciliationUnmatch')}
                            </button> : null}</div>
                          ) : null}
                        </div>
                      ) : (
                        <span className={`text-sm ${appTextMutedClass}`}>{t('cashAccounts.reconciliationStatus.unmatched')}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {onUpdateRules && reconciliationContext && <BankTransactionRulesEditor rules={rules} properties={reconciliationContext.properties} cashAccounts={cashAccounts}
        transactions={transactions} reconciliations={reconciliations} context={reconciliationContext} onUpdate={onUpdateRules}
        onApplyHistoricalRule={onApplyHistoricalRule} t={t} />}
      {periodSelection && reconciliationContext && <div role="dialog" aria-modal="true" aria-label={t('learning.selectRentPeriod')}
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
        <div className={`w-full max-w-md rounded-2xl p-5 ${appPanelInsetClass}`}>
          <h3 className={`text-lg font-semibold ${appTextStrongClass}`}>{t('learning.selectRentPeriod')}</h3>
          <p className={`mt-2 text-sm ${appTextStrongClass}`}>{periodSelection.transaction.description} · {formatCurrencyValue(periodSelection.transaction.amount, periodSelection.transaction.currency)}</p>
          <label className={`mt-4 block text-sm ${appTextStrongClass}`}>{t('properties.selectProperty')}
            <select className={`mt-1 w-full ${appInputClass}`} value={periodSelection.propertyId} onChange={event => setPeriodSelection({ ...periodSelection, propertyId: event.target.value, targetId: '' })}>
              <option value="">{t('properties.selectProperty')}</option>
              {[...new Set(rentTargets.filter(target => eligibleManualRentTarget(periodSelection.transaction, target)).map(target => target.propertyId))]
                .map(id => reconciliationContext.properties.find(item => item.id === id)).filter((property): property is NonNullable<typeof property> => Boolean(property))
                .map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
            </select>
          </label>
          <label className={`mt-4 block text-sm ${appTextStrongClass}`}>{t('cashAccounts.reconciliationPeriod')}
            <select className={`mt-1 w-full ${appInputClass}`} value={periodSelection.targetId} onChange={event => setPeriodSelection({ ...periodSelection, targetId: event.target.value })}>
              <option value="">{t('learning.selectRentPeriod')}</option>
              {rentTargets.filter(target => target.propertyId === periodSelection.propertyId &&
                (target.status === 'PAID' || eligibleManualRentTarget(periodSelection.transaction, target)))
                .map(target => <option key={target.id} value={target.status === 'PAID' ? '' : target.id} disabled={target.status === 'PAID'}>
                  {target.period} · {target.status === 'PAID' ? t('rentCollectionUi.paid') : `${formatCurrencyValue(target.outstandingAmount, target.currency)} ${t('rentCollectionUi.outstanding')}`}
                </option>)}
            </select>
          </label>
          {periodSelection.targetId && <p className={`mt-2 text-sm font-semibold ${appTextStrongClass}`}>
            {t(manualLinksFor(periodSelection.transaction, periodSelection.targetId).length === 1 ? 'learning.linkExistingPayment' : 'learning.createBankPayment')}
          </p>}
          <p className={`mt-2 text-xs ${appTextMutedClass}`}>{t('learning.manualPeriodReview')}</p>
          {confirmErrors[periodSelection.transaction.id] && <p role="alert" className="mt-2 text-sm text-amber-700">{confirmErrors[periodSelection.transaction.id]}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => setPeriodSelection(null)} className={`rounded-lg px-3 py-2 text-sm ${appButtonMutedClass}`}>{t('cashAccounts.reconciliationCancel')}</button>
            <button type="button" disabled={!periodSelection.targetId} onClick={() => {
              const success = onConfirmMatch?.(periodSelection.transaction, 'rent-receivable', periodSelection.targetId, true);
              if (success !== false) setPeriodSelection(null);
              else setConfirmErrors(current => ({ ...current, [periodSelection.transaction.id]: t('learning.cannotConfirmRule') }));
            }} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{t('cashAccounts.reconciliationConfirm')}</button>
          </div>
        </div>
      </div>}
      {assignment && reconciliationContext ? (
        <div role="dialog" aria-modal="true" aria-label={t('cashAccounts.assignExpense')}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className={`w-full max-w-md rounded-2xl p-5 ${appPanelInsetClass}`}>
            <h3 className={`text-lg font-semibold ${appTextStrongClass}`}>{t(assignment.action === 'ignore' ? 'cashAccounts.reconciliationIgnore' : 'learning.classify')}</h3>
            <p className={`mt-3 text-sm ${appTextMutedClass}`}>{formatTransactionDate(assignment.transaction.bookingDate, language)} · {formatCurrencyValue(Math.abs(assignment.transaction.amount), assignment.transaction.currency)}</p>
            <p className={`mt-1 text-sm ${appTextStrongClass}`}>{assignment.transaction.description}</p>
            {assignment.action === 'classify' && <>
            <label className={`mt-4 block text-sm ${appTextStrongClass}`}>{t('cashAccounts.expenseProperty')}
              <select className={`mt-1 w-full ${appInputClass}`} value={assignment.propertyId}
                onChange={(event) => setAssignment({ ...assignment, propertyId: event.target.value })}>
                <option value="">{t('cashAccounts.selectProperty')}</option>
                {reconciliationContext.properties.map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}
              </select>
            </label>
            <label className={`mt-3 block text-sm ${appTextStrongClass}`}>{t('cashAccounts.expenseCategoryLabel')}
              <select className={`mt-1 w-full ${appInputClass}`} value={assignment.category}
                onChange={(event) => setAssignment({ ...assignment, category: event.target.value as BankTransactionCategory })}>
                {(assignment.transaction.amount > 0 ? ['RENT', 'OTHER_INCOME'] as BankTransactionCategory[] : expenseCategories).map((category) => <option key={category} value={category}>{category === 'RENT' ? t('learning.rent') : category === 'OTHER_INCOME' ? t('learning.otherIncome') : t(`cashAccounts.expenseCategory.${category}`)}</option>)}
              </select>
            </label>
            <label className="mt-3 block text-sm"><input type="checkbox" checked={assignment.recurring} onChange={event => setAssignment({ ...assignment, recurring: event.target.checked })} /> {t('learning.recurring')}</label>
            </>}
            <label className="mt-3 block text-sm">{t('learning.apply')}
              <select className={`mt-1 w-full ${appInputClass}`} value={assignment.choice} onChange={event => setAssignment({ ...assignment, choice: event.target.value as BankTransactionLearningChoice })}>
                <option value="once">{t('learning.once')}</option>
                {onUpdateRules && <option value="remember">{t('learning.remember')}</option>}
                {onUpdateRules && assignment.action === 'ignore' && <option value="always-ignore">{t('learning.alwaysIgnore')}</option>}
              </select>
            </label>
            {assignmentError && <p role="alert" className="mt-2 text-sm">{assignmentError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setAssignment(null)} className={`rounded-lg px-3 py-2 text-sm ${appButtonMutedClass} ${appTextStrongClass}`}>{t('cashAccounts.reconciliationCancel')}</button>
              <button type="button" disabled={assignment.action === 'classify' && !assignment.propertyId} onClick={() => {
                try {
                  if (assignment.choice !== 'once') createBankTransactionRule({ transaction: assignment.transaction, action: assignment.action, propertyId: assignment.propertyId, category: assignment.category, recurring: assignment.recurring });
                  if (assignment.action === 'ignore') onIgnore?.(assignment.transaction, assignment.choice);
                  else onCategorize?.(assignment.transaction, assignment.propertyId, assignment.category, assignment.choice, assignment.recurring);
                  setAssignment(null); setAssignmentError('');
                } catch (error) { setAssignmentError(error instanceof Error ? error.message : String(error)); }
              }} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{t('cashAccounts.reconciliationConfirm')}</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
