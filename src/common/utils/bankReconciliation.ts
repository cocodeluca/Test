import type {
  BankReconciliationStatus,
  BankReconciliationTargetType,
  BankTransaction,
  BankTransactionReconciliation,
  BankTransactionClassificationRule,
  BankTransactionCategory,
  BankTransactionLearningChoice,
  CashAccount,
  ExpenseObligation,
  ExpensePayment,
  Lease,
  Property,
  PropertyExpenseCategory,
  PropertyExpenseRule,
  RentPayment,
  RentReceivable,
} from '../types';
import { isCashAccountIncludedInPortfolio } from './cashAccounts';
import { createManualExpensePayment, createOneTimeExpenseObligation } from './propertyExpenses';
import { createManualRentPayment } from './rentCollection';
import { deriveBankReconciliationTargets } from './bankReconciliationTargets';
import {
  extractConfirmedBankTransactionPatterns,
  getExpenseHistoricalPatternEvidence,
  getRentHistoricalPatternEvidence,
  type HistoricalPatternEvidence,
  matchBankTransactionRules,
  createBankTransactionRule,
  type BankTransactionRuleSuggestion,
  BANK_TRANSACTION_CATEGORIES,
} from './bankTransactionPatterns';
import type { BankTransactionLifecycleEvent } from './bankTransactions';

export type BankReconciliationReason =
  | 'exact-amount'
  | 'similar-amount'
  | 'partial-amount'
  | 'variable-amount'
  | 'existing-manual-payment'
  | 'same-currency'
  | 'date-proximity'
  | 'active-lease'
  | 'description-match'
  | 'property-context'
  | 'recurring-obligation'
  | 'previously-confirmed-payer'
  | 'previously-confirmed-merchant'
  | 'previously-confirmed-mandate'
  | 'previously-confirmed-description'
  | 'repeated-confirmed-property-category'
  | 'unique-eligible-obligation';

export interface BankReconciliationSuggestion {
  targetType: BankReconciliationTargetType;
  targetId: string;
  propertyId: string;
  propertyName: string;
  targetLabel: string;
  expenseCategory?: PropertyExpenseCategory;
  period?: string | null;
  dueDate: string;
  expectedAmount: number;
  outstandingAmount: number;
  transactionAmount: number;
  dateDistanceDays: number;
  currency: BankTransaction['currency'];
  reasons: BankReconciliationReason[];
  existingPaymentId?: string | null;
}

export interface BankReconciliationView {
  status: BankReconciliationStatus;
  suggestion: BankReconciliationSuggestion | null;
  reconciliation: BankTransactionReconciliation | null;
  duplicateCandidates?: BankTransaction[];
  learningSuggestion?: BankTransactionRuleSuggestion | null;
  conflictingRuleIds?: string[];
}

const statementSource = (transaction: BankTransaction) => transaction.providerName === 'other' &&
  transaction.connectionId.startsWith('statement:');

const getExplicitRentPeriods = (transaction: BankTransaction): string[] => {
  const text = `${transaction.description} ${transaction.providerMetadata?.reference ?? ''}`.toLowerCase();
  const periods = new Set<string>();
  const rentTerms = /\b(?:rent|rental|alquiler|renta|renda|arrendamento|loyer)\b/;
  for (const match of text.matchAll(/\b(20\d{2})[-/.](0?[1-9]|1[0-2])\b/g)) {
    const index = match.index ?? 0;
    if (/^[-/.]\d{1,2}\b/.test(text.slice(index + match[0].length)) ||
      !rentTerms.test(text.slice(Math.max(0, index - 25), index + match[0].length + 25))) continue;
    periods.add(`${match[1]}-${match[2].padStart(2, '0')}`);
  }
  for (const match of text.matchAll(/\b(0?[1-9]|1[0-2])[-/.](20\d{2})\b/g)) {
    const index = match.index ?? 0;
    if (rentTerms.test(text.slice(Math.max(0, index - 25), index + match[0].length + 25)))
      periods.add(`${match[2]}-${match[1].padStart(2, '0')}`);
  }
  const months: Record<string, number> = { january: 1, enero: 1, janeiro: 1, february: 2, febrero: 2, fevereiro: 2,
    march: 3, marzo: 3, marco: 3, april: 4, abril: 4, maio: 5, may: 5, mayo: 5, june: 6, junio: 6, junho: 6,
    july: 7, julio: 7, julho: 7, august: 8, agosto: 8, setembro: 9, september: 9, septiembre: 9,
    october: 10, octubre: 10, outubro: 10, november: 11, noviembre: 11, novembro: 11,
    december: 12, diciembre: 12, dezembro: 12 };
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const match of normalized.matchAll(/\b([a-z]+)\s+(20\d{2})\b/g)) {
    const index = match.index ?? 0;
    if (months[match[1]] && rentTerms.test(normalized.slice(Math.max(0, index - 25), index + match[0].length + 25)))
      periods.add(`${match[2]}-${String(months[match[1]]).padStart(2, '0')}`);
  }
  const transactionYear = transaction.bookingDate.slice(0, 4);
  for (const match of normalized.matchAll(/\b([a-z]+)\b/g)) {
    const index = match.index ?? 0;
    const context = normalized.slice(Math.max(0, index - 25), index + match[0].length + 25);
    const rentLabelBeforeMonth = rentTerms.test(normalized.slice(Math.max(0, index - 25), index));
    if (months[match[1]] && rentLabelBeforeMonth && !/\b20\d{2}\b/.test(context))
      periods.add(`${transactionYear}-${String(months[match[1]]).padStart(2, '0')}`);
  }
  return [...periods];
};
export const getExplicitRentPeriod = (transaction: BankTransaction): string | null => {
  const periods = getExplicitRentPeriods(transaction);
  return periods.length === 1 ? periods[0] : null;
};

