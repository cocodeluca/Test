import type {
  BankConnection,
  BankTransaction,
  BankTransactionReconciliation,
  BankTransactionSyncState,
  CashAccount,
  ExpensePayment,
  ExpenseObligation,
  RentPayment,
} from '../types';
import {
  canRefreshBankConnection,
  deactivateLinkedCashAccountsForConnection,
  getLinkedCashAccountIdentity,
  upsertLinkedCashAccounts,
} from './cashAccounts';
import {
  applyBankTransactionProviderLifecycle,
  type ProviderRemovedTransactionRecord,
  upsertBankTransactionSyncState,
} from './bankTransactions';
import { applyBankTransactionLifecycleToReconciliation } from './bankReconciliation';

export interface BankingConnectionOperationState {
  cashAccounts: CashAccount[];
  bankConnections: BankConnection[];
  bankTransactions: BankTransaction[];
  bankTransactionReconciliations: BankTransactionReconciliation[];
  bankTransactionSyncStates: BankTransactionSyncState[];
  rentPayments: RentPayment[];
  expensePayments: ExpensePayment[];
  expenseObligations?: ExpenseObligation[];
}

export type BankConnectionDeletionBlockReason =
  | 'not-found'
  | 'not-disconnected'
  | 'dependent-history';

export type BankConnectionDeletionEligibility =
  | { eligible: true; connection: BankConnection }
  | {
    eligible: false;
    reason: BankConnectionDeletionBlockReason;
    connection: BankConnection | null;
    dependencies?: {
      activeLinkedAccounts: number;
      bankTransactions: number;
      reconciliations: number;
      rentPayments: number;
      expensePayments: number;
    };
  };

export type SandboxConnectionCleanupBlockReason =
  | 'not-found'
  | 'not-disconnected'
  | 'not-plaid-sandbox'
  | 'not-disposable-test-provider'
  | 'ambiguous-dependency';

export type DisposableTestConnectionKind = 'plaid-sandbox' | 'internal-mock';

export interface SandboxConnectionCleanupDependencies {
  sandboxOwnedDisposable: {
    cashAccountIds: string[];
    bankTransactionIds: string[];
    reconciliationTransactionIds: string[];
    bankTransactionSyncStateIds: string[];
    rentPaymentIds: string[];
    expensePaymentIds: string[];
    expenseObligationIds: string[];
    learnedPatternEvidenceTransactionIds: string[];
    providerConnectionIds: string[];
  };
  canonicalPreserved: {
    rentReceivableIds: string[];
    expenseObligationIds: string[];
  };
  canonicalUnlinked: {
    rentPaymentIds: string[];
    expensePaymentIds: string[];
  };
  ambiguous: string[];
}

export type SandboxConnectionCleanupAudit =
  | {
    eligible: true;
    connection: BankConnection;
    dependencies: SandboxConnectionCleanupDependencies;
  }
  | {
    eligible: false;
    reason: SandboxConnectionCleanupBlockReason;
    connection: BankConnection | null;
    dependencies: SandboxConnectionCleanupDependencies;
  };

export type SandboxConnectionCleanupResult =
  | {
    ok: true;
    changed: boolean;
    state: BankingConnectionOperationState;
    audit: SandboxConnectionCleanupAudit;
  }
  | {
    ok: false;
    changed: false;
    state: BankingConnectionOperationState;
    audit: SandboxConnectionCleanupAudit;
  };

const emptySandboxCleanupDependencies = (): SandboxConnectionCleanupDependencies => ({
  sandboxOwnedDisposable: {
    cashAccountIds: [],
    bankTransactionIds: [],
    reconciliationTransactionIds: [],
    bankTransactionSyncStateIds: [],
    rentPaymentIds: [],
    expensePaymentIds: [],
    expenseObligationIds: [],
    learnedPatternEvidenceTransactionIds: [],
    providerConnectionIds: [],
  },
  canonicalPreserved: {
    rentReceivableIds: [],
    expenseObligationIds: [],
  },
  canonicalUnlinked: {
    rentPaymentIds: [],
    expensePaymentIds: [],
  },
  ambiguous: [],
});

const effectivePlaidEnvironment = (
  providerName: BankConnection['providerName'],
  environment: BankConnection['providerEnvironment'] | undefined
) => providerName === 'plaid' ? environment ?? 'sandbox' : environment ?? null;

