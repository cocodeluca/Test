import React, { useState } from 'react';
import type { BankTransactionClassificationRule, CashAccount, Property } from '../../../common/types';
import type { BankTransaction, BankTransactionReconciliation } from '../../../common/types';
import { getBankReconciliationView, suggestBankTransactionMatch, type BankReconciliationContext } from '../../../common/utils/bankReconciliation';
import type { DisplayCurrency } from '../../../common/types/settings';
import { BANK_TRANSACTION_CATEGORIES, getBankTransactionRuleConflicts, validateBankTransactionRule } from '../../../common/utils/bankTransactionPatterns';
import { appInputClass, appButtonMutedClass, appTextStrongClass } from '../styles/dashboardTheme';

export const BankTransactionRulesEditor: React.FC<{
  rules: BankTransactionClassificationRule[]; properties: Property[]; cashAccounts: CashAccount[];
  transactions?: BankTransaction[]; reconciliations?: BankTransactionReconciliation[]; context?: BankReconciliationContext;
  onUpdate: (rules: BankTransactionClassificationRule[]) => void;
  onApplyHistoricalRule?: (ruleId: string, transactionIds: string[]) => { posted: number; review: number };
  t: (key: string) => string;
}> = ({ rules, properties, cashAccounts, transactions = [], reconciliations = [], context, onUpdate, onApplyHistoricalRule, t }) => {
  const [editing, setEditing] = useState<BankTransactionClassificationRule | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [bulkResult, setBulkResult] = useState<Record<string, { posted: number; review: number }>>({});
  const conflicts = getBankTransactionRuleConflicts(rules);
  const previewForRule = (ruleId: string) => context ? transactions.filter(transaction => {
    const view = getBankReconciliationView(transaction, reconciliations, { ...context, bankTransactionRules: rules });
    return view.learningSuggestion?.ruleId === ruleId && ['unmatched', 'suggested'].includes(view.status) &&
      !view.conflictingRuleIds?.length && !transaction.pending && (!transaction.lifecycleStatus || transaction.lifecycleStatus === 'active');
  }) : [];
  const input = (label: string, field: 'name' | 'counterparty' | 'description' | 'priority' | 'minAmount' | 'maxAmount') => (
    <label className="block text-sm">{t('learning.' + label)}
      <input className={`mt-1 w-full ${appInputClass}`} type={['priority','minAmount','maxAmount'].includes(field) ? 'number' : 'text'}
        step="any" min={field === 'minAmount' || field === 'maxAmount' ? 0 : undefined} value={editing?.[field] ?? ''}
        onChange={event => setEditing(current => current && ({ ...current, [field]: ['priority','minAmount','maxAmount'].includes(field)
          ? event.target.value === '' && field !== 'priority' ? undefined : Number(event.target.value)
          : event.target.value || undefined }))} />
    </label>
  );
  return <details id="transaction-rules" className={`my-4 rounded-xl border p-4 ${appTextStrongClass}`}>
    <summary className="cursor-pointer font-semibold">{t('learning.rules')} ({rules.length})</summary>
    <p className="mt-2 text-sm">{t('learning.suggestionsOnly')}</p>
    {conflicts.length > 0 && <p role="alert" className="mt-2 text-sm text-amber-600">{t('learning.conflict')}</p>}
    {rules.map(rule => <div key={rule.id} className="mt-3 rounded-lg border p-3 text-sm" data-learning-rule={rule.id}>
      <p className="font-semibold">{rule.name} · {t(rule.enabled ? 'learning.enabled' : 'learning.disabled')}</p>
      <p>{rule.counterparty && `${t('learning.counterparty')}: ${rule.counterparty} `}{rule.description && `${t('learning.description')}: ${rule.description} `}</p>
      <p>{t('learning.' + rule.action)} · {t('learning.' + rule.direction)} · {rule.currency} · {t('learning.priority')}: {rule.priority}</p>
      <p>{rule.action === 'classify' ? `${properties.find(item => item.id === rule.propertyId)?.name ?? rule.propertyId} · ${rule.category}` : t(rule.permanentIgnore !== false ? 'learning.alwaysIgnore' : 'learning.remember')}
        {rule.recurring && ` · ${t('learning.recurring')}`}</p>
      <p>{rule.cashAccountId ? cashAccounts.find(item => item.id === rule.cashAccountId)?.nickname ?? rule.cashAccountId : t('learning.allAccounts')}
        {` · ${rule.minAmount ?? 0} – ${rule.maxAmount ?? '∞'}`}</p>
      {context && <details className="mt-2" data-historical-rule-preview={rule.id}>
        <summary className="cursor-pointer text-xs underline">{t('learning.historicalPreview')} ({previewForRule(rule.id).length})</summary>
        <ul className="mt-2 space-y-1 text-xs">{previewForRule(rule.id).map(transaction => {
          const rentMatch = rule.category === 'RENT' ? suggestBankTransactionMatch(transaction,
            { ...context, bankTransactionRules: rules }, reconciliations) : null;
          return <li key={transaction.id}>
          {onApplyHistoricalRule && <input type="checkbox" aria-label={`${transaction.bookingDate} ${transaction.description}`} checked={(selected[rule.id] ?? []).includes(transaction.id)}
            onChange={event => setSelected(current => ({ ...current, [rule.id]: event.target.checked
              ? [...(current[rule.id] ?? []), transaction.id] : (current[rule.id] ?? []).filter(id => id !== transaction.id) }))} />}
          {' '}{transaction.bookingDate} · {transaction.counterparty || transaction.description} · {transaction.amount} {transaction.currency}
          {rentMatch?.targetType === 'rent-receivable' &&
            ` · ${t(rentMatch.existingPaymentId ? 'learning.linkExistingPayment' : 'learning.createBankPayment')}`}
        </li>;
        })}</ul>
        {onApplyHistoricalRule && previewForRule(rule.id).length > 0 && <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
          <button type="button" className="underline" onClick={() => setSelected(current => ({ ...current, [rule.id]: previewForRule(rule.id).map(item => item.id) }))}>{t('learning.selectAllPreview')}</button>
          <button type="button" disabled={!selected[rule.id]?.length} className={`rounded-lg px-3 py-2 font-semibold disabled:opacity-50 ${appButtonMutedClass}`}
            onClick={() => {
              const result = onApplyHistoricalRule(rule.id, (selected[rule.id] ?? []).filter(id => previewForRule(rule.id).some(item => item.id === id)));
              setBulkResult(current => ({ ...current, [rule.id]: result }));
              setSelected(current => ({ ...current, [rule.id]: [] }));
            }}>{t('learning.applySelectedHistory')} ({selected[rule.id]?.length ?? 0})</button>
          {bulkResult[rule.id] && <span role="status">{t('learning.historicalPosted')}: {bulkResult[rule.id].posted} · {t('learning.historicalReview')}: {bulkResult[rule.id].review}</span>}
        </div>}
      </details>}
      {conflicts.some(item => item.ruleId === rule.id || item.otherRuleId === rule.id) && <p className="text-amber-600">{t('learning.conflict')}</p>}
      <div className="mt-2 flex gap-3">
        <button type="button" className="underline" onClick={() => { setEditing({ ...rule }); setError(''); }}>{t('learning.edit')}</button>
        <button type="button" className="underline" onClick={() => onUpdate(rules.map(item => item.id === rule.id ? { ...item, enabled: !item.enabled, updatedAt: new Date().toISOString() } : item))}>{t(rule.enabled ? 'learning.disable' : 'learning.enable')}</button>
        <button type="button" className="underline" onClick={() => { onUpdate(rules.filter(item => item.id !== rule.id)); if (editing?.id === rule.id) setEditing(null); }}>{t('learning.delete')}</button>
      </div>
    </div>)}
    {editing && <form className="mt-4 grid gap-3 rounded-xl border p-4" onSubmit={event => {
      event.preventDefault(); const message = validateBankTransactionRule(editing);
      if (message) { setError(message); return; }
      if (editing.action === 'classify' && !properties.some(item => item.id === editing.propertyId)) { setError(t('learning.selectProperty')); return; }
      onUpdate(rules.map(item => item.id === editing.id ? { ...editing, updatedAt: new Date().toISOString(),
        automaticPostingApprovedAt: editing.automaticPostingApprovedAt ? new Date().toISOString() : undefined } : item));
      setEditing(null); setError('');
    }}>
      {input('name','name')}{input('counterparty','counterparty')}{input('description','description')}
      <p className="text-xs">{t('learning.matchHelp')}</p>
      <label>{t('learning.action')}<select className={`w-full ${appInputClass}`} value={editing.action} onChange={event => setEditing({ ...editing, action: event.target.value as 'classify' | 'ignore' })}>
        <option value="classify">{t('learning.classify')}</option><option value="ignore">{t('learning.ignore')}</option>
      </select></label>
      <label>{t('learning.direction')}<select className={`w-full ${appInputClass}`} value={editing.direction} onChange={event => setEditing({ ...editing, direction: event.target.value as 'inflow' | 'outflow', category: event.target.value === 'inflow' ? 'RENT' : 'OTHER' })}>
        <option value="inflow">{t('learning.inflow')}</option><option value="outflow">{t('learning.outflow')}</option>
      </select></label>
      <label>{t('learning.currency')}<select className={`w-full ${appInputClass}`} value={editing.currency} onChange={event => setEditing({ ...editing, currency: event.target.value as DisplayCurrency })}>
        {['EUR','USD','ARS','GBP'].map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>{t('learning.account')}<select className={`w-full ${appInputClass}`} value={editing.cashAccountId ?? ''} onChange={event => setEditing({ ...editing, cashAccountId: event.target.value || undefined })}>
        <option value="">{t('learning.allAccounts')}</option>{cashAccounts.map(account => <option key={account.id} value={account.id}>{account.nickname || account.name}</option>)}
      </select></label>
      {input('minAmount','minAmount')}{input('maxAmount','maxAmount')}{input('priority','priority')}
      {editing.action === 'classify' && <>
        <label>{t('learning.property')}<select className={`w-full ${appInputClass}`} value={editing.propertyId ?? ''} onChange={event => setEditing({ ...editing, propertyId: event.target.value })}>
          <option value="">{t('learning.selectProperty')}</option>{properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
        </select></label>
        <label>{t('learning.category')}<select className={`w-full ${appInputClass}`} value={editing.category ?? 'OTHER'} onChange={event => setEditing({ ...editing, category: event.target.value as BankTransactionClassificationRule['category'] })}>
          {BANK_TRANSACTION_CATEGORIES.filter(category => editing.direction === 'inflow' ? ['RENT', 'OTHER_INCOME'].includes(category) : !['RENT', 'OTHER_INCOME'].includes(category)).map(category => <option key={category} value={category}>{category === 'RENT' ? t('learning.rent') : category === 'OTHER_INCOME' ? t('learning.otherIncome') : t('cashAccounts.expenseCategory.' + category)}</option>)}
        </select></label>
      </>}
      <label><input type="checkbox" checked={editing.recurring} onChange={event => setEditing({ ...editing, recurring: event.target.checked })} /> {t('learning.recurring')}</label>
      {editing.action === 'classify' && <>
        <label><input type="checkbox" checked={Boolean(editing.automaticPostingApprovedAt)} onChange={event => setEditing({ ...editing, automaticPostingApprovedAt: event.target.checked ? new Date().toISOString() : undefined })} /> {t('learning.approveAutomatic')}</label>
        <label><input type="checkbox" checked={editing.historicalPostingApproved === true} onChange={event => setEditing({ ...editing, historicalPostingApproved: event.target.checked })} /> {t('learning.approveHistorical')}</label>
      </>}
      {editing.action === 'ignore' && <label><input type="checkbox" checked={editing.permanentIgnore !== false} onChange={event => setEditing({ ...editing, permanentIgnore: event.target.checked })} /> {t('learning.alwaysIgnore')}</label>}
      <label><input type="checkbox" checked={editing.enabled} onChange={event => setEditing({ ...editing, enabled: event.target.checked })} /> {t('learning.enabled')}</label>
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-3"><button type="submit" className={`rounded-lg px-3 py-2 ${appButtonMutedClass}`}>{t('learning.save')}</button>
        <button type="button" onClick={() => setEditing(null)}>{t('cashAccounts.reconciliationCancel')}</button></div>
    </form>}
  </details>;
};
