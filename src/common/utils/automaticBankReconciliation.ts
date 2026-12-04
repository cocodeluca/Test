import type { BankTransaction, BankTransactionClassificationRule, BankTransactionReconciliation, PropertyExpenseCategory } from '../types';
import type { AppSettings } from '../types/settings';
import { isCashAccountIncludedInPortfolio } from './cashAccounts';
import { deriveBankReconciliationTargets } from './bankReconciliationTargets';
import { matchBankTransactionRules } from './bankTransactionPatterns';
import { applyPermanentBankTransactionIgnores, categorizeBankTransaction, confirmBankTransactionMatch,
  getBankReconciliationView, suggestBankTransactionMatch, type BankReconciliationContext } from './bankReconciliation';

export interface BankImportSummary {
  new: number; duplicate: number; automaticallyMatched: number; ignored: number; reviewRequired: number;
}

/** Fail closed on inconsistent canonical records before writing any automatic payment. */
const consistent = (context: BankReconciliationContext, reconciliations: BankTransactionReconciliation[]) => {
  const unique = (items: { id: string }[]) => new Set(items.map(item => item.id)).size === items.length;
  if (![context.properties, context.rentPayments, context.expensePayments, context.rentReceivables,
    context.expenseObligations, context.bankTransactions ?? []].every(unique) ||
    new Set(reconciliations.map(item => item.bankTransactionId)).size !== reconciliations.length) return false;
  const targets = deriveBankReconciliationTargets(context);
  for (const [payments, obligations, key] of [
    [context.expensePayments, targets.expenseObligations, 'obligationId'],
    [context.rentPayments, targets.rentReceivables, 'receivableId'],
  ] as const) {
    const totals = new Map<string, number>();
    for (const payment of payments) {
      if (!Number.isFinite(payment.amount) || payment.amount <= 0 || !payment.allocations.length ||
        Math.abs(payment.allocations.reduce((sum, allocation) => sum + allocation.amount, 0) - payment.amount) > 0.01) return false;
      const allocated = new Set<string>();
      for (const allocation of payment.allocations) {
        const id = (allocation as unknown as Record<string, string>)[key];
        const target = obligations.find(item => item.id === id);
        if (!target || allocated.has(id) || !Number.isFinite(allocation.amount) || allocation.amount <= 0 ||
          target.propertyId !== payment.propertyId || target.currency !== payment.currency ||
          ('leaseId' in target && 'leaseId' in payment && target.leaseId !== payment.leaseId)) return false;
        allocated.add(id);
        totals.set(id, (totals.get(id) ?? 0) + allocation.amount);
      }
    }
    if (obligations.some(item => !Number.isFinite(item.expectedAmount) || item.expectedAmount < 0 ||
      (totals.get(item.id) ?? 0) > item.expectedAmount + 0.01)) return false;
  }
  const linked = new Set<string>();
  for (const item of reconciliations.filter(item => item.status === 'matched')) {
    const tx = context.bankTransactions?.find(tx => tx.id === item.bankTransactionId);
    const payment = item.targetType === 'expense-obligation' ? context.expensePayments.find(payment => payment.id === item.paymentId)
      : context.rentPayments.find(payment => payment.id === item.paymentId);
    if (!tx || !item.paymentId || linked.has(item.paymentId) ||
      !payment || payment.allocations.length !== 1 ||
      !payment.allocations.some(allocation => ('obligationId' in allocation ? allocation.obligationId : allocation.receivableId) === item.targetId) ||
      getBankReconciliationView(tx, reconciliations, context).status !== 'matched') return false;
    linked.add(item.paymentId);
  }
  return true;
};