export const getDisposableTestConnectionKind = (
  connection: Pick<BankConnection, 'providerName' | 'providerEnvironment'>
): DisposableTestConnectionKind | null => {
  if (
    connection.providerName === 'plaid' &&
    effectivePlaidEnvironment(connection.providerName, connection.providerEnvironment) === 'sandbox'
  ) {
    return 'plaid-sandbox';
  }
  if (
    connection.providerName === 'mock-bank' &&
    effectivePlaidEnvironment(connection.providerName, connection.providerEnvironment) === null
  ) {
    return 'internal-mock';
  }
  return null;
};

const matchesDisposableTestProvider = (
  providerName: BankConnection['providerName'],
  providerEnvironment: BankConnection['providerEnvironment'] | undefined,
  kind: DisposableTestConnectionKind
) => kind === 'plaid-sandbox'
  ? providerName === 'plaid' && effectivePlaidEnvironment(providerName, providerEnvironment) === 'sandbox'
  : providerName === 'mock-bank' && effectivePlaidEnvironment(providerName, providerEnvironment) === null;

const uniqueSorted = (values: Iterable<string>) => [...new Set(values)].sort();

const upsertConnection = (
  connections: BankConnection[],
  connection: BankConnection
) => connections.some((item) => item.id === connection.id)
  ? connections.map((item) => (item.id === connection.id ? connection : item))
  : [...connections, connection];

export const applyBankConnectionAccountResult = (
  state: BankingConnectionOperationState,
  connection: BankConnection,
  incomingAccounts: CashAccount[]
): BankingConnectionOperationState => {
  const cashAccounts = upsertLinkedCashAccounts(state.cashAccounts, incomingAccounts);
  const linkedAccountIds = incomingAccounts
    .map((candidate) => {
      const identity = getLinkedCashAccountIdentity(candidate);
      return cashAccounts.find((account) => getLinkedCashAccountIdentity(account) === identity)?.id;
    })
    .filter((id): id is string => Boolean(id));
  const nextConnection = { ...connection, linkedAccountIds };

  return {
    ...state,
    cashAccounts,
    bankConnections: upsertConnection(state.bankConnections, nextConnection),
  };
};

export const applyRecoveredBankConnectionResults = (
  state: Pick<BankingConnectionOperationState, 'cashAccounts' | 'bankConnections'>,
  results: Array<{ connection: BankConnection; accounts: CashAccount[] }>
) => results.reduce(
  (current, result) => {
    const cashAccounts = upsertLinkedCashAccounts(current.cashAccounts, result.accounts);
    const linkedAccountIds = result.accounts
      .map((candidate) => {
        const identity = getLinkedCashAccountIdentity(candidate);
        return cashAccounts.find(
          (account) => getLinkedCashAccountIdentity(account) === identity
        )?.id;
      })
      .filter((id): id is string => Boolean(id));
    return {
      cashAccounts,
      bankConnections: upsertConnection(current.bankConnections, {
        ...result.connection,
        linkedAccountIds,
      }),
    };
  },
  state
);

export const applyBankConnectionTransactionResult = (
  state: BankingConnectionOperationState,
  args: {
    connection: BankConnection;
    incomingTransactions: BankTransaction[];
    removedTransactions?: ProviderRemovedTransactionRecord[];
    syncedAt: string;
  }
): BankingConnectionOperationState => {
  const lifecycle = applyBankTransactionProviderLifecycle({
    existingTransactions: state.bankTransactions,
    incomingTransactions: args.incomingTransactions,
    removedTransactions: args.removedTransactions,
    providerName: args.connection.providerName,
    providerEnvironment: args.connection.providerEnvironment,
    connectionId: args.connection.id,
    syncedAt: args.syncedAt,
  });
  const reconciliationLifecycle = applyBankTransactionLifecycleToReconciliation({
    lifecycleEvents: lifecycle.lifecycleEvents,
    reconciliations: state.bankTransactionReconciliations,
    rentPayments: state.rentPayments,
    expensePayments: state.expensePayments,
    expenseObligations: state.expenseObligations,
    timestamp: args.syncedAt,
  });

  return {
    ...state,
    bankTransactions: lifecycle.transactions,
    bankTransactionReconciliations: reconciliationLifecycle.reconciliations,
    rentPayments: reconciliationLifecycle.rentPayments,
    expensePayments: reconciliationLifecycle.expensePayments,
    expenseObligations: reconciliationLifecycle.expenseObligations,
    bankTransactionSyncStates: upsertBankTransactionSyncState(
      state.bankTransactionSyncStates,
      {
        connectionId: args.connection.id,
        providerName: args.connection.providerName,
        providerEnvironment: args.connection.providerEnvironment,
        syncStatus: 'success',
        syncedAt: args.syncedAt,
      }
    ),
  };
};

