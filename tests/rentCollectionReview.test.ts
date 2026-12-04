import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import type { BankTransaction, BankTransactionClassificationRule, Property } from '../src/common/types';
import type { RentReceivableView } from '../src/common/utils/rentCollection';
import { buildRentReceivableViews, createManualRentPayment, shiftRentPeriod, summarizeOverdueRentByProperty, toRentPeriod } from '../src/common/utils/rentCollection';
import { DEFAULT_SETTINGS } from '../src/common/utils/settingsStore';
import { AppSafetyProvider } from '../src/platforms/web/context/AppSafetyContext';
import { SettingsProvider } from '../src/platforms/web/context/SettingsContext';
import { PaymentReviewModal, RecordPaymentModal, RentCollectionPage } from '../src/platforms/web/pages/RentCollectionPage';
import { RentHistory } from '../src/platforms/web/components/RentHistory';
import { confirmBankTransactionMatch } from '../src/common/utils/bankReconciliation';

const { renderToStaticMarkup } = require('react-dom/server') as {
  renderToStaticMarkup: (element: React.ReactNode) => string;
};

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
  removeItem(key: string) { this.values.delete(key); }
}

const property = (id: string, name: string) => ({ id, name, currency: 'EUR' }) as unknown as Property;
const properties = [property('property-a', 'Alicante Apartment'), property('property-b', 'Málaga Apartment')];

const overdueView = (propertyId: string, period: string, outstandingAmount = 1230): RentReceivableView => ({
  id: `rent-receivable:${propertyId}:${period}`,
  propertyId,
  leaseId: `lease-${propertyId}`,
  period,
  dueDate: `${period}-01`,
  expectedAmount: 1230,
  currency: 'EUR',
  allocatedAmount: 1230 - outstandingAmount,
  outstandingAmount,
  paymentDates: [],
  status: 'OVERDUE',
});

const renderWithLanguage = (language: 'en' | 'es' | 'pt', element: React.ReactNode) => {
  const storageKey = `rent-review-${language}`;
  const storage = new MemoryStorage();
  storage.setItem(storageKey, JSON.stringify({ ...DEFAULT_SETTINGS, language }));
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { localStorage: storage, matchMedia: () => ({ matches: false }) },
  });
  return renderToStaticMarkup(React.createElement(AppSafetyProvider, null,
    React.createElement(SettingsProvider, { storageKey, enableFxRefresh: false, children: element })));
};

const renderReview = (language: 'en' | 'es' | 'pt', selectedProperty: Property, views: RentReceivableView[]) =>
  renderWithLanguage(language, React.createElement(PaymentReviewModal, {
    property: selectedProperty,
    views,
    locale: language === 'en' ? 'en-US' : language === 'es' ? 'es-ES' : 'pt-PT',
    money: (amount: number) => `€${amount.toLocaleString('en-US')}`,
    onClose: () => undefined,
    onRecordPayment: () => undefined,
  }));

test('Review payments is wired to an observable property review and the existing payment modal', () => {
  const source = readFileSync('src/platforms/web/pages/RentCollectionPage.tsx', 'utf8');
  assert.match(source, /openPaymentReview\(item\.propertyId, event\.currentTarget\)/);
  assert.match(source, /<PaymentReviewModal[^>]*reviewPropertyId/);
  assert.match(source, /onRecordPayment=\{openPaymentForReceivable\}/);
  assert.match(source, /initialReceivableId=\{paymentModal\.initialReceivableId\}/);
});

test('the review renders every overdue period for only the selected property in chronological order', () => {
  const july = overdueView('property-b', '2026-07');
  const august = overdueView('property-b', '2026-08', 500);
  const september = overdueView('property-b', '2026-09');
  const markup = renderReview('en', properties[1], [september, july, august]);

  assert.match(markup, /Málaga Apartment — Payment review/);
  assert.doesNotMatch(markup, /Alicante Apartment/);
  assert.ok(markup.indexOf('July 2026') < markup.indexOf('August 2026'));
  assert.ok(markup.indexOf('August 2026') < markup.indexOf('September 2026'));
  assert.match(markup, /€500/);
  assert.equal((markup.match(/>Record payment</g) ?? []).length, 3);
});

