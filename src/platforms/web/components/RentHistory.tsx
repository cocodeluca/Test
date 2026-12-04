import React, { useMemo } from 'react';
import type { Property, RentPayment, RentReceivable, RentReceivableStatus } from '../../../common/types';
import { buildRentReceivableViews, generateRentReceivables, toRentPeriod } from '../../../common/utils/rentCollection';
import { formatCurrencyValue } from '../../../common/utils/formatting';
import { useSettings } from '../context/SettingsContext';
import { appTextMutedClass, appTextStrongClass } from '../styles/dashboardTheme';

const statusClasses: Record<RentReceivableStatus, string> = {
  PAID: 'text-emerald-700 dark:text-emerald-300',
  OVERDUE: 'text-rose-700 dark:text-rose-300',
  PARTIAL: 'text-amber-700 dark:text-amber-300',
  DUE: 'text-blue-700 dark:text-blue-300',
  UPCOMING: 'text-slate-500 dark:text-slate-400',
};

export const RentHistory: React.FC<{
  property: Property;
  receivables: RentReceivable[];
  payments: RentPayment[];
}> = ({ property, receivables, payments }) => {
  const { settings } = useSettings();
  const isSpanish = settings.language === 'es';
  const locale = settings.language === 'es' ? 'es-ES' : settings.language === 'pt' ? 'pt-PT' : 'en-US';
  const views = useMemo(() => {
    const generated = generateRentReceivables([property], receivables, {
      throughPeriod: toRentPeriod(new Date()),
      payments,
    });
    return buildRentReceivableViews(generated, payments, [property])
      .filter((view) => view.propertyId === property.id)
      .sort((left, right) => right.period.localeCompare(left.period))
      .slice(0, 12);
  }, [payments, property, receivables]);

  if (views.length === 0) {
    return <p className={`mt-3 text-xs leading-5 ${appTextMutedClass}`}>{isSpanish ? 'Configura el día de vencimiento para iniciar el historial mensual del alquiler.' : 'Set a rent due day to begin the monthly rent history.'}</p>;
  }

  return <div className="mt-3">
    <div className="mb-2 flex items-center justify-between"><p className={`text-sm font-semibold ${appTextStrongClass}`}>{isSpanish ? 'Cobros de alquiler' : 'Rent collection'}</p><span className={`text-[11px] ${appTextMutedClass}`}>{isSpanish ? `Últimos ${views.length} meses` : `Last ${views.length} months`}</span></div>
    <div className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-medium text-slate-700" aria-label={isSpanish ? 'Leyenda del estado del alquiler' : 'Rent status legend'}>
      <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-[#15803D]" />{isSpanish ? 'Pagado' : 'Paid'}</span>
      <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-blue-600" />{isSpanish ? 'Próximo' : 'Upcoming'}</span>
      <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-amber-500" />{isSpanish ? 'Parcial' : 'Partial'}</span>
      <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-rose-600" />{isSpanish ? 'Vencido' : 'Overdue'}</span>
    </div>
    <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Recent rent collection visualization">
      {views.slice(0, 4).reverse().map((view) => {
        const [year, month] = view.period.split('-').map(Number);
        const label = new Intl.DateTimeFormat(locale, { month: 'short' }).format(new Date(year, month - 1, 1, 12));
        const paidPercent = view.expectedAmount > 0 ? Math.min(100, Math.max(0, view.allocatedAmount / view.expectedAmount * 100)) : 0;
        const remainderTone = view.status === 'OVERDUE' ? 'bg-rose-500' : view.status === 'UPCOMING' || view.status === 'DUE' ? 'bg-blue-400' : view.status === 'PARTIAL' ? 'bg-amber-400' : 'bg-slate-200';
        const statusTone = view.status === 'PAID' ? 'text-[#15803D]' : view.status === 'OVERDUE' ? 'text-rose-700' : view.status === 'PARTIAL' ? 'text-amber-700' : 'text-blue-700';
        const statusLabel = isSpanish ? (view.status === 'PAID' ? 'Pagado' : view.status === 'OVERDUE' ? 'Vencido' : view.status === 'PARTIAL' ? 'Parcial' : view.status === 'DUE' ? 'Vence hoy' : 'Próximo') : (view.status === 'PAID' ? 'Paid' : view.status === 'OVERDUE' ? 'Overdue' : view.status === 'PARTIAL' ? 'Partial' : view.status === 'DUE' ? 'Due' : 'Upcoming');
        return <div key={`chart-${view.id}`} className="min-w-0 rounded-xl border border-slate-200/80 bg-white px-2.5 py-2">
          <div className="flex items-center justify-between gap-1"><span className={`truncate text-[11px] font-semibold capitalize ${appTextStrongClass}`}>{label}</span><span className={`text-[10px] font-semibold ${statusTone}`}>{statusLabel}</span></div>
          <div className="mt-1.5 flex h-12 items-end justify-center" aria-label={`${label}: ${statusLabel}`}>
            <div className="flex h-full w-8 flex-col justify-end overflow-hidden rounded-t-md bg-slate-100" title={`${view.allocatedAmount} / ${view.expectedAmount}`}>
              <div className="w-full bg-[#15803D]" style={{ height: `${paidPercent}%` }} />
              {paidPercent < 100 ? <div className={`w-full ${remainderTone}`} style={{ height: `${100 - paidPercent}%` }} /> : null}
            </div>
          </div>
          <p className="mt-1 truncate text-center text-[10px] font-medium text-slate-700">{formatCurrencyValue(view.allocatedAmount, view.currency, { maximumFractionDigits: 0 })}</p>
        </div>;
      })}
    </div>
    <details className="property-summary-rent-details">
      <summary className="min-h-9 cursor-pointer list-none py-2 text-xs font-semibold text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
        {locale === 'es-ES' ? 'Detalle de pagos' : locale === 'pt-PT' ? 'Detalhes dos pagamentos' : 'Payment details'}
      </summary>
      <div className="divide-y divide-[var(--app-border)]">
      {views.map((view) => {
        const [year, month] = view.period.split('-').map(Number);
        const label = new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric' }).format(new Date(year, month - 1, 1, 12));
        return <div key={view.id} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 py-2 text-xs">
          <div><p className={`font-medium capitalize ${appTextStrongClass}`}>{label}</p>{view.paymentDates.length > 0 ? <p className={`mt-0.5 text-xs ${appTextMutedClass}`}>{isSpanish ? 'Pagado' : 'Paid'} {view.paymentDates.join(', ')}</p> : null}</div>
          <p className={`text-right ${appTextStrongClass}`}>{formatCurrencyValue(view.allocatedAmount, view.currency, { maximumFractionDigits: 2 })} / {formatCurrencyValue(view.expectedAmount, view.currency, { maximumFractionDigits: 2 })}{view.outstandingAmount > 0 ? <span className="block text-xs">{formatCurrencyValue(view.outstandingAmount, view.currency, { maximumFractionDigits: 2 })} {isSpanish ? 'pendiente' : 'outstanding'}</span> : null}</p>
          <span className={`text-xs font-semibold ${statusClasses[view.status]}`}>{isSpanish ? (view.status === 'PAID' ? 'Pagado' : view.status === 'OVERDUE' ? 'Vencido' : view.status === 'PARTIAL' ? 'Parcial' : view.status === 'DUE' ? 'Vence hoy' : 'Próximo') : view.status}</span>
        </div>;
      })}
      </div>
    </details>
  </div>;
};