export const applyBankConnectionSyncFailure = (
  state: BankingConnectionOperationState,
  args: {
    connection: BankConnection;
    errorMessage: string;
    errorCode?: string | null;
    syncedAt: string;
  }
): BankingConnectionOperationState => ({
  ...state,
  bankTransactionSyncStates: upsertBankTransactionSyncState(
    state.bankTransactionSyncStates,
    {
      connectionId: args.connection.id,
      providerName: args.connection.providerName,
      providerEnvironment: args.connection.providerEnvironment,
      syncStatus: 'error',
      errorMessage: args.errorMessage,
      errorCode: args.errorCode,
      syncedAt: args.syncedAt,
    }
  ),
});

export const applyBankConnectionDisconnect = (
  state: BankingConnectionOperationState,
  disconnectedConnection: BankConnection,
  timestamp = new Date().toISOString()
): BankingConnectionOperationState => ({
  ...state,
  bankConnections: upsertConnection(state.bankConnections, disconnectedConnection),
  cashAccounts: deactivateLinkedCashAccountsForConnection(
    state.cashAccounts,
    disconnectedConnection.id,
    timestamp
  ),
});

export const getBankConnectionDeletionEligibility = (
  state: BankingConnectionOperationState,
  connectionId: string
): BankConnectionDeletionEligibility => {
  const connection = state.bankConnections.find((item) => item.id === connectionId) ?? null;
  if (!connection) return { eligible: false, reason: 'not-found', connection };
  if (connection.connectionStatus !== 'disconnected') {
    return { eligible: false, reason: 'not-disconnected', connection };
  }

  const connectionAccountIds = new Set(
    state.cashAccounts
      .filter((account) => account.sourceType === 'linked' && account.connectionId === connectionId)
      .map((account) => account.id)
  );
  const activeLinkedAccountCount = state.cashAccounts.filter(
    (account) =>
      account.sourceType === 'linked' &&
      account.connectionId === connectionId &&
      account.status !== 'inactive'
  ).length;
  const dependentTransactions = state.bankTransactions.filter(
    (transaction) =>
      transaction.connectionId === connectionId || connectionAccountIds.has(transaction.cashAccountId)
  );
  const dependentTransactionIds = new Set(dependentTransactions.map((transaction) => transaction.id));
  const dependentReconciliations = state.bankTransactionReconciliations.filter(
    (reconciliation) =>
      dependentTransactionIds.has(reconciliation.bankTransactionId) ||
      (reconciliation.lifecycleTransactionId
        ? dependentTransactionIds.has(reconciliation.lifecycleTransactionId)
        : false)
  );
  const dependentPaymentIds = new Set(
    dependentReconciliations.flatMap((reconciliation) =>
      [reconciliation.paymentId, reconciliation.historicalPaymentId]
        .filter((paymentId): paymentId is string => Boolean(paymentId))
    )
  );
  const dependentRentPaymentCount = state.rentPayments.filter(
    (payment) => dependentPaymentIds.has(payment.id)
  ).length;
  const dependentExpensePaymentCount = state.expensePayments.filter(
    (payment) => dependentPaymentIds.has(payment.id)
  ).length;

  if (
    activeLinkedAccountCount > 0 ||
    dependentTransactions.length > 0 ||
    dependentReconciliations.length > 0 ||
    dependentRentPaymentCount > 0 ||
    dependentExpensePaymentCount > 0
  ) {
    return {
      eligible: false,
      reason: 'dependent-history',
      connection,
      dependencies: {
        activeLinkedAccounts: activeLinkedAccountCount,
        bankTransactions: dependentTransactions.length,
        reconciliations: dependentReconciliations.length,
        rentPayments: dependentRentPaymentCount,
        expensePayments: dependentExpensePaymentCount,
      },
    };
  }

  return { eligible: true, connection };
};