/** Conservative cross-source candidate matching; exact amount/date/currency are mandatory. */
export const findBankTransactionDuplicateCandidates = (
  transaction: BankTransaction, transactions: BankTransaction[], reconciliations: BankTransactionReconciliation[] = []
) => {
  const source = statementSource(transaction);
  if (!source && transaction.providerName === 'other') return [];
  const normalize = (value: string | null | undefined) => (value ?? '').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const references = (item: BankTransaction) => {
    const values = Object.entries(item.providerMetadata ?? {})
      .filter(([key, value]) => /invoice|reference|ref|remittance|mandate/i.test(key) && value != null)
      .map(([, value]) => normalize(String(value))).filter(Boolean);
    const invoice = (item.description.match(/\b(?:invoice|factura|inv)\s*[:#-]?\s*[a-z0-9-]+/ig) ?? []).map(normalize);
    return [...new Set([...values, ...invoice])];
  };
  const decided = reconciliations.filter((item) => item.duplicateResolution && item.duplicateResolution.status !== 'rejected');
  return transactions.filter((candidate) => {
    const dateDistance = Math.abs(Date.parse(`${candidate.bookingDate}T00:00:00Z`) - Date.parse(`${transaction.bookingDate}T00:00:00Z`)) / 86_400_000;
    if (candidate.id === transaction.id || (!source && !statementSource(candidate)) ||
      candidate.amount !== transaction.amount || candidate.currency !== transaction.currency ||
      !Number.isFinite(dateDistance) || dateDistance > 3 || candidate.pending || transaction.pending) return false;
    const leftPeriod = getExplicitRentPeriod(transaction), rightPeriod = getExplicitRentPeriod(candidate);
    if (leftPeriod && rightPeriod && leftPeriod !== rightPeriod) return false;
    const leftRefs = references(transaction), rightRefs = references(candidate);
    if (leftRefs.length && rightRefs.length && !leftRefs.some(ref => rightRefs.includes(ref))) return false;
    const leftAccounts = [...(transaction.description.match(/\b[A-Z]{2}\d{2}(?:\s*\d){10,30}\b/gi) ?? []),
      ...Object.entries(transaction.providerMetadata ?? {}).filter(([key, value]) => /destination.?account|counterparty.?account/i.test(key) && value != null).map(([, value]) => String(value))].map(normalize);
    const rightAccounts = [...(candidate.description.match(/\b[A-Z]{2}\d{2}(?:\s*\d){10,30}\b/gi) ?? []),
      ...Object.entries(candidate.providerMetadata ?? {}).filter(([key, value]) => /destination.?account|counterparty.?account/i.test(key) && value != null).map(([, value]) => String(value))].map(normalize);
    if (leftAccounts.length && rightAccounts.length && !leftAccounts.some(value => rightAccounts.includes(value))) return false;
    const destinationBank = (item: BankTransaction) => {
      const metadata = Object.entries(item.providerMetadata ?? {})
        .find(([key]) => /destination.?bank|creditor.?bank|beneficiary.?bank/i.test(key))?.[1];
      const description = item.description.match(/(?:destination bank|beneficiary bank|banco destino|banco beneficiario|banco receptor)\s*[:\-]?\s*([^,;|]+)/i)?.[1];
      return normalize(String(metadata ?? description ?? ''));
    };
    const leftBank = destinationBank(transaction), rightBank = destinationBank(candidate);
    if (leftBank && rightBank && leftBank !== rightBank) return false;
    const leftText = normalize(transaction.counterparty) || normalize(transaction.description);
    const rightText = normalize(candidate.counterparty) || normalize(candidate.description);
    const leftTokens = new Set(leftText.split(' ').filter(word => word.length > 2));
    const rightTokens = new Set(rightText.split(' ').filter(word => word.length > 2));
    const evidenceMatch = leftText === rightText || [...leftTokens].some(word => rightTokens.has(word)) ||
      (leftRefs.length > 0 && rightRefs.some(ref => leftRefs.includes(ref)));
    if (!evidenceMatch) return false;
    const priorPair = reconciliations.find((item) => item.bankTransactionId === transaction.id && item.duplicateResolution?.transactionId === candidate.id);
    if (priorPair?.duplicateResolution?.status === 'rejected' || priorPair?.duplicateResolution?.status === 'confirmed') return false;
    const prior = decided.find((item) => item.bankTransactionId === transaction.id && item.duplicateResolution?.transactionId === candidate.id);
    return !prior || prior.duplicateResolution?.status === 'conflict';
  });
};

export const resolveBankTransactionDuplicate = (args: {
  transactionId: string; candidateId: string; confirmed: boolean; transactions: BankTransaction[];
  reconciliations: BankTransactionReconciliation[]; timestamp?: string;
}) => {
  const existing = args.reconciliations.filter((item) => item.bankTransactionId === args.transactionId || item.bankTransactionId === args.candidateId);
  const decided = existing.filter((item) => ['matched', 'ignored'].includes(item.status) || item.expenseCategory);
  const conflict = args.confirmed && decided.length > 1;
  const status = conflict ? 'conflict' : args.confirmed ? 'confirmed' : 'rejected';
  const canonicalId = decided.length === 1 ? decided[0].bankTransactionId :
    [args.transactionId, args.candidateId].sort((a, b) => a.localeCompare(b))[0];
  const timestamp = args.timestamp ?? new Date().toISOString();
  return [args.transactionId, args.candidateId].map((id) => {
    const prev = args.reconciliations.find((item) => item.bankTransactionId === id);
    return { ...prev, bankTransactionId: id, status: prev?.status ?? 'unmatched',
      duplicateResolution: { transactionId: id === args.transactionId ? args.candidateId : args.transactionId,
        canonicalTransactionId: canonicalId, status },
      createdAt: prev?.createdAt ?? timestamp, updatedAt: timestamp } as BankTransactionReconciliation;
  }).reduce((all, next) => [...all.filter((item) => item.bankTransactionId !== next.bankTransactionId), next], args.reconciliations);
};

export interface BankReconciliationContext {
  properties: Property[];
  rentReceivables: RentReceivable[];
  rentPayments: RentPayment[];
  expenseObligations: ExpenseObligation[];
  expensePayments: ExpensePayment[];
  propertyExpenseRules?: PropertyExpenseRule[];
  cashAccounts?: CashAccount[];
  bankTransactions?: BankTransaction[];
  bankTransactionRules?: BankTransactionClassificationRule[];
  today?: Date;
}

interface Candidate {
  suggestion: BankReconciliationSuggestion;
  amountReason: Extract<BankReconciliationReason, 'exact-amount' | 'similar-amount' | 'partial-amount' | 'variable-amount'>;
  hasPropertyTextMatch: boolean;
  hasSpecificDescriptionMatch: boolean;
  hasHistoricalPatternMatch: boolean;
}

const MAX_DATE_DISTANCE_DAYS = 14;
const variableExpenseCategories = new Set<PropertyExpenseCategory>(['UTILITIES', 'ELECTRICITY', 'WATER', 'GAS', 'INTERNET']);
const categorizedTargetId = (transaction: BankTransaction) => `bank-expense:${encodeURIComponent(transaction.id)}`;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const TEXT_TOKEN_MIN_LENGTH = 4;
const GENERIC_PROPERTY_TOKENS = new Set([
  'apartment', 'apartamento', 'house', 'casa', 'property', 'propiedad', 'imovel', 'imóvel',
  'street', 'calle', 'avenida', 'avenue', 'road', 'piso', 'unit',
]);
const RENT_KEYWORDS = [
  'rent', 'rental', 'tenant', 'alquiler', 'renta', 'inquilino', 'arrendamento', 'renda', 'locatario',
];
const EXPENSE_CATEGORY_KEYWORDS: Record<PropertyExpenseCategory, string[]> = {
  COMMUNITY: ['community', 'hoa', 'comunidad', 'condominio', 'condomínio'],
  PROPERTY_TAX: ['ibi', 'property tax', 'council tax', 'impuesto bienes inmuebles', 'imposto predial'],
  HOME_INSURANCE: ['home insurance', 'property insurance', 'seguro hogar', 'seguro vivienda', 'seguro casa', 'seguro habitacao', 'seguro habitação'],
  RENT_DEFAULT_INSURANCE: ['rent default', 'rental guarantee', 'seguro impago', 'impago alquiler', 'garantia renda'],
  PROPERTY_MANAGEMENT: ['management fee', 'property management', 'gestion alquiler', 'gestión alquiler', 'gestion inmobiliaria', 'gestão imobiliária'],
  MAINTENANCE: ['maintenance', 'repair', 'mantenimiento', 'reparacion', 'reparación', 'manutencao', 'manutenção', 'reparo'],
  UTILITIES: ['utilities', 'utility', 'electricity', 'water', 'gas', 'electricidad', 'agua', 'luz', 'energia'],
  ELECTRICITY: ['electricity', 'electricidad', 'luz', 'eletricidade'],
  WATER: ['water', 'agua'],
  GAS: ['gas'],
  INTERNET: ['internet', 'telecom', 'telecommunications', 'telecomunicaciones'],
  MUNICIPAL_TAX: ['municipal tax', 'local fee', 'tasas municipales', 'taxas municipais'],
  SPECIAL_ASSESSMENT: ['special assessment', 'assessment', 'derrama'],
  OTHER: [],
};

const daysBetween = (left: string, right: string) => {
  const leftTime = Date.parse(`${left.slice(0, 10)}T00:00:00Z`);
  const rightTime = Date.parse(`${right.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(leftTime) && Number.isFinite(rightTime)
    ? Math.abs(Math.round((leftTime - rightTime) / MS_PER_DAY))
    : Number.POSITIVE_INFINITY;
};

const getPropertyContextId = (transaction: BankTransaction) => {
  const propertyId = transaction.providerMetadata?.propertyId;
  return typeof propertyId === 'string' && propertyId.trim() ? propertyId : null;
};

const normalizeText = (value: string) => value
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const transactionText = (transaction: BankTransaction) => normalizeText(
  `${transaction.description} ${transaction.counterparty ?? ''}`
);

const includesPhrase = (text: string, phrase: string) => {
  const normalizedPhrase = normalizeText(phrase);
  return normalizedPhrase.length > 0 && ` ${text} `.includes(` ${normalizedPhrase} `);
};

const meaningfulTokens = (value: string) => normalizeText(value)
  .split(' ')
  .filter((token) => token.length >= TEXT_TOKEN_MIN_LENGTH && !GENERIC_PROPERTY_TOKENS.has(token));

const hasTokenOverlap = (text: string, value: string) =>
  meaningfulTokens(value).some((token) => ` ${text} `.includes(` ${token} `));

const hasPropertyTextMatch = (transaction: BankTransaction, property: Property) => {
  const text = transactionText(transaction);
  return [property.name, property.address]
    .filter(Boolean)
    .some((value) => hasTokenOverlap(text, value));
};

const findReceivableLease = (property: Property, receivable: RentReceivable): Lease | null => {
  if (receivable.leaseId === `legacy-property:${property.id}`) {
    return property.leases?.find((lease) => lease.id === property.activeLeaseId) ??
      property.leases?.find((lease) => lease.active) ?? null;
  }
  return property.leases?.find((lease) => lease.id === receivable.leaseId) ?? null;
};

const isRentCandidateEligible = (
  property: Property | undefined,
  receivable: RentReceivable,
  transaction: BankTransaction,
  allowBeforeTrackingStart = false
) => {
  if (!property) return false;
  const lease = findReceivableLease(property, receivable);
  // Canonical receivables created before lease IDs were normalized remain eligible.
  // When a matching lease is available, its lifecycle boundaries are authoritative.
  if (!lease) return true;
  if (!lease.active) return false;
  if (transaction.bookingDate < lease.startDate) return false;
  if (receivable.dueDate < lease.startDate) return false;
  if (lease.endDate && receivable.dueDate > lease.endDate) return false;
  const trackingPeriod = lease.rentTrackingStartDate?.slice(0, 7);
  return allowBeforeTrackingStart || !trackingPeriod || receivable.period >= trackingPeriod;
};

const isExpenseRuleEligible = (
  obligation: ExpenseObligation,
  transaction: BankTransaction,
  rules: PropertyExpenseRule[] | undefined
) => {
  if (!obligation.expenseRuleId || !rules) return true;
  const rule = rules.find((candidate) => candidate.id === obligation.expenseRuleId);
  if (!rule) return false;
  if (!rule.isActive || rule.propertyId !== obligation.propertyId) return false;
  if (transaction.bookingDate < rule.startDate || transaction.bookingDate < rule.trackingStartDate) return false;
  return !rule.endDate || transaction.bookingDate <= rule.endDate;
};

const getExpenseDescriptionEvidence = (
  transaction: BankTransaction,
  obligation: ExpenseObligation
) => {
  const text = transactionText(transaction);
  const labelMatch = hasTokenOverlap(text, obligation.label);
  const categoryMatch = EXPENSE_CATEGORY_KEYWORDS[obligation.category]
    .some((keyword) => includesPhrase(text, keyword));
  return { matches: labelMatch || categoryMatch, isSpecific: labelMatch };
};

const hasRentDescriptionEvidence = (transaction: BankTransaction, lease: Lease | null) => {
  const text = transactionText(transaction);
  return RENT_KEYWORDS.some((keyword) => includesPhrase(text, keyword)) ||
    Boolean(lease && hasTokenOverlap(text, `${lease.name} ${lease.notes ?? ''}`));
};

const getAmountReason = (transactionAmount: number, outstandingAmount: number) => {
  if (transactionAmount > outstandingAmount) return null;
  const difference = Math.abs(transactionAmount - outstandingAmount);
  if (difference <= 0.01) return { reason: 'exact-amount' as const, difference };
  const tolerance = Math.min(5, outstandingAmount * 0.01);
  if (transactionAmount <= outstandingAmount && difference <= tolerance) {
    return { reason: 'similar-amount' as const, difference };
  }
  return transactionAmount < outstandingAmount
    ? { reason: 'partial-amount' as const, difference }
    : null;
};

const getHistoricalReasons = (
  evidence: HistoricalPatternEvidence | null,
  actor: 'payer' | 'merchant'
): BankReconciliationReason[] => evidence ? [
  ...(evidence.fingerprintTypes.includes('mandate')
    ? ['previously-confirmed-mandate' as const]
    : []),
  ...(evidence.fingerprintTypes.includes('counterparty')
    ? [actor === 'payer' ? 'previously-confirmed-payer' as const : 'previously-confirmed-merchant' as const]
    : []),
  ...(evidence.fingerprintTypes.includes('description')
    ? ['previously-confirmed-description' as const]
    : []),
  ...(actor === 'merchant' && evidence.confirmationCount > 1
    ? ['repeated-confirmed-property-category' as const]
    : []),
] : [];

const selectConservativeCandidate = (candidates: Candidate[]): BankReconciliationSuggestion | null => {
  const strongCandidates = candidates.filter((candidate) => candidate.amountReason !== 'partial-amount');
  let eligible = strongCandidates.length > 0 ? strongCandidates : candidates;
  const historicallySpecific = eligible.filter((candidate) => candidate.hasHistoricalPatternMatch);
  if (historicallySpecific.length > 0) eligible = historicallySpecific;
  const propertySpecific = eligible.filter((candidate) => candidate.hasPropertyTextMatch);
  if (propertySpecific.length > 0) eligible = propertySpecific;
  const descriptionSpecific = eligible.filter((candidate) => candidate.hasSpecificDescriptionMatch);
  if (descriptionSpecific.length > 0) eligible = descriptionSpecific;
  if (eligible.length !== 1) return null;
  return {
    ...eligible[0].suggestion,
    reasons: [...eligible[0].suggestion.reasons, 'unique-eligible-obligation'],
  };
};

export const suggestBankTransactionMatch = (
  transaction: BankTransaction,
  context: BankReconciliationContext,
  reconciliations: BankTransactionReconciliation[] = []
): BankReconciliationSuggestion | null => {
  const cashAccount = context.cashAccounts?.find(
    (account) => account.id === transaction.cashAccountId
  );
  if (
    (context.cashAccounts && !cashAccount) ||
    (cashAccount && !isCashAccountIncludedInPortfolio(cashAccount)) ||
    transaction.pending ||
    transaction.amount === 0 ||
    (transaction.lifecycleStatus && transaction.lifecycleStatus !== 'active')
  ) return null;
  const ruleMatch = matchBankTransactionRules(transaction, context.bankTransactionRules ?? []);
  if (ruleMatch.conflictingRuleIds.length || ruleMatch.suggestion?.action === 'ignore') return null;
  const amount = Math.abs(transaction.amount);
  if (transaction.amount > 0 && getExplicitRentPeriods(transaction).length > 1) return null;
  const explicitRentPeriod = transaction.amount > 0 ? getExplicitRentPeriod(transaction) : null;
  const propertyContextId = getPropertyContextId(transaction);
  const propertiesById = new Map(context.properties.map((property) => [property.id, property]));
  const linkedPaymentIds = new Set(
    reconciliations
      .filter((item) => item.status === 'matched' && item.paymentId)
      .map((item) => item.paymentId!)
  );
  const targets = deriveBankReconciliationTargets(context);
  const historicalPatterns = extractConfirmedBankTransactionPatterns(context, reconciliations);

  if (transaction.amount > 0) {
    const receivableViews = targets.rentReceivableViews;
    const manualPaymentCandidates = receivableViews.flatMap<BankReconciliationSuggestion>((receivable) => {
      const property = propertiesById.get(receivable.propertyId);
      const dateDistance = daysBetween(transaction.bookingDate, receivable.dueDate);
      if (
        receivable.currency !== transaction.currency ||
        !isRentCandidateEligible(property, receivable, transaction) ||
        (propertyContextId && receivable.propertyId !== propertyContextId) ||
        (explicitRentPeriod ? receivable.period !== explicitRentPeriod : dateDistance > MAX_DATE_DISTANCE_DAYS)
      ) return [];
      return context.rentPayments.flatMap((payment) => {
        const allocation = payment.allocations[0];
        if (
          payment.source !== 'manual' ||
          linkedPaymentIds.has(payment.id) ||
          payment.currency !== transaction.currency ||
          payment.allocations.length !== 1 ||
          allocation?.receivableId !== receivable.id ||
          Math.abs(payment.amount - amount) > 0.01 ||
          Math.abs(allocation.amount - amount) > 0.01 ||
          daysBetween(transaction.bookingDate, payment.receivedDate) > MAX_DATE_DISTANCE_DAYS
        ) return [];
        return [{
          targetType: 'rent-receivable',
          targetId: receivable.id,
          propertyId: receivable.propertyId,
          propertyName: property?.name ?? receivable.propertyId,
          targetLabel: receivable.period,
          period: receivable.period,
          dueDate: receivable.dueDate,
          expectedAmount: receivable.expectedAmount,
          outstandingAmount: receivable.outstandingAmount,
          transactionAmount: amount,
          dateDistanceDays: dateDistance,
          currency: receivable.currency,
          existingPaymentId: payment.id,
          reasons: [
            'existing-manual-payment',
            'exact-amount',
            'same-currency',
            'date-proximity',
            ...(findReceivableLease(property!, receivable) ? ['active-lease' as const] : []),
            ...(propertyContextId ? ['property-context' as const] : []),
          ],
        }];
      });
    });
    if (manualPaymentCandidates.length > 1) return null;
    if (manualPaymentCandidates.length === 1) return manualPaymentCandidates[0];
    // An existing manual receipt with the same bank evidence may still need a
    // period allocation. Do not post a second receipt while that is unresolved.
    if (context.rentPayments.some(payment => payment.source === 'manual' && !linkedPaymentIds.has(payment.id) &&
      payment.currency === transaction.currency && Math.abs(payment.amount - amount) <= 0.01 &&
      daysBetween(payment.receivedDate, transaction.bookingDate) <= MAX_DATE_DISTANCE_DAYS &&
      (!propertyContextId || payment.propertyId === propertyContextId))) return null;

    const candidates = receivableViews.flatMap<Candidate>((receivable) => {
      const property = propertiesById.get(receivable.propertyId);
      const lease = property ? findReceivableLease(property, receivable) : null;
      if (
        receivable.currency !== transaction.currency ||
        receivable.outstandingAmount <= 0 ||
        receivable.status === 'PAID' ||
        !isRentCandidateEligible(property, receivable, transaction) ||
        (propertyContextId && receivable.propertyId !== propertyContextId)
      ) return [];
      const amountMatch = getAmountReason(amount, receivable.outstandingAmount);
      const dateDistance = daysBetween(transaction.bookingDate, receivable.dueDate);
      if (!amountMatch || (explicitRentPeriod ? receivable.period !== explicitRentPeriod : dateDistance > MAX_DATE_DISTANCE_DAYS)) return [];
      const propertyTextMatch = Boolean(property && hasPropertyTextMatch(transaction, property));
      const descriptionMatch = hasRentDescriptionEvidence(transaction, lease);
      const historicalEvidence = lease ? getRentHistoricalPatternEvidence(
        transaction,
        historicalPatterns.rent,
        historicalPatterns.ambiguousRentFingerprints,
        receivable.propertyId,
        lease.id
      ) : null;
      if (
        amountMatch.reason === 'partial-amount' &&
        !descriptionMatch &&
        !propertyTextMatch &&
        !propertyContextId &&
        !historicalEvidence
      ) return [];
      if (explicitRentPeriod && !descriptionMatch && !propertyTextMatch && !propertyContextId && !historicalEvidence) return [];
      return [{
        amountReason: amountMatch.reason,
        hasPropertyTextMatch: propertyTextMatch,
        hasSpecificDescriptionMatch: Boolean(
          lease && hasTokenOverlap(transactionText(transaction), `${lease.name} ${lease.notes ?? ''}`)
        ),
        hasHistoricalPatternMatch: Boolean(historicalEvidence),
        suggestion: {
          targetType: 'rent-receivable',
          targetId: receivable.id,
          propertyId: receivable.propertyId,
          propertyName: property?.name ?? receivable.propertyId,
          targetLabel: receivable.period,
          period: receivable.period,
          dueDate: receivable.dueDate,
          expectedAmount: receivable.expectedAmount,
          outstandingAmount: receivable.outstandingAmount,
          transactionAmount: amount,
          dateDistanceDays: dateDistance,
          currency: receivable.currency,
          reasons: [
            amountMatch.reason,
            'same-currency',
            'date-proximity',
            ...(lease ? ['active-lease' as const] : []),
            ...(descriptionMatch ? ['description-match' as const] : []),
            ...(propertyContextId ? ['property-context' as const] : []),
            ...getHistoricalReasons(historicalEvidence, 'payer'),
          ],
        },
      }];
    });
    return selectConservativeCandidate(candidates);
  }

  const obligationViews = targets.expenseObligationViews;
  const manualPaymentCandidates = obligationViews.flatMap<BankReconciliationSuggestion>((obligation) => {
    const property = propertiesById.get(obligation.propertyId);
    const dateDistance = daysBetween(transaction.bookingDate, obligation.dueDate);
    if (
      obligation.currency !== transaction.currency ||
      !isExpenseRuleEligible(obligation, transaction, context.propertyExpenseRules) ||
      (propertyContextId && obligation.propertyId !== propertyContextId) ||
      dateDistance > MAX_DATE_DISTANCE_DAYS
    ) return [];
    return context.expensePayments.flatMap((payment) => {
      const allocation = payment.allocations[0];
      if (
        payment.source !== 'manual' ||
        linkedPaymentIds.has(payment.id) ||
        payment.currency !== transaction.currency ||
        payment.allocations.length !== 1 ||
        allocation?.obligationId !== obligation.id ||
        Math.abs(payment.amount - amount) > 0.01 ||
        Math.abs(allocation.amount - amount) > 0.01 ||
        daysBetween(transaction.bookingDate, payment.paidDate) > MAX_DATE_DISTANCE_DAYS
      ) return [];
      return [{
        targetType: 'expense-obligation',
        targetId: obligation.id,
        propertyId: obligation.propertyId,
        propertyName: property?.name ?? obligation.propertyId,
        targetLabel: obligation.label,
        period: obligation.period,
        dueDate: obligation.dueDate,
        expectedAmount: obligation.expectedAmount,
        outstandingAmount: obligation.outstandingAmount,
        transactionAmount: amount,
        dateDistanceDays: dateDistance,
        currency: obligation.currency,
        existingPaymentId: payment.id,
        reasons: [
          'existing-manual-payment',
          'exact-amount',
          'same-currency',
          'date-proximity',
          ...(propertyContextId ? ['property-context' as const] : []),
        ],
      }];
    });
  });
  if (manualPaymentCandidates.length > 1) return null;
  if (manualPaymentCandidates.length === 1) return manualPaymentCandidates[0];

  const candidates = obligationViews.flatMap<Candidate>((obligation) => {
    const property = propertiesById.get(obligation.propertyId);
    if (
      obligation.currency !== transaction.currency ||
      obligation.outstandingAmount <= 0 ||
      obligation.status === 'PAID' ||
      !isExpenseRuleEligible(obligation, transaction, context.propertyExpenseRules) ||
      (propertyContextId && obligation.propertyId !== propertyContextId)
    ) return [];
    const historicalCategories: PropertyExpenseCategory[] = obligation.category === 'UTILITIES'
      ? ['UTILITIES', 'ELECTRICITY', 'WATER', 'GAS'] : [obligation.category];
    const learnedCategories = historicalCategories.filter((category) =>
      getExpenseHistoricalPatternEvidence(transaction, historicalPatterns.expense,
        historicalPatterns.ambiguousExpenseFingerprints, obligation.propertyId, category)
    );
    const learnedCategory = learnedCategories.length === 1 ? learnedCategories[0] : null;
    const historicalEvidence = learnedCategory ? getExpenseHistoricalPatternEvidence(
      transaction, historicalPatterns.expense, historicalPatterns.ambiguousExpenseFingerprints,
      obligation.propertyId, learnedCategory
    ) : null;
    const amountMatch = getAmountReason(amount, obligation.outstandingAmount) ??
      (variableExpenseCategories.has(obligation.category) && historicalEvidence
        ? { reason: 'variable-amount' as const, difference: Math.abs(amount - obligation.outstandingAmount) }
        : null);
    const dateDistance = daysBetween(transaction.bookingDate, obligation.dueDate);
    if (!amountMatch || dateDistance > MAX_DATE_DISTANCE_DAYS) return [];
    const descriptionEvidence = getExpenseDescriptionEvidence(transaction, obligation);
    if (!descriptionEvidence.matches && !historicalEvidence) return [];
    const propertyTextMatch = Boolean(property && hasPropertyTextMatch(transaction, property));
    const rule = obligation.expenseRuleId
      ? context.propertyExpenseRules?.find((candidate) => candidate.id === obligation.expenseRuleId)
      : undefined;
    return [{
      amountReason: amountMatch.reason,
      hasPropertyTextMatch: propertyTextMatch,
      hasSpecificDescriptionMatch: descriptionEvidence.isSpecific,
      hasHistoricalPatternMatch: Boolean(historicalEvidence),
      suggestion: {
        targetType: 'expense-obligation',
        targetId: obligation.id,
        propertyId: obligation.propertyId,
        propertyName: property?.name ?? obligation.propertyId,
        targetLabel: obligation.label,
        expenseCategory: learnedCategory ?? obligation.category,
        period: obligation.period,
        dueDate: obligation.dueDate,
        expectedAmount: obligation.expectedAmount,
        outstandingAmount: obligation.outstandingAmount,
        transactionAmount: amount,
        dateDistanceDays: dateDistance,
        currency: obligation.currency,
        reasons: [
          amountMatch.reason,
          'same-currency',
          'date-proximity',
          ...(descriptionEvidence.matches ? ['description-match' as const] : []),
          ...(rule && rule.frequency !== 'ONE_TIME' ? ['recurring-obligation' as const] : []),
          ...(propertyContextId ? ['property-context' as const] : []),
          ...getHistoricalReasons(historicalEvidence, 'merchant'),
        ],
      },
    }];
  });
  const canonical = selectConservativeCandidate(candidates);
  // Only a confirmed expense can teach this exact merchant/description relation.
  // No canonical bill is inferred from that history.
  const learned = historicalPatterns.expense.filter((pattern) =>
    Boolean(getExpenseHistoricalPatternEvidence(
      transaction, historicalPatterns.expense, historicalPatterns.ambiguousExpenseFingerprints,
      pattern.propertyId, pattern.category
    )) && (!propertyContextId || propertyContextId === pattern.propertyId)
  );
  const relations = new Set(learned.map((pattern) => `${pattern.propertyId}|${pattern.category}`));
  if (relations.size > 1) return null;
  if (canonical) {
    const obligation = targets.expenseObligations.find((item) => item.id === canonical.targetId);
    if (relations.size === 1 && obligation) {
      const pattern = learned[0];
      if (obligation.category !== pattern.category &&
        !(obligation.category === 'UTILITIES' && ['ELECTRICITY', 'WATER', 'GAS'].includes(pattern.category))) return null;
      return { ...canonical, expenseCategory: pattern.category };
    }
    return canonical;
  }
  if (candidates.length > 1 || relations.size !== 1) return null;
  const pattern = learned[0];
  const property = propertiesById.get(pattern.propertyId);
  if (!property) return null;
  const evidence = getExpenseHistoricalPatternEvidence(
    transaction, historicalPatterns.expense, historicalPatterns.ambiguousExpenseFingerprints,
    pattern.propertyId, pattern.category
  );
  if (!evidence) return null;
  return {
    targetType: 'expense-obligation', targetId: categorizedTargetId(transaction),
    propertyId: property.id, propertyName: property.name, targetLabel: pattern.category,
    expenseCategory: pattern.category,
    dueDate: transaction.bookingDate, expectedAmount: amount, outstandingAmount: amount,
    transactionAmount: amount, dateDistanceDays: 0, currency: transaction.currency,
    reasons: getHistoricalReasons(evidence, 'merchant'),
  };
};

export const getBankReconciliationView = (
  transaction: BankTransaction,
  reconciliations: BankTransactionReconciliation[],
  context: BankReconciliationContext
): BankReconciliationView => {
  const reconciliation = reconciliations.find((item) => item.bankTransactionId === transaction.id) ?? null;
  if (reconciliation?.duplicateResolution?.status === 'confirmed') {
    if (reconciliation.duplicateResolution.canonicalTransactionId !== transaction.id) {
      return { status: 'duplicate', suggestion: null, reconciliation };
    }
  }
  if (reconciliation?.duplicateResolution?.status === 'conflict') {
    return { status: 'duplicate-review', suggestion: null, reconciliation };
  }
  const duplicateCandidates = findBankTransactionDuplicateCandidates(transaction, context.bankTransactions ?? [], reconciliations);
  if (duplicateCandidates.length) return { status: 'duplicate-review', suggestion: null, reconciliation, duplicateCandidates };
  if (reconciliation?.status === 'matched') {
    const target = reconciliation.targetType === 'rent-receivable'
      ? deriveBankReconciliationTargets(context).rentReceivables.find((item) => item.id === reconciliation.targetId)
      : reconciliation.targetType === 'expense-obligation'
        ? deriveBankReconciliationTargets(context).expenseObligations.find((item) => item.id === reconciliation.targetId)
        : undefined;
    const propertyId = target?.propertyId;
    const payment = reconciliation.paymentId && reconciliation.targetType === 'rent-receivable'
      ? context.rentPayments.find((item) => item.id === reconciliation.paymentId)
      : reconciliation.paymentId && reconciliation.targetType === 'expense-obligation'
        ? context.expensePayments.find((item) => item.id === reconciliation.paymentId)
        : undefined;
    const validDirection = reconciliation.targetType === 'rent-receivable'
      ? transaction.amount > 0
      : reconciliation.targetType === 'expense-obligation' && transaction.amount < 0;
    const validLink = reconciliation.paymentLinkType === 'created-bank-sync'
      ? Boolean(payment && payment.source === 'bank_sync')
      : reconciliation.paymentLinkType === 'linked-manual'
        ? Boolean(payment && payment.source === 'manual')
        : false;
    const validPayment = payment && Math.abs(transaction.amount) === payment.amount &&
      transaction.currency === payment.currency && payment.propertyId === propertyId;
    const validAllocation = payment && payment.allocations.length === 1 &&
      Math.abs(payment.allocations[0].amount - Math.abs(transaction.amount)) <= 0.01 &&
      (reconciliation.targetType === 'rent-receivable'
        ? 'receivableId' in payment.allocations[0] && payment.allocations[0].receivableId === target?.id
        : reconciliation.targetType === 'expense-obligation' &&
          'obligationId' in payment.allocations[0] && payment.allocations[0].obligationId === target?.id);
    if (!target || !propertyId || !context.properties.some((item) => item.id === propertyId) ||
      !validDirection || !validLink || !validPayment || !validAllocation || transaction.pending ||
      (transaction.lifecycleStatus && transaction.lifecycleStatus !== 'active')) {
      return { status: 'unmatched', suggestion: null, reconciliation: null };
    }
  }
  if (
    reconciliation?.status === 'matched' ||
    reconciliation?.status === 'ignored' ||
    reconciliation?.status === 'removed' ||
    reconciliation?.status === 'reversed'
  ) {
    return { status: reconciliation.status, suggestion: null, reconciliation };
  }
  if (transaction.lifecycleStatus === 'removed' || transaction.lifecycleStatus === 'reversed') {
    return { status: transaction.lifecycleStatus, suggestion: null, reconciliation };
  }
  if (transaction.lifecycleStatus === 'reversal') {
    return { status: 'reversed', suggestion: null, reconciliation };
  }
  if (reconciliation?.auditHistory?.slice(-1)[0]?.action === 'reverse') {
    return { status: 'unmatched', suggestion: null, reconciliation };
  }
  if (reconciliation?.classification) return { status: 'unmatched', suggestion: null, reconciliation };
  const learned = matchBankTransactionRules(transaction, context.bankTransactionRules ?? []);
  if (learned.conflictingRuleIds.length) return { status: 'unmatched', suggestion: null, reconciliation, conflictingRuleIds: learned.conflictingRuleIds };
  const account = context.cashAccounts?.find(item => item.id === transaction.cashAccountId);
  const eligible = !context.cashAccounts || Boolean(account && isCashAccountIncludedInPortfolio(account));
  const learningSuggestion = eligible && learned.suggestion && (learned.suggestion.action === 'ignore' ||
    context.properties.some(item => item.id === learned.suggestion?.propertyId)) ? learned.suggestion : null;
  if (learningSuggestion?.action === 'ignore' && learningSuggestion.permanentIgnore) return { status: 'ignored', suggestion: null, reconciliation, learningSuggestion };
  // A saved classification remains a review suggestion; it never posts payments.
  if (learningSuggestion) return { status: 'suggested', suggestion: null, reconciliation, learningSuggestion };
  const suggestion = suggestBankTransactionMatch(transaction, context, reconciliations);
  return {
    status: suggestion ? 'suggested' : 'unmatched',
    suggestion,
    reconciliation,
  };
};

const upsertReconciliation = (
  reconciliations: BankTransactionReconciliation[],
  next: Omit<BankTransactionReconciliation, 'createdAt' | 'updatedAt'>,
  timestamp: string
) => {
  const existing = reconciliations.find((item) => item.bankTransactionId === next.bankTransactionId);
  const value: BankTransactionReconciliation = {
    ...(existing?.auditHistory ? { auditHistory: existing.auditHistory } : {}),
    ...(existing?.duplicateResolution ? { duplicateResolution: existing.duplicateResolution } : {}),
    ...next,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp,
  };
  return [
    ...reconciliations.filter((item) => item.bankTransactionId !== next.bankTransactionId),
    value,
  ];
};

export const confirmBankTransactionMatch = (args: {
  transaction: BankTransaction;
  targetType: BankReconciliationTargetType;
  targetId: string;
  reconciliations: BankTransactionReconciliation[];
  context: BankReconciliationContext;
  timestamp?: string;
  manualPeriodSelection?: boolean;
}) => {
  const existing = args.reconciliations.find((item) => item.bankTransactionId === args.transaction.id);
  if (existing?.status === 'matched') {
    if (getBankReconciliationView(args.transaction, args.reconciliations, args.context).status !== 'matched') return null;
    return {
      reconciliations: args.reconciliations,
      rentReceivables: args.context.rentReceivables,
      rentPayments: args.context.rentPayments,
      expenseObligations: args.context.expenseObligations,
      expensePayments: args.context.expensePayments,
    };
  }
  if (existing && ['ignored', 'removed', 'reversed'].includes(existing.status)) return null;
  const rules = matchBankTransactionRules(args.transaction, args.context.bankTransactionRules ?? []);
  if (rules.conflictingRuleIds.length || rules.suggestion?.action === 'ignore') return null;
  if (findBankTransactionDuplicateCandidates(args.transaction, args.context.bankTransactions ?? [], args.reconciliations).length ||
    existing?.duplicateResolution?.status === 'confirmed' || existing?.duplicateResolution?.status === 'conflict') return null;
  let suggestion = suggestBankTransactionMatch(args.transaction, args.context, args.reconciliations);
  if (args.manualPeriodSelection && args.targetType === 'rent-receivable') {
    const cashAccount = args.context.cashAccounts?.find(item => item.id === args.transaction.cashAccountId);
    const target = deriveBankReconciliationTargets(args.context, { includeHistoricalLeasePeriods: true }).rentReceivableViews.find(item => item.id === args.targetId);
    const property = args.context.properties.find(item => item.id === target?.propertyId);
    const explicitPeriod = getExplicitRentPeriod(args.transaction);
    if (!target || !property || args.transaction.amount <= 0 || args.transaction.pending ||
      getExplicitRentPeriods(args.transaction).length > 1 ||
      (args.transaction.lifecycleStatus && args.transaction.lifecycleStatus !== 'active') ||
      (args.context.cashAccounts && (!cashAccount || !isCashAccountIncludedInPortfolio(cashAccount))) ||
      target.currency !== args.transaction.currency || !isRentCandidateEligible(property, target, args.transaction, true) ||
      (explicitPeriod && explicitPeriod !== target.period) ||
      (getPropertyContextId(args.transaction) && getPropertyContextId(args.transaction) !== target.propertyId)) return null;
    const linkedIds = new Set(args.reconciliations.filter(item => item.status === 'matched').map(item => item.paymentId));
    const manualLinks = args.context.rentPayments.filter(payment => payment.source === 'manual' &&
      !linkedIds.has(payment.id) && payment.propertyId === target.propertyId && payment.leaseId === target.leaseId &&
      payment.currency === target.currency && payment.allocations.length === 1 &&
      payment.allocations[0].receivableId === target.id &&
      Math.abs(payment.amount - args.transaction.amount) <= 0.01 &&
      Math.abs(payment.allocations[0].amount - args.transaction.amount) <= 0.01 &&
      daysBetween(payment.receivedDate, args.transaction.bookingDate) <= MAX_DATE_DISTANCE_DAYS);
    if (manualLinks.length > 1 || (!manualLinks.length && target.outstandingAmount + 0.01 < args.transaction.amount) ||
      (!manualLinks.length && args.context.rentPayments.some(payment => payment.source === 'manual' &&
        !linkedIds.has(payment.id) && payment.propertyId === target.propertyId &&
        payment.currency === target.currency && Math.abs(payment.amount - args.transaction.amount) <= 0.01 &&
        daysBetween(payment.receivedDate, args.transaction.bookingDate) <= MAX_DATE_DISTANCE_DAYS))) return null;
    suggestion = { targetType: 'rent-receivable', targetId: target.id, propertyId: target.propertyId,
      propertyName: property.name, targetLabel: target.period, period: target.period, dueDate: target.dueDate,
      expectedAmount: target.expectedAmount, outstandingAmount: target.outstandingAmount,
      transactionAmount: args.transaction.amount, dateDistanceDays: daysBetween(args.transaction.bookingDate, target.dueDate),
      currency: target.currency, existingPaymentId: manualLinks[0]?.id,
      reasons: ['same-currency', ...(manualLinks.length ? ['existing-manual-payment' as const] : [])] };
  }
  if (!suggestion || suggestion.targetType !== args.targetType || suggestion.targetId !== args.targetId) {
    return null;
  }
  if (suggestion.targetId === categorizedTargetId(args.transaction)) {
    const patterns = extractConfirmedBankTransactionPatterns(args.context, args.reconciliations);
    const pattern = patterns.expense.find((item) =>
      item.propertyId === suggestion.propertyId &&
      getExpenseHistoricalPatternEvidence(args.transaction, patterns.expense,
        patterns.ambiguousExpenseFingerprints, item.propertyId, item.category)
    );
    return pattern ? categorizeBankTransaction({
      transaction: args.transaction, propertyId: pattern.propertyId, category: pattern.category,
      reconciliations: args.reconciliations, context: args.context, timestamp: args.timestamp,
    }) : null;
  }

  const timestamp = args.timestamp ?? new Date().toISOString();
  const paymentId = suggestion.existingPaymentId ?? `bank-payment:${encodeURIComponent(args.transaction.id)}`;
  if (!suggestion.existingPaymentId &&
    (args.context.rentPayments.some(payment => payment.id === paymentId) ||
      args.context.expensePayments.some(payment => payment.id === paymentId))) return null;
  let rentPayments = args.context.rentPayments;
  let expensePayments = args.context.expensePayments;
  let rentReceivables = args.context.rentReceivables;
  let expenseObligations = args.context.expenseObligations;
  const targets = deriveBankReconciliationTargets(args.context, {
    includeHistoricalLeasePeriods: args.manualPeriodSelection && args.targetType === 'rent-receivable',
  });

  if (suggestion.targetType === 'rent-receivable') {
    const receivable = targets.rentReceivables.find((item) => item.id === suggestion.targetId);
    if (!receivable) return null;
    if (!rentReceivables.some((item) => item.id === receivable.id)) {
      rentReceivables = [...rentReceivables, receivable];
    }
    if (!suggestion.existingPaymentId && !rentPayments.some((payment) => payment.id === paymentId)) {
      rentPayments = [...rentPayments, {
        ...createManualRentPayment({
          id: paymentId,
          receivable,
          receivedDate: args.transaction.bookingDate,
          amount: Math.abs(args.transaction.amount),
          reference: args.transaction.externalTransactionId,
          note: `Bank transaction ${args.transaction.id}`,
          createdAt: timestamp,
        }),
        source: 'bank_sync',
      }];
    }
  } else {
    const obligation = targets.expenseObligations.find((item) => item.id === suggestion.targetId);
    if (!obligation) return null;
    if (!expenseObligations.some((item) => item.id === obligation.id)) {
      expenseObligations = [...expenseObligations, obligation];
    }
    if (!suggestion.existingPaymentId && !expensePayments.some((payment) => payment.id === paymentId)) {
      expensePayments = [...expensePayments, {
        ...createManualExpensePayment({
          id: paymentId,
          obligation,
          paidDate: args.transaction.bookingDate,
          amount: Math.abs(args.transaction.amount),
          reference: args.transaction.externalTransactionId,
          note: `Bank transaction ${args.transaction.id}`,
          createdAt: timestamp,
        }),
        source: 'bank_sync',
      }];
    }
  }

  return {
    reconciliations: upsertReconciliation(args.reconciliations, {
      bankTransactionId: args.transaction.id,
      status: 'matched',
      targetType: suggestion.targetType,
      targetId: suggestion.targetId,
      ...(suggestion.targetType === 'expense-obligation'
        ? { expenseCategory: suggestion.expenseCategory ??
            targets.expenseObligations.find((item) => item.id === suggestion.targetId)?.category }
        : {}),
      paymentId,
      paymentLinkType: suggestion.existingPaymentId ? 'linked-manual' : 'created-bank-sync',
    }, timestamp),
    rentReceivables,
    rentPayments,
    expenseObligations,
    expensePayments,
  };
};

/** An explicit one-off classification. Never changes a recurring rule or invents future bills. */
export const categorizeBankTransaction = (args: {
  transaction: BankTransaction;
  propertyId: string;
  category: PropertyExpenseCategory;
  reconciliations: BankTransactionReconciliation[];
  context: BankReconciliationContext;
  timestamp?: string;
}) => {
  const { transaction, context } = args;
  const property = context.properties.find((item) => item.id === args.propertyId);
  const account = context.cashAccounts?.find((item) => item.id === transaction.cashAccountId);
  const existing = args.reconciliations.find((item) => item.bankTransactionId === transaction.id);
  if (!property || transaction.amount >= 0 || transaction.pending ||
    (transaction.lifecycleStatus && transaction.lifecycleStatus !== 'active') ||
    (context.cashAccounts && (!account || !isCashAccountIncludedInPortfolio(account))) ||
    existing?.status === 'ignored' || existing?.status === 'removed' || existing?.status === 'reversed' ||
    existing?.duplicateResolution?.status === 'confirmed' || existing?.duplicateResolution?.status === 'conflict' ||
    findBankTransactionDuplicateCandidates(transaction, context.bankTransactions ?? [], args.reconciliations).length) return null;
  const previousObligation = existing?.targetType === 'expense-obligation'
    ? context.expenseObligations.find((item) => item.id === existing.targetId) : undefined;
  if (existing?.status === 'matched' && previousObligation?.propertyId === args.propertyId &&
    (existing.expenseCategory ?? previousObligation.category) === args.category) return {
    reconciliations: args.reconciliations, rentReceivables: context.rentReceivables,
    rentPayments: context.rentPayments, expenseObligations: context.expenseObligations,
    expensePayments: context.expensePayments,
  };
  // A rent match cannot be recategorized as a debit; direction validation above
  // also protects legacy/corrupt links.
  if (existing?.status === 'matched' && existing.targetType !== 'expense-obligation') return null;
  const previousOneTimeId = categorizedTargetId(transaction);
  if (existing?.status === 'matched' && previousObligation?.id === previousOneTimeId &&
    context.expensePayments.some((payment) => payment.id !== existing.paymentId &&
      payment.allocations.some((allocation) => allocation.obligationId === previousOneTimeId))) return null;

  const undone = unmatchBankTransaction({ bankTransactionId: transaction.id,
    reconciliations: args.reconciliations, rentPayments: context.rentPayments,
    expensePayments: context.expensePayments });
  const obligations = context.expenseObligations.filter((item) => item.id !== previousOneTimeId);
  const currentContext = { ...context, expenseObligations: obligations, expensePayments: undone.expensePayments };
  const derived = deriveBankReconciliationTargets(currentContext);
  const matchesCategory = (category: PropertyExpenseCategory) => category === args.category ||
    (category === 'UTILITIES' && ['ELECTRICITY', 'WATER', 'GAS'].includes(args.category));
  const linkedIds = new Set(undone.reconciliations.filter((item) => item.status === 'matched')
    .map((item) => item.paymentId));
  const manualLinks = derived.expenseObligations.flatMap((item) => {
    if (item.propertyId !== property.id || !matchesCategory(item.category) ||
      item.currency !== transaction.currency ||
      !isExpenseRuleEligible(item, transaction, context.propertyExpenseRules) ||
      daysBetween(item.dueDate, transaction.bookingDate) > MAX_DATE_DISTANCE_DAYS) return [];
    return undone.expensePayments.filter((payment) => payment.source === 'manual' &&
      !linkedIds.has(payment.id) && payment.propertyId === property.id &&
      payment.currency === transaction.currency &&
      payment.allocations.length === 1 && payment.allocations[0].obligationId === item.id &&
      Math.abs(payment.amount - Math.abs(transaction.amount)) <= 0.01 &&
      Math.abs(payment.allocations[0].amount - Math.abs(transaction.amount)) <= 0.01 &&
      daysBetween(payment.paidDate, transaction.bookingDate) <= MAX_DATE_DISTANCE_DAYS
    ).map((payment) => ({ obligation: item, payment }));
  });
  if (manualLinks.length > 1) return null;
  const candidates = derived.expenseObligationViews.filter((item) =>
    item.id !== previousOneTimeId && item.propertyId === property.id &&
    matchesCategory(item.category) &&
    item.currency === transaction.currency && item.outstandingAmount >= Math.abs(transaction.amount) - 0.01 &&
    daysBetween(transaction.bookingDate, item.dueDate) <= MAX_DATE_DISTANCE_DAYS &&
    isExpenseRuleEligible(item, transaction, context.propertyExpenseRules)
  );
  const target = manualLinks[0]?.obligation ?? (candidates.length === 1
    ? derived.expenseObligations.find((item) => item.id === candidates[0].id)
    : undefined);
  // Ambiguous configured bills are never selected by a confirmation of just
  // property/category; retain the classification as a one-off instead.
  const obligation = target ?? createOneTimeExpenseObligation({
    id: previousOneTimeId, propertyId: property.id, category: args.category,
    label: args.category, expectedAmount: Math.abs(transaction.amount),
    currency: transaction.currency, dueDate: transaction.bookingDate,
  });
  const timestamp = args.timestamp ?? new Date().toISOString();
  const paymentId = manualLinks[0]?.payment.id ?? `bank-payment:${encodeURIComponent(transaction.id)}`;
  const payment = { ...createManualExpensePayment({
    id: paymentId, obligation, paidDate: transaction.bookingDate,
    amount: Math.abs(transaction.amount), createdAt: timestamp,
  }), source: 'bank_sync' as const };
  return {
    reconciliations: upsertReconciliation(undone.reconciliations, {
      bankTransactionId: transaction.id, status: 'matched', targetType: 'expense-obligation',
      targetId: obligation.id, expenseCategory: args.category,
      paymentId, paymentLinkType: manualLinks.length ? 'linked-manual' : 'created-bank-sync',
    }, timestamp),
    rentReceivables: context.rentReceivables,
    rentPayments: context.rentPayments,
    expenseObligations: obligations.some((item) => item.id === obligation.id) ? obligations : [...obligations, obligation],
    expensePayments: manualLinks.length ? undone.expensePayments
      : [...undone.expensePayments.filter((item) => item.id !== paymentId), payment],
  };
};

export const ignoreBankTransaction = (
  reconciliations: BankTransactionReconciliation[],
  bankTransactionId: string,
  timestamp = new Date().toISOString()
) => upsertReconciliation(reconciliations, {
  bankTransactionId,
  status: 'ignored',
  targetType: null,
  targetId: null,
  paymentId: null,
}, timestamp);

export const unmatchBankTransaction = (args: {
  bankTransactionId: string;
  reconciliations: BankTransactionReconciliation[];
  rentPayments: RentPayment[];
  expensePayments: ExpensePayment[];
  expenseObligations?: ExpenseObligation[];
}) => {
  const reconciliation = args.reconciliations.find(
    (item) => item.bankTransactionId === args.bankTransactionId &&
      (item.status === 'matched' || (item.status === 'ignored' && item.ignoredByRuleId))
  );
  if (!reconciliation) {
    return {
      reconciliations: args.reconciliations,
      rentPayments: args.rentPayments,
      expensePayments: args.expensePayments,
      expenseObligations: args.expenseObligations,
    };
  }

  const paymentId = reconciliation.paymentId;
  const filteredRentPayments = reconciliation.paymentLinkType !== 'linked-manual' &&
    reconciliation.targetType === 'rent-receivable' && paymentId
    ? args.rentPayments.filter(
        (payment) => payment.id !== paymentId || payment.source !== 'bank_sync'
      )
    : args.rentPayments;
  const filteredExpensePayments = reconciliation.paymentLinkType !== 'linked-manual' &&
    reconciliation.targetType === 'expense-obligation' && paymentId
    ? args.expensePayments.filter(
        (payment) => payment.id !== paymentId || payment.source !== 'bank_sync'
      )
    : args.expensePayments;
  return {
    reconciliations: reconciliation.automation || reconciliation.ignoredByRuleId ? args.reconciliations.map((item) => item !== reconciliation ? item : {
      ...item, status: 'unmatched' as const, targetId: null, targetType: null, paymentId: null,
      historicalPaymentId: item.paymentId, historicalPaymentLinkType: item.paymentLinkType,
      paymentLinkType: null, updatedAt: new Date().toISOString(),
      ...(item.automation ? { automation: { ...item.automation, reversedAt: new Date().toISOString() } } : {}),
      auditHistory: [...(item.auditHistory ?? []), { action: 'reverse' as const, timestamp: new Date().toISOString(),
        ruleId: item.automation?.ruleId ?? item.ignoredByRuleId!, paymentId: item.paymentId }],
    }) : args.reconciliations.filter((item) => item.bankTransactionId !== args.bankTransactionId),
    rentPayments: filteredRentPayments.length === args.rentPayments.length
      ? args.rentPayments
      : filteredRentPayments,
    expensePayments: filteredExpensePayments.length === args.expensePayments.length
      ? args.expensePayments
      : filteredExpensePayments,
    expenseObligations: args.expenseObligations?.filter((obligation) =>
      obligation.id !== `bank-expense:${encodeURIComponent(args.bankTransactionId)}` ||
      filteredExpensePayments.some((payment) => payment.allocations.some((allocation) => allocation.obligationId === obligation.id))
    ),
  };
};

export const applyBankTransactionLifecycleToReconciliation = (args: {
  lifecycleEvents: BankTransactionLifecycleEvent[];
  reconciliations: BankTransactionReconciliation[];
  rentPayments: RentPayment[];
  expensePayments: ExpensePayment[];
  expenseObligations?: ExpenseObligation[];
  timestamp?: string;
}) => {
  let reconciliations = args.reconciliations;
  let rentPayments = args.rentPayments;
  let expensePayments = args.expensePayments;
  let expenseObligations = args.expenseObligations;
  const timestamp = args.timestamp ?? new Date().toISOString();

  for (const event of args.lifecycleEvents) {
    const reconciliation = reconciliations.find(
      (item) => item.bankTransactionId === event.bankTransactionId
    );
    if (!reconciliation) continue;

    const removesCreatedBankPayment = Boolean(
      reconciliation.status === 'matched' &&
      reconciliation.paymentId &&
      reconciliation.paymentLinkType !== 'linked-manual'
    );
    if (removesCreatedBankPayment) {
      if (reconciliation.targetType === 'rent-receivable') {
        rentPayments = rentPayments.filter(
          (payment) => payment.id !== reconciliation.paymentId || payment.source !== 'bank_sync'
        );
      } else if (reconciliation.targetType === 'expense-obligation') {
        expensePayments = expensePayments.filter(
          (payment) => payment.id !== reconciliation.paymentId || payment.source !== 'bank_sync'
        );
        expenseObligations = expenseObligations?.filter((obligation) =>
          obligation.id !== `bank-expense:${encodeURIComponent(event.bankTransactionId)}` ||
          expensePayments.some((payment) => payment.allocations.some((allocation) => allocation.obligationId === obligation.id))
        );
      }
    }

    const nextStatus = reconciliation.status === 'ignored'
      ? 'ignored'
      : event.reason === 'provider-removed' ? 'removed' : 'reversed';
    const alreadyApplied = reconciliation.status === nextStatus &&
      reconciliation.lifecycleReason === event.reason &&
      (reconciliation.lifecycleTransactionId ?? null) === (event.relatedBankTransactionId ?? null);
    if (alreadyApplied) continue;
    reconciliations = reconciliations.map((item) => item.bankTransactionId === event.bankTransactionId ? {
      ...item,
      status: nextStatus,
      ...(removesCreatedBankPayment ? {
        paymentId: null,
        paymentLinkType: null,
        historicalPaymentId: reconciliation.historicalPaymentId ?? reconciliation.paymentId,
        historicalPaymentLinkType:
          reconciliation.historicalPaymentLinkType ??
          reconciliation.paymentLinkType ??
          'created-bank-sync',
      } : {}),
      lifecycleReason: event.reason,
      ...(item.automation ? { automation: { ...item.automation, reversedAt: timestamp },
        auditHistory: [...(item.auditHistory ?? []), { action: 'reverse' as const, timestamp,
          ruleId: item.automation.ruleId, paymentId: reconciliation.paymentId }] } : {}),
      lifecycleTransactionId: event.relatedBankTransactionId ?? null,
      updatedAt: timestamp,
    } : item);
  }

  return { reconciliations, rentPayments, expensePayments, expenseObligations };
};

/** Persist invalid matches as unmatched while retaining their payment provenance. */
export const invalidateBankTransactionMatches = (args: {
  bankTransactionIds: string[];
  reconciliations: BankTransactionReconciliation[];
  rentPayments: RentPayment[];
  expensePayments: ExpensePayment[];
  expenseObligations?: ExpenseObligation[];
  timestamp?: string;
}) => {
  const ids = new Set(args.bankTransactionIds);
  const invalid = args.reconciliations.filter((item) => ids.has(item.bankTransactionId) && item.status === 'matched');
  if (!invalid.length) return { reconciliations: args.reconciliations, rentPayments: args.rentPayments,
    expensePayments: args.expensePayments, expenseObligations: args.expenseObligations };
  const reversed = applyBankTransactionLifecycleToReconciliation({
    lifecycleEvents: invalid.map((item) => ({ bankTransactionId: item.bankTransactionId, reason: 'provider-reversed' as const })),
    reconciliations: args.reconciliations, rentPayments: args.rentPayments,
    expensePayments: args.expensePayments, expenseObligations: args.expenseObligations, timestamp: args.timestamp,
  });
  const invalidById = new Map(invalid.map((item) => [item.bankTransactionId, item]));
  return { ...reversed, reconciliations: reversed.reconciliations.map((item) => {
    const previous = invalidById.get(item.bankTransactionId);
    if (!previous) return item;
    return { ...item, status: 'unmatched' as const, targetType: null, targetId: null,
      paymentId: null, paymentLinkType: null,
      historicalPaymentId: previous.historicalPaymentId ?? previous.paymentId ?? null,
      historicalPaymentLinkType: previous.historicalPaymentLinkType ?? previous.paymentLinkType ?? null,
      lifecycleReason: null, lifecycleTransactionId: null };
  }) };
};


/** Save a user's classification/ignore choice without creating financial records. */
export const recordBankTransactionLearningDecision = (args: {
  transaction: BankTransaction; reconciliations: BankTransactionReconciliation[];
  rules: BankTransactionClassificationRule[]; context: BankReconciliationContext;
  action: 'classify' | 'ignore'; choice: BankTransactionLearningChoice;
  propertyId?: string; category?: BankTransactionCategory; recurring?: boolean; timestamp?: string;
}) => {
  const { transaction, context } = args;
  const previous = args.reconciliations.find(item => item.bankTransactionId === transaction.id);
  const account = context.cashAccounts?.find(item => item.id === transaction.cashAccountId);
  if (transaction.pending || !Number.isFinite(transaction.amount) || transaction.amount === 0 ||
    (transaction.lifecycleStatus && transaction.lifecycleStatus !== 'active') || transaction.reversedByBankTransactionId ||
    (context.cashAccounts && (!account || !isCashAccountIncludedInPortfolio(account))) ||
    (previous && ['matched', 'removed', 'reversed'].includes(previous.status)) ||
    (previous?.status === 'ignored' && args.action !== 'ignore') ||
    previous?.duplicateResolution?.status === 'conflict' || previous?.duplicateResolution?.status === 'confirmed' ||
    findBankTransactionDuplicateCandidates(transaction, context.bankTransactions ?? [], args.reconciliations).length ||
    (args.choice === 'always-ignore' && args.action !== 'ignore')) return null;
  if (args.action === 'classify' && (!context.properties.some(item => item.id === args.propertyId) ||
    !args.category || !BANK_TRANSACTION_CATEGORIES.includes(args.category) || (transaction.amount > 0 ? !['RENT', 'OTHER_INCOME'].includes(args.category) : ['RENT', 'OTHER_INCOME'].includes(args.category)))) return null;
  const timestamp = args.timestamp ?? new Date().toISOString();
  const rule = args.choice === 'once' ? null : createBankTransactionRule({
    transaction, action: args.action, propertyId: args.propertyId, category: args.category,
    recurring: args.recurring, permanentIgnore: args.choice === 'always-ignore', timestamp,
  });
  const next: BankTransactionReconciliation = {
    ...previous, bankTransactionId: transaction.id,
    status: args.action === 'ignore' ? 'ignored' : 'unmatched',
    classification: args.action === 'classify' ? { propertyId: args.propertyId!, category: args.category!, recurring: args.recurring ?? false } : undefined,
    createdAt: previous?.createdAt ?? timestamp, updatedAt: timestamp,
  };
  return {
    reconciliations: [...args.reconciliations.filter(item => item.bankTransactionId !== transaction.id), next],
    rules: rule ? [...args.rules, rule] : args.rules,
  };
};


/** Persist permanent ignore decisions on import. Classification rules only suggest. */
export const applyPermanentBankTransactionIgnores = (
  transactions: BankTransaction[], reconciliations: BankTransactionReconciliation[],
  rules: BankTransactionClassificationRule[], context: BankReconciliationContext
) => {
  let next = reconciliations;
  for (const transaction of transactions) {
    const prior = next.find(item => item.bankTransactionId === transaction.id);
    if (prior && (prior.status !== 'unmatched' || prior.classification || prior.automation ||
      prior.auditHistory?.some(event => event.action === 'reverse'))) continue;
    const view = getBankReconciliationView(transaction, next, { ...context, bankTransactions: transactions, bankTransactionRules: rules });
    if (view.learningSuggestion?.action !== 'ignore' || !view.learningSuggestion.permanentIgnore) continue;
    const matchingRules = rules.filter(rule => matchBankTransactionRules(transaction, [rule]).suggestion);
    if (matchingRules.some(rule => rule.action !== 'ignore' || rule.permanentIgnore !== true)) continue;
    const timestamp = new Date().toISOString();
    next = [...next.filter(item => item.bankTransactionId !== transaction.id), {
      ...prior, bankTransactionId: transaction.id, status: 'ignored', ignoredByRuleId: view.learningSuggestion.ruleId,
      auditHistory: [...(prior?.auditHistory ?? []), { action: 'automatic-ignore', timestamp, ruleId: view.learningSuggestion.ruleId }],
      createdAt: prior?.createdAt ?? timestamp, updatedAt: timestamp,
    }];
  }
  return next;
};

/** Apply only transactions still eligible in the saved rule preview, rechecking after each posting. */
export const applySelectedHistoricalClassification = (args: {
  ruleId: string;
  transactionIds: string[];
  reconciliations: BankTransactionReconciliation[];
  context: BankReconciliationContext;
  timestamp?: string;
}) => {
  let context = args.context;
  let reconciliations = args.reconciliations;
  let posted = 0;
  let review = 0;
  for (const id of [...new Set(args.transactionIds)]) {
    const transaction = context.bankTransactions?.find(item => item.id === id);
    if (!transaction || transaction.pending ||
      (transaction.lifecycleStatus && transaction.lifecycleStatus !== 'active')) { review++; continue; }
    const view = getBankReconciliationView(transaction, reconciliations, context);
    const rule = view.learningSuggestion;
    if (!['unmatched', 'suggested'].includes(view.status) || view.conflictingRuleIds?.length ||
      rule?.ruleId !== args.ruleId || rule.action !== 'classify' || !rule.propertyId || !rule.category) {
      review++; continue;
    }
    let result: ReturnType<typeof confirmBankTransactionMatch> = null;
    if (transaction.amount < 0 && !['RENT', 'OTHER_INCOME'].includes(rule.category)) {
      result = categorizeBankTransaction({ transaction, propertyId: rule.propertyId,
        category: rule.category as PropertyExpenseCategory, reconciliations, context, timestamp: args.timestamp });
    } else if (transaction.amount > 0 && rule.category === 'RENT') {
      const match = suggestBankTransactionMatch(transaction, context, reconciliations);
      if (match?.targetType === 'rent-receivable' && match.propertyId === rule.propertyId) {
        result = confirmBankTransactionMatch({ transaction, targetType: match.targetType, targetId: match.targetId,
          reconciliations, context, timestamp: args.timestamp });
      }
    }
    if (!result) { review++; continue; }
    reconciliations = result.reconciliations;
    context = { ...context, rentReceivables: result.rentReceivables, rentPayments: result.rentPayments,
      expenseObligations: result.expenseObligations, expensePayments: result.expensePayments };
    posted++;
  }
  return { posted, review, reconciliations, rentReceivables: context.rentReceivables,
    rentPayments: context.rentPayments, expenseObligations: context.expenseObligations,
    expensePayments: context.expensePayments };
};