test('the existing payment modal preselects the receivable chosen in review', () => {
  const propertyAView = overdueView('property-a', '2026-08');
  const propertyBView = overdueView('property-b', '2026-09', 500);
  const markup = renderWithLanguage('en', React.createElement(RecordPaymentModal, {
    views: [propertyAView, propertyBView],
    properties,
    locale: 'en-US',
    initialReceivableId: propertyBView.id,
    onClose: () => undefined,
    onSave: () => undefined,
  }));

  assert.match(markup, new RegExp(`<option value="${propertyBView.id}" selected="">Málaga Apartment`));
  assert.match(markup, /value="500"/);
});

test('payment review follows the active English, Spanish, and Portuguese locale', () => {
  const view = overdueView('property-b', '2026-09');
  const en = renderReview('en', properties[1], [view]);
  const es = renderReview('es', properties[1], [view]);
  const pt = renderReview('pt', properties[1], [view]);

  assert.match(en, /Payment review/);
  assert.match(en, /September 2026/);
  assert.match(en, />Overdue</);
  assert.match(es, /Revisión de pagos/);
  assert.match(es, /septiembre de 2026/);
  assert.match(es, />Vencido</);
  assert.match(pt, /Revisão de pagamentos/);
  assert.match(pt, /setembro de 2026/);
  assert.match(pt, />Vencido</);
});

test('the Rent Collection table renders a localized status header instead of the raw key', () => {
  const expected = { en: 'Status', es: 'Estado', pt: 'Estado' } as const;

  (Object.keys(expected) as Array<keyof typeof expected>).forEach((language) => {
    const markup = renderWithLanguage(language, React.createElement(RentCollectionPage, {
      properties: [],
      receivables: [],
      payments: [],
      onUpdate: () => undefined,
    }));

    assert.match(markup, new RegExp(`<th[^>]*>${expected[language]}</th>`));
    assert.doesNotMatch(markup, /rentCollectionUi\.status(?:Label)?/);
  });
});

test('a full payment immediately removes the period and property from overdue aggregation', () => {
  const receivable = overdueView('property-b', '2026-09');
  const payment = createManualRentPayment({
    receivable,
    receivedDate: '2026-09-15',
    amount: receivable.outstandingAmount,
    reference: '',
    note: '',
  });
  const refreshedViews = buildRentReceivableViews([receivable], [payment], properties, new Date(2026, 8, 15, 12));

  assert.equal(refreshedViews[0].status, 'PAID');
  assert.deepEqual(summarizeOverdueRentByProperty(refreshedViews), []);
});

test('Rent Collection explains configuration, unallocated money and possible unreconciled bank rent', () => {
  const period = toRentPeriod(new Date());
  const lease = { id: 'active-lease', active: true, name: 'Synthetic tenant', startDate: '2026-01-01',
    monthlyRent: 830, monthlyRentCurrency: 'EUR', rentTrackingStartDate: `${period}-01`,
    rentUpdateRule: { type: 'no-automatic-update', frequency: 'yearly', baseRent: 830 }, adjustmentHistory: [] };
  const configured = { ...property('configured', 'Configured Apartment'), leases: [{ ...lease, rentDueDay: 3 }],
    activeLeaseId: lease.id } as Property;
  const unconfigured = { ...property('unconfigured', 'Needs Due Day'), leases: [lease], activeLeaseId: lease.id } as Property;
  const receivable = { id: `rent-receivable:${lease.id}:${period}`, propertyId: configured.id, leaseId: lease.id,
    period, dueDate: `${period}-03`, expectedAmount: 830, currency: 'EUR' as const };
  const payment = createManualRentPayment({ id: 'technical-payment-id', receivable, receivedDate: `${period}-05`,
    amount: 500, allocations: [] });
  const olderPayments = Array.from({ length: 12 }, (_, index) => createManualRentPayment({
    id: `older-${index}`, receivable, receivedDate: '2026-01-05', amount: 10,
    allocations: [], reference: index === 11 ? 'oldest-unallocated' : undefined,
  }));
  const transaction = { id: 'synthetic-bank-rent', amount: 500, pending: false, lifecycleStatus: 'active' } as BankTransaction;
  const markup = renderWithLanguage('en', React.createElement(RentCollectionPage, {
    properties: [configured, unconfigured], receivables: [receivable], payments: [payment, ...olderPayments],
    bankTransactions: [transaction], bankReconciliations: [{ bankTransactionId: transaction.id, status: 'unmatched',
      classification: { propertyId: configured.id, category: 'RENT', recurring: false }, createdAt: '', updatedAt: '' }],
    onUpdate: () => undefined, onOpenProperties: () => undefined,
  }));
  assert.match(markup, /Needs Due Day/);
  assert.match(markup, /Contractual due day missing/);
  assert.match(markup, /Unallocated/);
  assert.match(markup, /Manual payment/);
  assert.match(markup, /Assign existing payment/);
  assert.match(markup, /oldest-unallocated/);
  assert.match(markup, /Potential rent in unreconciled bank transactions/);
  assert.doesNotMatch(markup, /technical-payment-id/);
});