export const applyBankConnectionDeletion = (
  state: BankingConnectionOperationState,
  connectionId: string
): BankingConnectionOperationState => {
  if (!getBankConnectionDeletionEligibility(state, connectionId).eligible) return state;

  return {
    ...state,
    bankConnections: state.bankConnections.filter((connection) => connection.id !== connectionId),
    cashAccounts: state.cashAccounts.filter(
      (account) =>
        !(
          account.sourceType === 'linked' &&
          account.connectionId === connectionId &&
          account.status === 'inactive'
        )
    ),
    bankTransactionSyncStates: state.bankTransactionSyncStates.filter(
      (syncState) => syncState.connectionId !== connectionId
    ),
  };
};

/**
 * Audits the complete client-side dependency boundary for a disconnected,
 * canonically identified disposable test connection. The audit is read-only and
 * intentionally treats corrupt, cross-connection, or contradictory provenance
 * as unsafe.
 */
export const auditTestConnectionCleanup = (
  state: BankingConnectionOperationState,
  connectionId: string
): SandboxConnectionCleanupAudit => {
  const dependencies = emptySandboxCleanupDependencies();
  const connection = state.bankConnections.find((item) => item.id === connectionId) ?? null;
  if (!connection) {
    return { eligible: false, reason: 'not-found', connection, dependencies };
  }
  dependencies.sandboxOwnedDisposable.providerConnectionIds.push(connection.id);
  if (connection.connectionStatus !== 'disconnected') {
    return { eligible: false, reason: 'not-disconnected', connection, dependencies };
  }
  const testConnectionKind = getDisposableTestConnectionKind(connection);
  if (!testConnectionKind) {
    return {
      eligible: false,
      reason: connection.providerName === 'plaid'
        ? 'not-plaid-sandbox'
        : 'not-disposable-test-provider',
      connection,
      dependencies,
    };
  }

  const targetAccounts = state.cashAccounts.filter(
    (account) => account.connectionId === connectionId
  );
  const targetAccountIds = new Set(targetAccounts.map((account) => account.id));
  for (const account of targetAccounts) {
    if (state.cashAccounts.filter((candidate) => candidate.id === account.id).length !== 1) {
      dependencies.ambiguous.push(`cash-account:${account.id}:duplicate-id`);
    }
    if (
      account.sourceType !== 'linked' ||
      !matchesDisposableTestProvider(
        account.providerName ?? 'other',
        account.providerEnvironment ?? undefined,
        testConnectionKind
      ) ||
      account.status !== 'inactive'
    ) {
      dependencies.ambiguous.push(`cash-account:${account.id}:ownership`);
      continue;
    }
    dependencies.sandboxOwnedDisposable.cashAccountIds.push(account.id);
  }
  for (const accountId of connection.linkedAccountIds) {
    const account = state.cashAccounts.find((candidate) => candidate.id === accountId);
    if (!account || account.connectionId !== connectionId || account.sourceType !== 'linked') {
      dependencies.ambiguous.push(`connection-account:${accountId}:reference`);
    }
  }

  const targetTransactions = state.bankTransactions.filter(
    (transaction) => transaction.connectionId === connectionId ||
      targetAccountIds.has(transaction.cashAccountId)
  );
  const targetTransactionIds = new Set<string>();
  for (const transaction of targetTransactions) {
    if (state.bankTransactions.filter((candidate) => candidate.id === transaction.id).length !== 1) {
      dependencies.ambiguous.push(`bank-transaction:${transaction.id}:duplicate-id`);
    }
    const account = state.cashAccounts.find((candidate) => candidate.id === transaction.cashAccountId);
    const owned = transaction.connectionId === connectionId &&
      matchesDisposableTestProvider(
        transaction.providerName,
        transaction.providerEnvironment ?? undefined,
        testConnectionKind
      ) &&
      (!account || targetAccountIds.has(account.id));
    if (!owned) {
      dependencies.ambiguous.push(`bank-transaction:${transaction.id}:ownership`);
      continue;
    }
    targetTransactionIds.add(transaction.id);
    dependencies.sandboxOwnedDisposable.bankTransactionIds.push(transaction.id);
  }

  const transactionReferenceIds = (transaction: BankTransaction) =>
    [transaction.reversesBankTransactionId, transaction.reversedByBankTransactionId]
      .filter((id): id is string => Boolean(id));
  for (const transaction of state.bankTransactions) {
    const isTarget = targetTransactionIds.has(transaction.id);
    for (const referenceId of transactionReferenceIds(transaction)) {
      if (isTarget !== targetTransactionIds.has(referenceId)) {
        dependencies.ambiguous.push(
          `bank-transaction:${transaction.id}:cross-connection-lifecycle:${referenceId}`
        );
      }
    }
  }

  const dependentReconciliations: BankTransactionReconciliation[] = [];
  const seenReconciliationTransactionIds = new Set<string>();
  for (const reconciliation of state.bankTransactionReconciliations) {
    const primaryIsTarget = targetTransactionIds.has(reconciliation.bankTransactionId);
    const lifecycleIsTarget = reconciliation.lifecycleTransactionId
      ? targetTransactionIds.has(reconciliation.lifecycleTransactionId)
      : false;
    if (lifecycleIsTarget && !primaryIsTarget) {
      dependencies.ambiguous.push(
        `reconciliation:${reconciliation.bankTransactionId}:cross-connection-lifecycle`
      );
      continue;
    }
    if (!primaryIsTarget) continue;
    if (
      reconciliation.lifecycleTransactionId &&
      !targetTransactionIds.has(reconciliation.lifecycleTransactionId)
    ) {
      dependencies.ambiguous.push(
        `reconciliation:${reconciliation.bankTransactionId}:missing-lifecycle-transaction`
      );
    }
    if (seenReconciliationTransactionIds.has(reconciliation.bankTransactionId)) {
      dependencies.ambiguous.push(
        `reconciliation:${reconciliation.bankTransactionId}:duplicate`
      );
    }
    seenReconciliationTransactionIds.add(reconciliation.bankTransactionId);
    dependentReconciliations.push(reconciliation);
    dependencies.sandboxOwnedDisposable.reconciliationTransactionIds.push(
      reconciliation.bankTransactionId
    );
    if (reconciliation.status === 'matched') {
      dependencies.sandboxOwnedDisposable.learnedPatternEvidenceTransactionIds.push(
        reconciliation.bankTransactionId
      );
    }
    if (reconciliation.targetType === 'rent-receivable' && reconciliation.targetId) {
      dependencies.canonicalPreserved.rentReceivableIds.push(reconciliation.targetId);
    }
    if (reconciliation.targetType === 'expense-obligation' && reconciliation.targetId) {
      const sandboxObligationId = `bank-expense:${encodeURIComponent(reconciliation.bankTransactionId)}`;
      if (reconciliation.targetId !== sandboxObligationId) {
        dependencies.canonicalPreserved.expenseObligationIds.push(reconciliation.targetId);
      }
    }
  }

  const paymentReferences = new Map<string, Set<string>>();
  for (const reconciliation of state.bankTransactionReconciliations) {
    for (const paymentId of [reconciliation.paymentId, reconciliation.historicalPaymentId]) {
      if (!paymentId) continue;
      const owners = paymentReferences.get(paymentId) ?? new Set<string>();
      owners.add(reconciliation.bankTransactionId);
      paymentReferences.set(paymentId, owners);
    }
  }
  const disposableRentPaymentIds = new Set<string>();
  const disposableExpensePaymentIds = new Set<string>();
  const preservedRentPaymentIds = new Set<string>();
  const preservedExpensePaymentIds = new Set<string>();

  const classifyPaymentLink = (
    reconciliation: BankTransactionReconciliation,
    paymentId: string | null | undefined,
    linkType: BankTransactionReconciliation['paymentLinkType'],
    historical: boolean
  ) => {
    if (Boolean(paymentId) !== Boolean(linkType)) {
      dependencies.ambiguous.push(
        `reconciliation:${reconciliation.bankTransactionId}:${historical ? 'historical-' : ''}payment-link`
      );
      return;
    }
    if (!paymentId || !linkType) return;
    if (!reconciliation.targetType) {
      dependencies.ambiguous.push(
        `reconciliation:${reconciliation.bankTransactionId}:payment-without-target`
      );
      return;
    }
    const rentPayment = state.rentPayments.find((payment) => payment.id === paymentId);
    const expensePayment = state.expensePayments.find((payment) => payment.id === paymentId);
    if (rentPayment && expensePayment) {
      dependencies.ambiguous.push(`payment:${paymentId}:duplicate-type`);
      return;
    }
    const expectedPayment = reconciliation.targetType === 'rent-receivable'
      ? rentPayment
      : expensePayment;
    const wrongTypePayment = reconciliation.targetType === 'rent-receivable'
      ? expensePayment
      : rentPayment;
    if (wrongTypePayment) {
      dependencies.ambiguous.push(`payment:${paymentId}:target-type`);
      return;
    }
    if (linkType === 'linked-manual') {
      if (!expectedPayment || expectedPayment.source !== 'manual') {
        dependencies.ambiguous.push(`payment:${paymentId}:manual-provenance`);
        return;
      }
      if (reconciliation.targetType === 'rent-receivable') {
        preservedRentPaymentIds.add(paymentId);
      } else {
        preservedExpensePaymentIds.add(paymentId);
      }
      return;
    }
    if (!expectedPayment) {
      if (!historical) dependencies.ambiguous.push(`payment:${paymentId}:missing-created-payment`);
      return;
    }
    if (expectedPayment.source !== 'bank_sync') {
      dependencies.ambiguous.push(`payment:${paymentId}:created-payment-provenance`);
      return;
    }
    const externalOwners = [...(paymentReferences.get(paymentId) ?? [])].filter(
      (transactionId) => !targetTransactionIds.has(transactionId)
    );
    if (externalOwners.length > 0) {
      dependencies.ambiguous.push(`payment:${paymentId}:cross-connection-reference`);
      return;
    }
    if (reconciliation.targetType === 'rent-receivable') {
      disposableRentPaymentIds.add(paymentId);
    } else {
      disposableExpensePaymentIds.add(paymentId);
    }
  };

  for (const reconciliation of dependentReconciliations) {
    classifyPaymentLink(
      reconciliation,
      reconciliation.paymentId,
      reconciliation.paymentLinkType,
      false
    );
    classifyPaymentLink(
      reconciliation,
      reconciliation.historicalPaymentId,
      reconciliation.historicalPaymentLinkType,
      true
    );
  }

  for (const transactionId of targetTransactionIds) {
    const deterministicPaymentId = `bank-payment:${encodeURIComponent(transactionId)}`;
    const rentPayment = state.rentPayments.find((payment) => payment.id === deterministicPaymentId);
    const expensePayment = state.expensePayments.find((payment) => payment.id === deterministicPaymentId);
    for (const payment of [rentPayment, expensePayment].filter(
      (candidate): candidate is RentPayment | ExpensePayment => Boolean(candidate)
    )) {
      if (payment.source !== 'bank_sync') {
        dependencies.ambiguous.push(`payment:${payment.id}:deterministic-id-collision`);
      } else if (rentPayment === payment) {
        disposableRentPaymentIds.add(payment.id);
      } else {
        disposableExpensePaymentIds.add(payment.id);
      }
    }

    const obligationId = `bank-expense:${encodeURIComponent(transactionId)}`;
    const obligation = state.expenseObligations?.find((candidate) => candidate.id === obligationId);
    if (!obligation) continue;
    const survivingAllocations = state.expensePayments.filter(
      (payment) => !disposableExpensePaymentIds.has(payment.id) &&
        payment.allocations.some((allocation) => allocation.obligationId === obligationId)
    );
    if (survivingAllocations.length > 0) {
      dependencies.ambiguous.push(`expense-obligation:${obligationId}:canonical-payment`);
    } else {
      dependencies.sandboxOwnedDisposable.expenseObligationIds.push(obligationId);
    }
  }

  dependencies.sandboxOwnedDisposable.rentPaymentIds = uniqueSorted(disposableRentPaymentIds);
  dependencies.sandboxOwnedDisposable.expensePaymentIds = uniqueSorted(disposableExpensePaymentIds);
  dependencies.canonicalUnlinked.rentPaymentIds = uniqueSorted(preservedRentPaymentIds);
  dependencies.canonicalUnlinked.expensePaymentIds = uniqueSorted(preservedExpensePaymentIds);
  dependencies.sandboxOwnedDisposable.cashAccountIds = uniqueSorted(
    dependencies.sandboxOwnedDisposable.cashAccountIds
  );
  dependencies.sandboxOwnedDisposable.bankTransactionIds = uniqueSorted(targetTransactionIds);
  dependencies.sandboxOwnedDisposable.reconciliationTransactionIds = uniqueSorted(
    dependencies.sandboxOwnedDisposable.reconciliationTransactionIds
  );
  dependencies.sandboxOwnedDisposable.learnedPatternEvidenceTransactionIds = uniqueSorted(
    dependencies.sandboxOwnedDisposable.learnedPatternEvidenceTransactionIds
  );
  dependencies.sandboxOwnedDisposable.bankTransactionSyncStateIds = uniqueSorted(
    state.bankTransactionSyncStates
      .filter((syncState) => syncState.connectionId === connectionId)
      .map((syncState) => {
        if (
          !matchesDisposableTestProvider(
            syncState.providerName,
            syncState.providerEnvironment ?? undefined,
            testConnectionKind
          )
        ) {
          dependencies.ambiguous.push(`sync-state:${connectionId}:ownership`);
        }
        return syncState.connectionId;
      })
  );
  dependencies.sandboxOwnedDisposable.expenseObligationIds = uniqueSorted(
    dependencies.sandboxOwnedDisposable.expenseObligationIds
  );
  dependencies.canonicalPreserved.rentReceivableIds = uniqueSorted(
    dependencies.canonicalPreserved.rentReceivableIds
  );
  dependencies.canonicalPreserved.expenseObligationIds = uniqueSorted(
    dependencies.canonicalPreserved.expenseObligationIds
  );
  dependencies.ambiguous = uniqueSorted(dependencies.ambiguous);

  return dependencies.ambiguous.length > 0
    ? { eligible: false, reason: 'ambiguous-dependency', connection, dependencies }
    : { eligible: true, connection, dependencies };
};