export const automaticallyReconcileBankTransactions = (args: {
  transactions: BankTransaction[]; previousTransactions: BankTransaction[];
  reconciliations: BankTransactionReconciliation[]; rules: BankTransactionClassificationRule[];
  context: BankReconciliationContext; settings: Pick<AppSettings, 'automaticReconciliationEnabled' | 'automaticReconciliationEnabledAt'>;
  timestamp?: string;
}) => {
  const timestamp = args.timestamp ?? new Date().toISOString();
  let context = { ...args.context, bankTransactions: args.transactions, bankTransactionRules: args.rules };
  let reconciliations = applyPermanentBankTransactionIgnores(args.transactions, args.reconciliations, args.rules, context);
  const previousIds = new Set(args.previousTransactions.map(tx => tx.id));
  const summary: BankImportSummary = { new: 0, duplicate: 0, automaticallyMatched: 0, ignored: 0, reviewRequired: 0 };
  for (const transaction of args.transactions) {
    if (previousIds.has(transaction.id)) { summary.duplicate++; continue; }
    summary.new++;
    const prior = reconciliations.find(item => item.bankTransactionId === transaction.id);
    if (prior?.status === 'ignored') { summary.ignored++; continue; }
    const review = () => { summary.reviewRequired++; };
    // Every saved decision, including a reversal or one-off classification, is authoritative.
    if (prior) { if (prior.status !== 'matched') review(); continue; }
    if (args.settings.automaticReconciliationEnabled !== true || !consistent(context, reconciliations)) { review(); continue; }
    const paymentId = `bank-payment:${encodeURIComponent(transaction.id)}`;
    if ([...context.expensePayments, ...context.rentPayments].some(item => item.id === paymentId) ||
      context.expenseObligations.some(item => item.id === `bank-expense:${encodeURIComponent(transaction.id)}`)) { review(); continue; }
    const account = context.cashAccounts?.find(item => item.id === transaction.cashAccountId);
    if (!account || !isCashAccountIncludedInPortfolio(account) || transaction.pending || !Number.isFinite(transaction.amount) ||
      transaction.amount === 0 || transaction.reversedByBankTransactionId ||
      (transaction.lifecycleStatus && transaction.lifecycleStatus !== 'active')) { review(); continue; }
    const view = getBankReconciliationView(transaction, reconciliations, context);
    const matching = args.rules.filter(rule => matchBankTransactionRules(transaction, [rule]).suggestion);
    const outcomes = new Set(matching.map(rule => [rule.action, rule.propertyId, rule.category, rule.recurring].join('|')));
    const learned = matchBankTransactionRules(transaction, args.rules).suggestion;
    const rule = matching.find(rule => rule.id === learned?.ruleId);
    if (view.status === 'duplicate-review' || view.status === 'duplicate' || outcomes.size !== 1 ||
      !rule || rule.action !== 'classify' || !rule.automaticPostingApprovedAt || !rule.propertyId || !rule.category ||
      !context.properties.some(item => item.id === rule.propertyId)) { review(); continue; }
    const approved = Date.parse(rule.automaticPostingApprovedAt);
    const enabled = Date.parse(args.settings.automaticReconciliationEnabledAt ?? '');
    const booked = Date.parse(`${transaction.bookingDate}T00:00:00Z`);
    // Only current/future civil dates are covered unless this rule explicitly approves history.
    if (!Number.isFinite(approved) || !Number.isFinite(enabled) || !Number.isFinite(booked) ||
      (!rule.historicalPostingApproved && transaction.bookingDate < new Date(Math.max(approved, enabled)).toISOString().slice(0, 10))) { review(); continue; }
    let result: ReturnType<typeof categorizeBankTransaction> = null;
    if (transaction.amount < 0) {
      const targets = deriveBankReconciliationTargets(context);
      const relevant = targets.expenseObligations.filter(item => item.propertyId === rule.propertyId &&
        (item.category === rule.category || (item.category === 'UTILITIES' && ['ELECTRICITY', 'WATER', 'GAS'].includes(rule.category!))) &&
        item.currency === transaction.currency && Math.abs(Date.parse(item.dueDate) - booked) <= 14 * 86_400_000);
      // The manual classification path permits a one-off fallback; automation must not do so for an ambiguous/paid bill.
      if (relevant.length > 1) { review(); continue; }
      result = categorizeBankTransaction({ transaction, propertyId: rule.propertyId,
        category: rule.category as PropertyExpenseCategory, reconciliations, context, timestamp });
      if (relevant.length === 1 && result?.reconciliations.find(item => item.bankTransactionId === transaction.id)?.targetId !== relevant[0].id) result = null;
      // An unlinked manual payment for this property/date/amount must be reviewed before creating another payment.
      if (result?.reconciliations.find(item => item.bankTransactionId === transaction.id)?.paymentLinkType !== 'linked-manual' &&
        context.expensePayments.some(payment => payment.source === 'manual' && payment.propertyId === rule.propertyId &&
          payment.currency === transaction.currency && Math.abs(payment.amount - Math.abs(transaction.amount)) <= 0.01 &&
          Math.abs(Date.parse(payment.paidDate) - booked) <= 14 * 86_400_000)) result = null;
    } else if (rule.category === 'RENT') {
      const suggestion = suggestBankTransactionMatch(transaction, context, reconciliations);
      if (suggestion?.propertyId === rule.propertyId && suggestion.targetType === 'rent-receivable') {
        result = confirmBankTransactionMatch({ transaction, targetId: suggestion.targetId,
          targetType: suggestion.targetType, reconciliations, context, timestamp });
      }
    }
    if (!result || !consistent({ ...context, ...result }, result.reconciliations)) { review(); continue; }
    reconciliations = result.reconciliations.map(item => item.bankTransactionId !== transaction.id ? item : {
      ...item, automation: { ruleId: rule.id, ruleName: rule.name, reason: learned!.explanation, postedAt: timestamp },
      auditHistory: [...(item.auditHistory ?? []), { action: 'automatic-post' as const, timestamp, ruleId: rule.id, paymentId: item.paymentId }],
    });
    context = { ...context, ...result };
    summary.automaticallyMatched++;
  }
  return { reconciliations, rentReceivables: context.rentReceivables, rentPayments: context.rentPayments,
    expenseObligations: context.expenseObligations, expensePayments: context.expensePayments, summary };
};