test('reconciled rent reaches property history and portfolio actuals while expected rent stays contractual', () => {
  const period = toRentPeriod(new Date());
  const lease = { id: 'cross-view-lease', active: true, name: 'Synthetic tenant', startDate: '2026-01-01',
    monthlyRent: 830, monthlyRentCurrency: 'EUR', rentDueDay: 3, rentTrackingStartDate: `${period}-01`,
    rentUpdateRule: { type: 'no-automatic-update', frequency: 'yearly', baseRent: 830 }, adjustmentHistory: [] };
  const rental = { ...property('cross-view-property', 'Cross View Apartment'), leases: [lease],
    activeLeaseId: lease.id } as Property;
  const receivable = { id: `rent-receivable:${lease.id}:${period}`, propertyId: rental.id, leaseId: lease.id,
    period, dueDate: `${period}-03`, expectedAmount: 830, currency: 'EUR' as const };
  const transaction = { id: 'cross-view-bank', providerName: 'mock-bank', connectionId: 'synthetic',
    externalTransactionId: 'cross-view-bank', cashAccountId: 'synthetic-cash', bookingDate: `${period}-03`,
    amount: 600, currency: 'EUR', description: 'Rent Cross View Apartment', counterparty: 'Synthetic tenant',
    pending: false } as BankTransaction;
  const matched = confirmBankTransactionMatch({ transaction, targetType: 'rent-receivable', targetId: receivable.id,
    reconciliations: [], context: { properties: [rental], rentReceivables: [receivable], rentPayments: [],
      expenseObligations: [], expensePayments: [], today: new Date(`${period}-10T12:00:00Z`) } });
  assert.ok(matched);
  const rentPage = renderWithLanguage('en', React.createElement(RentCollectionPage, {
    properties: [rental], receivables: matched.rentReceivables, payments: matched.rentPayments,
    onUpdate: () => undefined,
  }));
  const propertyHistory = renderWithLanguage('en', React.createElement(RentHistory, {
    property: rental, receivables: matched.rentReceivables, payments: matched.rentPayments,
  }));
  assert.match(rentPage, /Cross View Apartment<\/td><td[^>]*>830[^<]*<\/td><td[^>]*>600[^<]*<\/td><td[^>]*>230/);
  assert.match(propertyHistory, /600[^<]*\/ 830[^<]*<span[^>]*>230/);
});