/** @deprecated Use auditTestConnectionCleanup for both supported test-provider kinds. */
export const auditSandboxConnectionCleanup = auditTestConnectionCleanup;

/**
 * Applies a preflighted Sandbox cleanup as one immutable state transition.
 * Missing connections are a no-op so retries are idempotent.
 */
export const applyTestConnectionCleanup = (
  state: BankingConnectionOperationState,
  connectionId: string
): SandboxConnectionCleanupResult => {
  const audit = auditTestConnectionCleanup(state, connectionId);
  if (!audit.eligible) {
    if (audit.reason === 'not-found') {
      return { ok: true, changed: false, state, audit };
    }
    return { ok: false, changed: false, state, audit };
  }

  const disposable = audit.dependencies.sandboxOwnedDisposable;
  const cashAccountIds = new Set(disposable.cashAccountIds);
  const transactionIds = new Set(disposable.bankTransactionIds);
  const reconciliationIds = new Set(disposable.reconciliationTransactionIds);
  const rentPaymentIds = new Set(disposable.rentPaymentIds);
  const expensePaymentIds = new Set(disposable.expensePaymentIds);
  const expenseObligationIds = new Set(disposable.expenseObligationIds);

  return {
    ok: true,
    changed: true,
    audit,
    state: {
      ...state,
      cashAccounts: state.cashAccounts.filter((account) => !cashAccountIds.has(account.id)),
      bankConnections: state.bankConnections.filter((connection) => connection.id !== connectionId),
      bankTransactions: state.bankTransactions.filter(
        (transaction) => !transactionIds.has(transaction.id)
      ),
      bankTransactionReconciliations: state.bankTransactionReconciliations.filter(
        (reconciliation) => !reconciliationIds.has(reconciliation.bankTransactionId)
      ),
      bankTransactionSyncStates: state.bankTransactionSyncStates.filter(
        (syncState) => syncState.connectionId !== connectionId
      ),
      rentPayments: state.rentPayments.filter((payment) => !rentPaymentIds.has(payment.id)),
      expensePayments: state.expensePayments.filter(
        (payment) => !expensePaymentIds.has(payment.id)
      ),
      expenseObligations: state.expenseObligations?.filter(
        (obligation) => !expenseObligationIds.has(obligation.id)
      ),
    },
  };
};

/** @deprecated Use applyTestConnectionCleanup for both supported test-provider kinds. */
export const applySandboxConnectionCleanup = applyTestConnectionCleanup;

export const canRunBankConnectionRefresh = (
  state: BankingConnectionOperationState,
  connectionId: string
) => {
  const connection = state.bankConnections.find((item) => item.id === connectionId);
  return Boolean(connection && canRefreshBankConnection(connection));
};
