import type {
  BankTransaction,
  BankTransactionReconciliation,
  BankTransactionClassificationRule,
  BankTransactionCategory,
  ExpensePaymentSource,
  PropertyExpenseCategory,
  RentPaymentSource,
} from '../types';
import type { DisplayCurrency } from '../types/settings';
import { isCashAccountIncludedInPortfolio } from './cashAccounts';
import type { BankReconciliationContext } from './bankReconciliation';

export type BankPatternFingerprintType = 'mandate' | 'counterparty' | 'description';
type BankPatternDirection = 'inflow' | 'outflow';
const MAX_CONFIRMATION_DATE_DISTANCE_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

interface ConfirmedPatternBase {
  fingerprintType: BankPatternFingerprintType;
  fingerprint: string;
  direction: BankPatternDirection;
  currency: DisplayCurrency;
  propertyId: string;
  confirmationCount: number;
}

export interface ConfirmedRentPattern extends ConfirmedPatternBase {
  targetType: 'rent-receivable';
  leaseId: string;
}

export interface ConfirmedExpensePattern extends ConfirmedPatternBase {
  targetType: 'expense-obligation';
  category: PropertyExpenseCategory;
  confirmedAmounts: number[];
}

export interface ConfirmedBankTransactionPatterns {
  rent: ConfirmedRentPattern[];
  expense: ConfirmedExpensePattern[];
  ambiguousRentFingerprints: AmbiguousBankPatternFingerprint[];
  ambiguousExpenseFingerprints: AmbiguousBankPatternFingerprint[];
}

export type AmbiguousBankPatternFingerprint = Pick<
  ConfirmedPatternBase,
  'fingerprintType' | 'fingerprint' | 'direction' | 'currency'
>;

export interface HistoricalPatternEvidence {
  fingerprintTypes: BankPatternFingerprintType[];
  confirmationCount: number;
}

interface PatternObservation {
  fingerprintType: BankPatternFingerprintType;
  fingerprint: string;
  direction: BankPatternDirection;
  currency: DisplayCurrency;
  propertyId: string;
  leaseId?: string;
  category?: PropertyExpenseCategory;
  amount?: number;
}