test('an unmatched bank rent suggestion is shown as possible receipt without increasing actual rent', () => {
  const period = toRentPeriod(new Date());
  const lease = { id: 'suggestion-lease', active: true, name: 'Synthetic tenant', startDate: '2026-01-01',
    monthlyRent: 830, monthlyRentCurrency: 'EUR', rentDueDay: 3, rentTrackingStartDate: `${period}-01`,
    rentUpdateRule: { type: 'no-automatic-update', frequency: 'yearly', baseRent: 830 }, adjustmentHistory: [] };
  const rental = { ...property('suggestion-property', 'Suggested Apartment'), leases: [lease],
    activeLeaseId: lease.id } as Property;
  const receivable = { id: `rent-receivable:${lease.id}:${period}`, propertyId: rental.id, leaseId: lease.id,
    period, dueDate: `${period}-03`, expectedAmount: 830, currency: 'EUR' as const };
  const transaction = { id: 'synthetic-suggested-rent', providerName: 'mock-bank', connectionId: 'synthetic',
    externalTransactionId: 'synthetic-suggested-rent', cashAccountId: 'synthetic-cash',
    bookingDate: `${period}-03`, amount: 500, currency: 'EUR', description: 'Rent Suggested Apartment',
    counterparty: 'Synthetic tenant', pending: false } as BankTransaction;
  const markup = renderWithLanguage('en', React.createElement(RentCollectionPage, {
    properties: [rental], receivables: [receivable], payments: [], bankTransactions: [transaction],
    bankReconciliations: [], bankReconciliationContext: { properties: [rental], rentReceivables: [receivable],
      rentPayments: [], expenseObligations: [], expensePayments: [], bankTransactions: [transaction],
      today: new Date(`${period}-10T12:00:00Z`) }, onUpdate: () => undefined,
  }));
  assert.match(markup, /Potential rent in unreconciled bank transactions/);
  assert.match(markup, /Suggested Apartment \(1\)/);
  assert.match(markup, /0[^<]*€/);
  const rule: BankTransactionClassificationRule = { id: 'rent-rule', name: 'Synthetic rent rule', enabled: true,
    priority: 10, action: 'classify', counterparty: 'synthetic tenant', direction: 'inflow', currency: 'EUR',
    propertyId: rental.id, category: 'RENT', recurring: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
  const ruleMarkup = renderWithLanguage('en', React.createElement(RentCollectionPage, {
    properties: [rental], receivables: [receivable], payments: [], bankTransactions: [transaction],
    bankReconciliations: [], bankReconciliationContext: { properties: [rental], rentReceivables: [receivable],
      rentPayments: [], expenseObligations: [], expensePayments: [], bankTransactions: [transaction],
      bankTransactionRules: [rule], today: new Date(`${period}-10T12:00:00Z`) }, onUpdate: () => undefined,
  }));
  assert.match(ruleMarkup, /Suggested Apartment \(1\)/);
});

test('period correction is offered for an unlinked payment and locked for a reconciled manual payment', () => {
  const current = toRentPeriod(new Date());
  const previous = shiftRentPeriod(current, -1);
  const lease = { id: 'move-lease', active: true, name: 'Synthetic tenant', startDate: '2026-01-01',
    monthlyRent: 830, monthlyRentCurrency: 'EUR', rentDueDay: 3, rentTrackingStartDate: `${previous}-01`,
    rentUpdateRule: { type: 'no-automatic-update', frequency: 'yearly', baseRent: 830 }, adjustmentHistory: [] };
  const rental = { ...property('move-property', 'Move Apartment'), leases: [lease], activeLeaseId: lease.id } as Property;
  const oldReceivable = { id: `rent-receivable:${lease.id}:${previous}`, propertyId: rental.id,
    leaseId: lease.id, period: previous, dueDate: `${previous}-03`, expectedAmount: 830, currency: 'EUR' as const };
  const newReceivable = { ...oldReceivable, id: `rent-receivable:${lease.id}:${current}`,
    period: current, dueDate: `${current}-03` };
  const payment = createManualRentPayment({ id: 'move-payment', receivable: oldReceivable,
    receivedDate: `${current}-03`, amount: 500 });
  const props = { properties: [rental], receivables: [oldReceivable, newReceivable], payments: [payment],
    onUpdate: () => undefined };
  const editable = renderWithLanguage('en', React.createElement(RentCollectionPage, props));
  assert.match(editable, /Correct payment period/);
  const locked = renderWithLanguage('en', React.createElement(RentCollectionPage, {
    ...props, bankReconciliations: [{ bankTransactionId: 'linked-bank', status: 'matched',
      targetType: 'rent-receivable', targetId: oldReceivable.id, paymentId: payment.id,
      paymentLinkType: 'linked-manual', createdAt: '', updatedAt: '' }],
  }));
  assert.match(locked, /Unmatch it in Transactions/);
  assert.doesNotMatch(locked, /Correct payment period/);
});
