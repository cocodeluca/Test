import React, { useMemo, useState } from 'react';
import { ArrowDownUp, Building2, ChevronRight, MapPin, Search } from 'lucide-react';
import type { OccupancyStatus } from '../../../common/types';
import { formatPercentage, formatPortfolioDisplayCurrency } from '../../../common/utils/formatting';
import { getSettingsCurrencyRates } from '../../../common/utils/fxRates';
import { useSettings } from '../context/SettingsContext';
import {
  appButtonPrimaryClass,
  appBorderClass,
  appPanelClass,
  appTextMutedClass,
  appTextStrongClass,
} from '../styles/dashboardTheme';
import {
  filterAndSortPropertyDirectoryItems,
  type PropertyDirectoryItem,
  type PropertyDirectorySort,
} from '../pages/propertiesDirectoryViewModel';

interface PropertyDirectoryProps {
  items: PropertyDirectoryItem[];
  onOpenProperty: (propertyId: string) => void;
  onAddProperty: () => void;
}

const occupancyTone: Record<OccupancyStatus, string> = {
  occupied: 'border-emerald-200 bg-white/95 text-emerald-800 dark:border-emerald-500/25 dark:bg-slate-950/90 dark:text-emerald-300',
  vacant: 'border-slate-200 bg-white/95 text-slate-700 dark:border-slate-700 dark:bg-slate-950/90 dark:text-slate-300',
  'tenant-to-be-confirmed': 'border-amber-200 bg-white/95 text-amber-800 dark:border-amber-500/25 dark:bg-slate-950/90 dark:text-amber-300',
};

const knownPropertyTypes = new Set([
  'Apartment',
  'House',
  'Garage / Parking',
  'Commercial Unit',
  'Storage Room',
  'Land',
  'Other',
]);

const countryTranslationKeys: Record<string, string> = {
  Spain: 'properties.form.countryOptions.spain',
  Argentina: 'properties.form.countryOptions.argentina',
  Portugal: 'properties.form.countryOptions.portugal',
  Other: 'properties.form.countryOptions.other',
};