export const normalizeBankPatternText = (value: string | null | undefined) => {
  const normalized = (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.length >= 3 && /[a-z]/.test(normalized) ? normalized : null;
};

const getDirection = (transaction: BankTransaction): BankPatternDirection | null =>
  transaction.amount > 0 ? 'inflow' : transaction.amount < 0 ? 'outflow' : null;

const getTransactionFingerprints = (transaction: BankTransaction) => {
  const fingerprints: Array<{ type: BankPatternFingerprintType; value: string }> = [];
  Object.entries(transaction.providerMetadata ?? {}).forEach(([key, value]) => {
    if (/sepa.*mandate|mandate.*(?:reference|id|ref)/i.test(key) && value != null) {
      const mandate = normalizeBankPatternText(String(value));
      if (mandate) fingerprints.push({ type: 'mandate', value: mandate });
    }
  });
  const counterparty = normalizeBankPatternText(transaction.counterparty);
  const description = normalizeBankPatternText(transaction.description);
  if (counterparty) fingerprints.push({ type: 'counterparty', value: counterparty });
  if (description) fingerprints.push({ type: 'description', value: description });
  return fingerprints;
};

const isCanonicalConfirmedTransaction = (
  transaction: BankTransaction | undefined,
  context: BankReconciliationContext
): transaction is BankTransaction => {
  if (
    !transaction ||
    transaction.pending ||
    transaction.amount === 0 ||
    (transaction.lifecycleStatus && transaction.lifecycleStatus !== 'active') ||
    transaction.reversedByBankTransactionId
  ) return false;
  const account = context.cashAccounts?.find((candidate) => candidate.id === transaction.cashAccountId);
  return Boolean(
    account &&
    (account.sourceType === 'linked' || account.sourceType === 'statement-import') &&
    account.connectionId === transaction.connectionId &&
    account.providerName === transaction.providerName &&
    isCashAccountIncludedInPortfolio(account)
  );
};

const daysBetween = (left: string, right: string) => {
  const leftTime = Date.parse(`${left.slice(0, 10)}T00:00:00Z`);
  const rightTime = Date.parse(`${right.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(leftTime) && Number.isFinite(rightTime)
    ? Math.abs(Math.round((leftTime - rightTime) / MS_PER_DAY))
    : Number.POSITIVE_INFINITY;
};

const hasValidPaymentLink = (
  reconciliation: BankTransactionReconciliation,
  paymentSource: RentPaymentSource | ExpensePaymentSource
) => reconciliation.paymentLinkType === 'linked-manual'
  ? paymentSource === 'manual'
  : reconciliation.paymentLinkType === 'created-bank-sync' && paymentSource === 'bank_sync';

const observationKey = (observation: PatternObservation) => [
  observation.fingerprintType,
  observation.fingerprint,
  observation.direction,
  observation.currency,
].join('|');

const rentRelationKey = (observation: PatternObservation) =>
  `${observation.propertyId}|${observation.leaseId ?? ''}`;

const expenseRelationKey = (observation: PatternObservation) =>
  `${observation.propertyId}|${observation.category ?? ''}`;

const retainUniqueRelations = (
  observations: PatternObservation[],
  relationKey: (observation: PatternObservation) => string
) => {
  const groups = new Map<string, PatternObservation[]>();
  observations.forEach((observation) => {
    const key = observationKey(observation);
    groups.set(key, [...(groups.get(key) ?? []), observation]);
  });
  const grouped = [...groups.values()]
    .sort((left, right) => observationKey(left[0]).localeCompare(observationKey(right[0])));
  return {
    unique: grouped
      .filter((group) => new Set(group.map(relationKey)).size === 1)
      .map((group) => ({ ...group[0], confirmationCount: group.length,
        confirmedAmounts: [...new Set(group.map((item) => item.amount).filter((value): value is number => value !== undefined))] }))
      .sort((left, right) => observationKey(left).localeCompare(observationKey(right))),
    ambiguous: grouped
      .filter((group) => new Set(group.map(relationKey)).size > 1)
      .map(([observation]) => ({
        fingerprintType: observation.fingerprintType,
        fingerprint: observation.fingerprint,
        direction: observation.direction,
        currency: observation.currency,
      })),
  };
};

export const extractConfirmedBankTransactionPatterns = (
  context: BankReconciliationContext,
  reconciliations: BankTransactionReconciliation[]
): ConfirmedBankTransactionPatterns => {
  const transactionsById = new Map(
    (context.bankTransactions ?? []).map((transaction) => [transaction.id, transaction])
  );
  const rentObservations: PatternObservation[] = [];
  const expenseObservations: PatternObservation[] = [];

  reconciliations.forEach((reconciliation) => {
    if (
      reconciliation.status !== 'matched' ||
      !reconciliation.targetType ||
      !reconciliation.targetId ||
      !reconciliation.paymentId
    ) return;
    const transaction = transactionsById.get(reconciliation.bankTransactionId);
    if (!isCanonicalConfirmedTransaction(transaction, context)) return;
    const direction = getDirection(transaction);
    if (!direction) return;
    const fingerprints = getTransactionFingerprints(transaction);
    if (fingerprints.length === 0) return;

    if (reconciliation.targetType === 'rent-receivable' && direction === 'inflow') {
      const receivable = context.rentReceivables.find((candidate) => candidate.id === reconciliation.targetId);
      const property = receivable
        ? context.properties.find((candidate) => candidate.id === receivable.propertyId)
        : undefined;
      const lease = receivable
        ? property?.leases?.find((candidate) => candidate.id === receivable.leaseId)
        : undefined;
      const payment = context.rentPayments.find((candidate) => candidate.id === reconciliation.paymentId);
      const allocation = payment?.allocations[0];
      if (
        !receivable ||
        !property ||
        !lease?.active ||
        transaction.bookingDate < lease.startDate ||
        Boolean(lease.endDate && transaction.bookingDate > lease.endDate) ||
        receivable.dueDate < lease.startDate ||
        Boolean(lease.endDate && receivable.dueDate > lease.endDate) ||
        !payment ||
        !hasValidPaymentLink(reconciliation, payment.source) ||
        payment.propertyId !== receivable.propertyId ||
        payment.leaseId !== receivable.leaseId ||
        payment.currency !== transaction.currency ||
        receivable.currency !== transaction.currency ||
        payment.allocations.length !== 1 ||
        allocation?.receivableId !== receivable.id ||
        Math.abs(payment.amount - Math.abs(transaction.amount)) > 0.01 ||
        Math.abs(allocation.amount - Math.abs(transaction.amount)) > 0.01 ||
        daysBetween(transaction.bookingDate, payment.receivedDate) > MAX_CONFIRMATION_DATE_DISTANCE_DAYS
      ) return;
      fingerprints.forEach(({ type, value }) => rentObservations.push({
        fingerprintType: type,
        fingerprint: value,
        direction,
        currency: transaction.currency,
        propertyId: receivable.propertyId,
        leaseId: receivable.leaseId,
      }));
      return;
    }

    if (reconciliation.targetType === 'expense-obligation' && direction === 'outflow') {
      const obligation = context.expenseObligations.find((candidate) => candidate.id === reconciliation.targetId);
      const property = obligation
        ? context.properties.find((candidate) => candidate.id === obligation.propertyId)
        : undefined;
      const rule = obligation?.expenseRuleId
        ? context.propertyExpenseRules?.find((candidate) => candidate.id === obligation.expenseRuleId)
        : undefined;
      const payment = context.expensePayments.find((candidate) => candidate.id === reconciliation.paymentId);
      const allocation = payment?.allocations[0];
      if (
        !obligation ||
        !property ||
        (obligation.expenseRuleId && (!rule?.isActive || rule.propertyId !== obligation.propertyId)) ||
        Boolean(rule && (
          transaction.bookingDate < rule.startDate ||
          transaction.bookingDate < rule.trackingStartDate ||
          (rule.endDate && transaction.bookingDate > rule.endDate)
        )) ||
        !payment ||
        !hasValidPaymentLink(reconciliation, payment.source) ||
        payment.propertyId !== obligation.propertyId ||
        payment.currency !== transaction.currency ||
        obligation.currency !== transaction.currency ||
        payment.allocations.length !== 1 ||
        allocation?.obligationId !== obligation.id ||
        Math.abs(payment.amount - Math.abs(transaction.amount)) > 0.01 ||
        Math.abs(allocation.amount - Math.abs(transaction.amount)) > 0.01 ||
        daysBetween(transaction.bookingDate, payment.paidDate) > MAX_CONFIRMATION_DATE_DISTANCE_DAYS
      ) return;
      fingerprints.forEach(({ type, value }) => expenseObservations.push({
        fingerprintType: type,
        fingerprint: value,
        direction,
        currency: transaction.currency,
        propertyId: obligation.propertyId,
        category: reconciliation.expenseCategory ?? obligation.category,
        amount: Math.abs(transaction.amount),
      }));
    }
  });

  const rent = retainUniqueRelations(rentObservations, rentRelationKey);
  const expense = retainUniqueRelations(expenseObservations, expenseRelationKey);
  return {
    rent: rent.unique.map((observation) => ({
      targetType: 'rent-receivable',
      fingerprintType: observation.fingerprintType,
      fingerprint: observation.fingerprint,
      direction: observation.direction,
      currency: observation.currency,
      propertyId: observation.propertyId,
      leaseId: observation.leaseId!,
      confirmationCount: observation.confirmationCount,
    })),
    expense: expense.unique.map((observation) => ({
      targetType: 'expense-obligation',
      fingerprintType: observation.fingerprintType,
      fingerprint: observation.fingerprint,
      direction: observation.direction,
      currency: observation.currency,
      propertyId: observation.propertyId,
      category: observation.category!,
      confirmedAmounts: observation.confirmedAmounts,
      confirmationCount: observation.confirmationCount,
    })),
    ambiguousRentFingerprints: rent.ambiguous,
    ambiguousExpenseFingerprints: expense.ambiguous,
  };
};

const matchingFingerprintTypes = <T extends AmbiguousBankPatternFingerprint>(
  transaction: BankTransaction,
  patterns: T[]
) => {
  const direction = getDirection(transaction);
  if (!direction) return [];
  const fingerprints = getTransactionFingerprints(transaction);
  return patterns.filter((pattern) =>
    pattern.direction === direction &&
    pattern.currency === transaction.currency &&
    fingerprints.some(({ type, value }) =>
      type === pattern.fingerprintType && value === pattern.fingerprint
    )
  );
};

const prioritizedHistoricalEvidence = <T extends AmbiguousBankPatternFingerprint & { confirmationCount: number }>(
  transaction: BankTransaction,
  patterns: T[],
  ambiguousFingerprints: AmbiguousBankPatternFingerprint[],
  relationKey: (pattern: T) => string
) => {
  const mandateMatches = matchingFingerprintTypes(transaction, patterns).filter(item => item.fingerprintType === 'mandate');
  const mandateAmbiguous = matchingFingerprintTypes(transaction, ambiguousFingerprints).some(item => item.fingerprintType === 'mandate');
  if (mandateAmbiguous) return { evidence: null, mandateConflict: true };
  if (mandateMatches.length) {
    const relations = new Set(mandateMatches.map(relationKey));
    return { evidence: relations.size === 1 ? {
      fingerprintTypes: ['mandate' as const],
      confirmationCount: Math.max(...mandateMatches.map(item => item.confirmationCount)),
    } : null, mandateConflict: relations.size !== 1 };
  }
  return { evidence: null, mandateConflict: false };
};

export const getRentHistoricalPatternEvidence = (
  transaction: BankTransaction,
  patterns: ConfirmedRentPattern[],
  ambiguousFingerprints: AmbiguousBankPatternFingerprint[],
  propertyId: string,
  leaseId: string
): HistoricalPatternEvidence | null => {
  const prioritized = prioritizedHistoricalEvidence(transaction, patterns, ambiguousFingerprints,
    pattern => `${pattern.propertyId}|${pattern.leaseId}`);
  if (prioritized.evidence || prioritized.mandateConflict) return prioritized.evidence;
  if (matchingFingerprintTypes(transaction, ambiguousFingerprints).length > 0) return null;
  const matching = matchingFingerprintTypes(transaction, patterns);
  if (new Set(matching.map((pattern) => `${pattern.propertyId}|${pattern.leaseId}`)).size !== 1) return null;
  const relation = matching[0];
  if (!relation || relation.propertyId !== propertyId || relation.leaseId !== leaseId) return null;
  return {
    fingerprintTypes: [...new Set(matching.map((pattern) => pattern.fingerprintType))].sort(),
    confirmationCount: Math.max(...matching.map((pattern) => pattern.confirmationCount)),
  };
};

export const getExpenseHistoricalPatternEvidence = (
  transaction: BankTransaction,
  patterns: ConfirmedExpensePattern[],
  ambiguousFingerprints: AmbiguousBankPatternFingerprint[],
  propertyId: string,
  category: PropertyExpenseCategory
): HistoricalPatternEvidence | null => {
  const prioritized = prioritizedHistoricalEvidence(transaction, patterns, ambiguousFingerprints,
    pattern => `${pattern.propertyId}|${pattern.category}`);
  if (prioritized.evidence || prioritized.mandateConflict) return prioritized.evidence;
  if (matchingFingerprintTypes(transaction, ambiguousFingerprints).length > 0) return null;
  const matching = matchingFingerprintTypes(transaction, patterns);
  if (new Set(matching.map((pattern) => `${pattern.propertyId}|${pattern.category}`)).size !== 1) return null;
  const relation = matching[0];
  if (!relation || relation.propertyId !== propertyId || relation.category !== category) return null;
  if (!['UTILITIES', 'ELECTRICITY', 'WATER', 'GAS', 'INTERNET'].includes(category) &&
    !matching.some((pattern) => pattern.confirmedAmounts.some((amount) =>
      Math.abs(amount - Math.abs(transaction.amount)) <= Math.min(5, amount * 0.01)
    ))) return null;
  return {
    fingerprintTypes: [...new Set(matching.map((pattern) => pattern.fingerprintType))].sort(),
    confirmationCount: Math.max(...matching.map((pattern) => pattern.confirmationCount)),
  };
};


export const BANK_TRANSACTION_CATEGORIES: BankTransactionCategory[] = [
  'RENT', 'OTHER_INCOME', 'COMMUNITY', 'PROPERTY_TAX', 'HOME_INSURANCE', 'RENT_DEFAULT_INSURANCE',
  'PROPERTY_MANAGEMENT', 'MAINTENANCE', 'ELECTRICITY', 'WATER', 'GAS', 'UTILITIES',
  'INTERNET', 'MUNICIPAL_TAX', 'SPECIAL_ASSESSMENT', 'OTHER',
];

/** Ignore changing invoice/date numbers while retaining the supplier's words. */
export const normalizeBankRuleDescription = (value: string | null | undefined) =>
  normalizeBankPatternText((normalizeBankPatternText(value) ?? '').replace(/\b\d+\b/g, ' '));

export const validateBankTransactionRule = (rule: BankTransactionClassificationRule): string | null => {
  if ((rule.automaticPostingApprovedAt !== undefined && (typeof rule.automaticPostingApprovedAt !== 'string' || !Number.isFinite(Date.parse(rule.automaticPostingApprovedAt)))) ||
    (rule.historicalPostingApproved !== undefined && typeof rule.historicalPostingApproved !== 'boolean')) return 'Invalid automatic posting approval.';
  if (!rule || typeof rule.id !== 'string' || typeof rule.name !== 'string' || !rule.id.trim() || !rule.name.trim()) return 'A rule needs a name.';
  if ((rule.counterparty !== undefined && typeof rule.counterparty !== 'string') ||
    (rule.description !== undefined && typeof rule.description !== 'string') ||
    (rule.cashAccountId !== undefined && (typeof rule.cashAccountId !== 'string' || !rule.cashAccountId))) return 'Invalid matching fields.';
  if (typeof rule.enabled !== 'boolean' || typeof rule.recurring !== 'boolean' ||
    (rule.permanentIgnore !== undefined && typeof rule.permanentIgnore !== 'boolean') ||
    !['classify', 'ignore'].includes(rule.action) || !['inflow', 'outflow'].includes(rule.direction) ||
    !['EUR', 'USD', 'ARS', 'GBP'].includes(rule.currency) || !Number.isFinite(rule.priority)) return 'Invalid rule settings.';
  if (!normalizeBankPatternText(rule.counterparty) && !normalizeBankRuleDescription(rule.description)) return 'Enter a counterparty or description.';
  if ((rule.counterparty !== undefined && !normalizeBankPatternText(rule.counterparty)) ||
    (rule.description !== undefined && !normalizeBankRuleDescription(rule.description))) return 'Matching text needs at least three letters or characters.';
  if ([rule.minAmount, rule.maxAmount].some(value => value !== undefined && (!Number.isFinite(value) || value < 0)) ||
    (rule.minAmount !== undefined && rule.maxAmount !== undefined && rule.minAmount > rule.maxAmount)) return 'Invalid absolute amount range.';
  if (rule.action === 'classify' && (!rule.propertyId || !rule.category || !BANK_TRANSACTION_CATEGORIES.includes(rule.category) ||
    (rule.direction === 'inflow' ? !['RENT', 'OTHER_INCOME'].includes(rule.category) : ['RENT', 'OTHER_INCOME'].includes(rule.category)))) return 'Choose a property and a category for this direction.';
  return null;
};

export const createBankTransactionRule = (args: {
  transaction: BankTransaction; action: 'classify' | 'ignore'; propertyId?: string;
  category?: BankTransactionCategory; recurring?: boolean; permanentIgnore?: boolean; id?: string; timestamp?: string;
}): BankTransactionClassificationRule => {
  const timestamp = args.timestamp ?? new Date().toISOString();
  const counterparty = normalizeBankPatternText(args.transaction.counterparty);
  const description = normalizeBankRuleDescription(args.transaction.description);
  const rule: BankTransactionClassificationRule = {
    id: args.id ?? globalThis.crypto.randomUUID(), name: args.transaction.counterparty || args.transaction.description,
    enabled: true, priority: 100, action: args.action,
    ...(args.action === 'ignore' ? { permanentIgnore: args.permanentIgnore ?? true } : {}),
    ...(counterparty ? { counterparty } : { description: description ?? '' }),
    direction: args.transaction.amount > 0 ? 'inflow' : 'outflow', currency: args.transaction.currency,
    ...(args.action === 'classify' ? { propertyId: args.propertyId, category: args.category } : {}),
    recurring: args.recurring ?? false, createdAt: timestamp, updatedAt: timestamp,
  };
  const error = validateBankTransactionRule(rule);
  if (error) throw new Error(error);
  return rule;
};

const ruleOutcome = (rule: BankTransactionClassificationRule) =>
  rule.action === 'ignore' ? 'ignore|' + (rule.permanentIgnore !== false) : [rule.propertyId, rule.category, rule.recurring].join('|');

export const bankTransactionRulesOverlap = (a: BankTransactionClassificationRule, b: BankTransactionClassificationRule) => {
  if (!a.enabled || !b.enabled || validateBankTransactionRule(a) || validateBankTransactionRule(b) ||
    a.direction !== b.direction || a.currency !== b.currency ||
    (a.cashAccountId && b.cashAccountId && a.cashAccountId !== b.cashAccountId) ||
    Math.max(a.minAmount ?? 0, b.minAmount ?? 0) > Math.min(a.maxAmount ?? Infinity, b.maxAmount ?? Infinity)) return false;
  if (a.counterparty && b.counterparty && normalizeBankPatternText(a.counterparty) !== normalizeBankPatternText(b.counterparty)) return false;
  if (a.description && b.description && normalizeBankRuleDescription(a.description) !== normalizeBankRuleDescription(b.description)) return false;
  return true;
};

export const getBankTransactionRuleConflicts = (rules: BankTransactionClassificationRule[]) =>
  rules.flatMap((rule, index) => rules.slice(index + 1).filter(other =>
    bankTransactionRulesOverlap(rule, other) && ruleOutcome(rule) !== ruleOutcome(other)
  ).map(other => ({ ruleId: rule.id, otherRuleId: other.id })));

export interface BankTransactionRuleSuggestion {
  action: 'classify' | 'ignore'; propertyId?: string; category?: BankTransactionCategory;
  recurring: boolean; ruleId: string; ruleName: string; explanation: string;
  permanentIgnore: boolean;
}

export const matchBankTransactionRules = (transaction: BankTransaction, rules: BankTransactionClassificationRule[]) => {
  const matching = rules.filter(rule => !validateBankTransactionRule(rule) && rule.enabled &&
    !transaction.pending && (!transaction.lifecycleStatus || transaction.lifecycleStatus === 'active') &&
    !transaction.reversedByBankTransactionId && Number.isFinite(transaction.amount) && transaction.amount !== 0 &&
    rule.direction === getDirection(transaction) && rule.currency === transaction.currency &&
    (!rule.cashAccountId || rule.cashAccountId === transaction.cashAccountId) &&
    (rule.minAmount === undefined || Math.abs(transaction.amount) >= rule.minAmount) &&
    (rule.maxAmount === undefined || Math.abs(transaction.amount) <= rule.maxAmount) &&
    (!rule.counterparty || normalizeBankPatternText(rule.counterparty) === normalizeBankPatternText(transaction.counterparty)) &&
    (!rule.description || normalizeBankRuleDescription(rule.description) === normalizeBankRuleDescription(transaction.description))
  ).sort((a,b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const propertyIds = new Set(matching.filter(rule => rule.action === 'classify').map(rule => rule.propertyId));
  const top = matching.filter(rule => rule.priority === matching[0]?.priority);
  // Priority never silently chooses between different properties or ignore/classify actions.
  const conflict = propertyIds.size > 1 || new Set(matching.map(rule => rule.action)).size > 1 || new Set(top.map(ruleOutcome)).size > 1;
  const rule = matching[0];
  const suggestion: BankTransactionRuleSuggestion | null = !conflict && rule ? {
    action: rule.action, propertyId: rule.propertyId, category: rule.category, recurring: rule.recurring,
    ruleId: rule.id, ruleName: rule.name,
    permanentIgnore: rule.action === 'ignore' && rule.permanentIgnore !== false,
    explanation: [rule.name, rule.counterparty ? 'counterparty matches' : '', rule.description ? 'normalized description matches' : '',
      rule.direction, rule.currency, rule.cashAccountId ? 'same bank account' : '',
      rule.minAmount !== undefined || rule.maxAmount !== undefined ? 'within amount range' : 'any amount',
      rule.recurring ? 'recurring' : '', rule.action === 'ignore' ? rule.permanentIgnore !== false ? 'permanent ignore' : 'ignore suggestion' : '',
      'priority ' + rule.priority].filter(Boolean).join(' | '),
  } : null;
  return { suggestion, conflictingRuleIds: conflict ? matching.map(rule => rule.id) : [] };
};