export const PropertyDirectory: React.FC<PropertyDirectoryProps> = ({ items, onOpenProperty, onAddProperty }) => {
  const { settings, t } = useSettings();
  const [query, setQuery] = useState('');
  const [occupancy, setOccupancy] = useState<OccupancyStatus | 'all'>('all');
  const [sort, setSort] = useState<PropertyDirectorySort>('name');
  const fxRates = getSettingsCurrencyRates(settings);
  const visibleItems = useMemo(
    () => filterAndSortPropertyDirectoryItems(items, query, occupancy, sort),
    [items, occupancy, query, sort]
  );
  const formatValue = (value: number, currency: PropertyDirectoryItem['metrics']['valuationDisplayCurrency']) =>
    formatPortfolioDisplayCurrency(value, currency, 'valuation', { reportingCurrency: settings.currency, rateOverrides: fxRates, forceGrouping: true });
  const formatOperating = (value: number, currency: PropertyDirectoryItem['metrics']['operatingDisplayCurrency']) =>
    formatPortfolioDisplayCurrency(value, currency, 'operating', { reportingCurrency: settings.currency, rateOverrides: fxRates, forceGrouping: true });
  const occupancyLabel = (status: OccupancyStatus) => t(`properties.directory.occupancy.${status}`);

  return (
    <section aria-label={t('properties.directory.title')} className="mx-auto w-full max-w-[1360px] space-y-5">
      <div className="flex flex-col gap-2.5 rounded-2xl border border-[#e5e7eb] bg-white p-2.5 shadow-[0_8px_24px_-24px_rgba(15,23,42,0.28)] md:flex-row md:items-center">
        <label className="relative min-w-0 flex-1">
          <Search className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 ${appTextMutedClass}`} />
          <span className="sr-only">{t('properties.directory.searchLabel')}</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('properties.directory.searchPlaceholder')}
            className="h-10 w-full rounded-xl border border-[#e5e7eb] bg-white px-3 pl-9 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-sky-300 focus:ring-2 focus:ring-sky-100"
          />
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'occupied', 'vacant', 'tenant-to-be-confirmed'] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setOccupancy(status)}
              className={`rounded-full border px-3 py-2 text-xs font-semibold transition ${occupancy === status ? 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900' : `${appBorderClass} ${appTextMutedClass} hover:border-sky-300`}`}
            >
              {t(status === 'all' ? 'properties.directory.filters.all' : `properties.directory.occupancy.${status}`)}
            </button>
          ))}
        </div>
        <label className={`flex items-center gap-2 text-sm ${appTextMutedClass}`}>
          <ArrowDownUp className="h-4 w-4" />
          <span className="sr-only">{t('properties.directory.sortLabel')}</span>
          <select value={sort} onChange={(event) => setSort(event.target.value as PropertyDirectorySort)} className="h-10 rounded-xl border border-[#e5e7eb] bg-white px-3 text-sm text-slate-900 outline-none focus:border-sky-300 focus:ring-2 focus:ring-sky-100">
            <option value="name">{t('properties.directory.sort.name')}</option>
            <option value="value">{t('properties.directory.sort.value')}</option>
            <option value="cashflow">{t('properties.directory.sort.cashflow')}</option>
            <option value="rent">{t('properties.directory.sort.rent')}</option>
          </select>
        </label>
      </div>

      {items.length === 0 ? (
        <div className={`${appPanelClass} px-6 py-14 text-center`}>
          <Building2 className={`mx-auto h-9 w-9 ${appTextMutedClass}`} />
          <h3 className={`mt-4 text-xl font-semibold ${appTextStrongClass}`}>{t('propertiesUi.emptyTitle')}</h3>
          <p className={`mx-auto mt-2 max-w-lg text-sm ${appTextMutedClass}`}>{t('propertiesUi.emptyBody')}</p>
          <button type="button" onClick={onAddProperty} className={`mt-6 px-4 py-2.5 text-sm font-semibold ${appButtonPrimaryClass}`}>
            {t('properties.addProperty')}
          </button>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className={`${appPanelClass} px-6 py-14 text-center`}>
          <h3 className={`text-lg font-semibold ${appTextStrongClass}`}>{t('properties.directory.noResultsTitle')}</h3>
          <p className={`mt-2 text-sm ${appTextMutedClass}`}>{t('properties.directory.noResultsBody')}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-6">
          {visibleItems.map((item, index) => {
            const { property, metrics } = item;
            const ltvLabel = item.ltv === null ? t('common.notProvided') : formatPercentage(item.ltv);
            const isLastItem = index === visibleItems.length - 1;
            const isFirstItemInLastPair = index === visibleItems.length - 2;
            const centerAtTwoColumns = visibleItems.length % 2 === 1 && isLastItem;
            const centerAtThreeColumns =
              (visibleItems.length % 3 === 1 && isLastItem) ||
              (visibleItems.length % 3 === 2 && isFirstItemInLastPair);
            const threeColumnStart =
              visibleItems.length % 3 === 1 && isLastItem ? 'xl:col-start-3' : 'xl:col-start-2';
            const localizedPropertyType = item.propertyType
              ? knownPropertyTypes.has(item.propertyType)
                ? t(`properties.form.propertyTypeOptions.${item.propertyType}`)
                : item.propertyType
              : null;
            const localizedCountry = item.shortLocation
              .split(', ')
              .map((part) => countryTranslationKeys[part] ? t(countryTranslationKeys[part]) : part)
              .join(', ');
            const cardPlacement = [
              centerAtTwoColumns ? 'sm:col-start-2 xl:col-start-auto' : '',
              centerAtThreeColumns ? threeColumnStart : '',
            ].filter(Boolean).join(' ');
            return (
              <article key={property.id} className={`${appPanelClass} group overflow-hidden transition hover:-translate-y-0.5 hover:shadow-[0_18px_38px_-26px_rgba(15,23,42,0.45)] xl:col-span-2 ${cardPlacement}`}>
                <button type="button" onClick={() => onOpenProperty(property.id)} className="block w-full text-left" aria-label={`${t('properties.directory.open')} ${property.name}`}>
                  <div className="relative h-[12rem] overflow-hidden border-b border-[#e5e7eb] bg-[#f4f6f8]">
                    {item.heroImageUrl ? <img src={item.heroImageUrl} alt="" className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]" /> : <div className="flex h-full items-center justify-center bg-[#f4f6f8]"><Building2 className="h-8 w-8 text-slate-300" /></div>}
                    <div className="absolute left-3 top-3 flex max-w-[calc(100%-1.5rem)] flex-wrap gap-1.5">
                      <span className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold shadow-sm backdrop-blur-sm ${occupancyTone[property.occupancyStatus]}`}>{occupancyLabel(property.occupancyStatus)}</span>
                      {localizedPropertyType ? <span className="rounded-full border border-white/90 bg-white/95 px-2.5 py-1 text-[11px] font-semibold text-slate-800 shadow-sm backdrop-blur-sm">{localizedPropertyType}</span> : null}
                    </div>
                  </div>
                  <div className="p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className={`truncate text-xl font-semibold ${appTextStrongClass}`}>{property.name}</h3>
                        <p className={`mt-1.5 flex items-center gap-1 truncate text-sm ${appTextMutedClass}`}><MapPin className="h-3.5 w-3.5 shrink-0" />{localizedCountry || t('common.notProvided')}</p>
                      </div>
                    </div>
                    <div className={`mt-4 grid grid-cols-2 border-y ${appBorderClass}`}>
                      <div className={`border-b border-r py-3 pr-3 ${appBorderClass}`}><p className={`text-xs ${appTextMutedClass}`}>{t('properties.directory.metrics.rent')}</p><p className="mt-1 text-xl font-bold tracking-tight text-emerald-800 dark:text-emerald-300">{formatOperating(metrics.annualRentalIncome / 12, metrics.operatingDisplayCurrency)}</p></div>
                      <div className={`border-b py-3 pl-3 ${appBorderClass}`}><p className={`text-xs ${appTextMutedClass}`}>{t('properties.directory.metrics.cashflow')}</p><p className={`mt-1 text-xl font-bold tracking-tight ${metrics.netMonthlyCashflow >= 0 ? 'text-emerald-800 dark:text-emerald-300' : 'text-rose-800 dark:text-rose-300'}`}>{formatOperating(metrics.netMonthlyCashflow, metrics.operatingDisplayCurrency)}</p></div>
                      <div className="border-r py-2.5 pr-3"><p className={`text-xs ${appTextMutedClass}`}>{t('properties.directory.metrics.value')}</p><p className={`mt-1 text-base font-semibold ${appTextStrongClass}`}>{formatValue(metrics.currentEstimatedValue, metrics.valuationDisplayCurrency)}</p></div>
                      <div className="py-2.5 pl-3"><p className={`text-xs ${appTextMutedClass}`}>{item.ltv === null ? t('properties.directory.metrics.equity') : t('properties.directory.metrics.ltv')}</p><p className={`mt-1 text-base font-semibold ${appTextStrongClass}`}>{item.ltv === null ? formatValue(metrics.equity, metrics.valuationDisplayCurrency) : ltvLabel}</p></div>
                    </div>
                    <div className={`mt-2.5 flex items-center justify-between pt-1 text-sm font-semibold ${appTextStrongClass}`}><span>{t('properties.directory.openDetails')}</span><ChevronRight className="h-4 w-4 text-sky-600 dark:text-sky-300" /></div>
                  </div>
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
