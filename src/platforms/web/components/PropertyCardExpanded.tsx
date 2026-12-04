
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Bath,
  Banknote,
  BedDouble,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  Coins,
  Edit,
  Expand,
  FileText,
  FolderOpen,
  Home,
  Landmark,
  MapPin,
  Plus,
  Percent,
  Receipt,
  Ruler,
  Shield,
  StickyNote,
  TrendingUp,
  Trash2,
  Wallet2,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { Mortgage, Property } from '../../../common/types';
import {
  calculateCurrentRate,
  calculateRemainingMortgageMonths,
  calculatePropertyDetails,
} from '../../../common/utils/calculations';
import { calculatePropertyTaxRuntime } from '../../../common/tax';
import { convertCurrency } from '../../../common/utils/currency';
import {
  calculateLeaseAdjustmentHistory,
  calculateLeaseNextUpdateDate,
  getActiveLease,
  summarizeRentUpdateRule,
} from '../../../common/utils/leaseUpdates';
import {
  formatMortgageTermMonths,
  formatMortgageTermYears,
  formatPortfolioDisplayCurrency,
  formatPercentage,
} from '../../../common/utils/formatting';
import { useSettings } from '../context/SettingsContext';
import { normalizeGalleryUrls, useResolvedGalleryUrls } from '../hooks/useResolvedGalleryUrls';
import { ENABLE_REAL_PROPERTY_GALLERY } from '../utils/propertyGalleryFlags';
import { GALLERY_SAFE_MODE } from '../utils/gallerySafeMode';
import { getVisibleWorkspaceModules } from '../../../common/utils/workspace';
import { propertyTypeValues } from '../../../common/utils/propertyTypes';
import { getSettingsCurrencyRates } from '../../../common/utils/fxRates';
import {
  appBorderClass,
  appButtonMutedClass,
  appOverlayClass,
  appPanelClass,
  appPanelHeroClass,
  appPanelInsetClass,
  appPanelSoftClass,
  appSelectClass,
  appTextMutedClass,
  appTextSoftClass,
  appTextStrongClass,
  chartTooltipSurfaceClass,
} from '../styles/dashboardTheme';

import { RentHistory } from './RentHistory';
import { ExpenseHistory } from './ExpenseHistory';
import type { ExpenseObligation, ExpensePayment, PropertyExpenseRule, RentPayment, RentReceivable } from '../../../common/types';

interface PropertyCardProps {
  property: Property;
  mortgage?: Mortgage;
  onDelete: (id: string) => void;
  onEdit: (property: Property, section?: string | null) => void;
  onGenerateReport?: (property: Property) => void;
  activeTabOverride?: PropertyTab | null;
  onRequestTabChange?: (tab: PropertyTab) => void;
  tutorialTargetId?: string | null;
  rentReceivables?: RentReceivable[];
  rentPayments?: RentPayment[];
  propertyExpenseRules?: PropertyExpenseRule[];
  expenseObligations?: ExpenseObligation[];
  expensePayments?: ExpensePayment[];
}

export type PropertyTab =
  | 'overview'
  | 'finances'
  | 'mortgage'
  | 'documents'
  | 'taxes'
  | 'notes'
  | 'gallery';

export type AnnualWealthPartKey = 'cashflow' | 'principal' | 'appreciation';

export const mapAnnualWealthCreationParts = (
  labels: Record<AnnualWealthPartKey, string>,
  amounts: Record<AnnualWealthPartKey, number>
) => ([
  { key: 'cashflow' as const, label: labels.cashflow, amount: amounts.cashflow, color: amounts.cashflow < 0 ? '#dc2626' : '#15803D' },
  { key: 'principal' as const, label: labels.principal, amount: amounts.principal, color: amounts.principal < 0 ? '#dc2626' : '#397bd8' },
  { key: 'appreciation' as const, label: labels.appreciation, amount: amounts.appreciation, color: amounts.appreciation < 0 ? '#dc2626' : '#aab3c1' },
]);

export const getConsistentMonthlyMortgageSplit = (
  payment: number,
  interest: number | null,
  projectedPrincipal: number | null
) => ({
  interest,
  principal: interest === null ? projectedPrincipal : payment - interest,
});

export const roundAnnualWealthCreationAmounts = (amounts: Record<AnnualWealthPartKey, number>) => ({
  cashflow: Math.round(amounts.cashflow * 100) / 100,
  principal: Math.round(amounts.principal * 100) / 100,
  appreciation: Math.round(amounts.appreciation * 100) / 100,
});

export const getAfterTaxCashflowBridge = (
  annualCashflowBeforeTax: number,
  estimatedTax: number,
  annualAfterTaxCashflow: number
) => ({
  annualCashflowBeforeTax,
  estimatedTax,
  annualAfterTaxCashflow,
  monthlyAfterTaxCashflow: annualAfterTaxCashflow / 12,
});

export const getCashflowBreakdownKind = (
  label: string,
  incomeLabel: string,
  netCashflowLabel: string
): 'income' | 'outflow' | 'net' =>
  label === incomeLabel ? 'income' : label === netCashflowLabel ? 'net' : 'outflow';

export const getCashflowBreakdownDisplayValue = (
  formattedAmount: string,
  kind: 'income' | 'outflow' | 'net',
  amount?: number
): string => {
  if (kind === 'net' && amount !== undefined && amount >= 0) {
    return formattedAmount.replace(/^[\u2212-]\s*/, '');
  }
  if (kind !== 'outflow') return formattedAmount;
  return `\u2212${formattedAmount.replace(/^[\u2212-]\s*/, '')}`;
};

interface PropertyMetadataItem {
  key: string;
  icon: LucideIcon;
  value: string;
}

type PropertyDocumentCategoryKey =
  | 'legal'
  | 'mortgage'
  | 'rental'
  | 'expenses-tax'
  | 'insurance'
  | 'renovations'
  | 'other';

type PropertyDocumentStatus = 'uploaded' | 'missing' | 'upload-needed' | 'suggested';

interface PropertyDocumentCategoryMeta {
  key: PropertyDocumentCategoryKey;
  label: string;
}

interface PropertyDocumentListItem {
  id: string;
  name: string;
  category: PropertyDocumentCategoryKey;
  typeLabel: string;
  uploadedAt: string;
  sourceLabel: string;
  url?: string;
  status: PropertyDocumentStatus;
}

interface PropertyCriticalDocumentItem {
  id: string;
  name: string;
  category: PropertyDocumentCategoryKey;
  status: Exclude<PropertyDocumentStatus, 'suggested'>;
  supportingText: string;
}

const getFileNameFromUrl = (value: string, fallback: string) => {
  const cleanedValue = value.trim();

  if (!cleanedValue) {
    return fallback;
  }

  const normalized = cleanedValue.split('?')[0]?.split('#')[0] ?? cleanedValue;
  const fileName = normalized.split('/').pop() ?? normalized;

  return fileName || fallback;
};

const getDocumentTypeFromFileName = (fileName: string) => {
  const match = /\.([a-z0-9]+)$/i.exec(fileName);

  if (!match) {
    return 'Reference';
  }

  return match[1].toUpperCase();
};

const getOccupancyBadgeClasses = (status: string) => {
  switch (status) {
    case 'occupied':
      return 'border border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
    case 'vacant':
      return 'border border-rose-500/25 bg-rose-500/12 text-rose-700 dark:text-rose-300';
    default:
      return 'border border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-300';
  }
};

export const PropertyCard: React.FC<PropertyCardProps> = ({
  property,
  mortgage,
  onDelete,
  onEdit,
  onGenerateReport,
  activeTabOverride = null,
  onRequestTabChange,
  tutorialTargetId = null,
  rentReceivables = [],
  rentPayments = [],
  propertyExpenseRules = [],
  expenseObligations = [],
  expensePayments = [],
}) => {
  const { settings, t } = useSettings();
  const safeProperty = property ?? ({} as Property);
  const safeMortgage = mortgage ?? undefined;
  const fxRates = getSettingsCurrencyRates(settings);
  const isSpanish = settings.language === 'es';
  const languageDateLocale =
    settings.language === 'es' ? 'es-ES' : settings.language === 'pt' ? 'pt-PT' : 'en-US';
  const formatLanguageDate = (dateString: string) => {
    const date = new Date(dateString);

    if (Number.isNaN(date.getTime())) {
      return dateString;
    }

    return new Intl.DateTimeFormat(languageDateLocale, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(date);
  };
  const visibleModules = useMemo(() => getVisibleWorkspaceModules(settings), [settings]);
  const canGenerateReport = Boolean(onGenerateReport) && visibleModules.includes('reports');
  const details = calculatePropertyDetails(safeProperty, safeMortgage, fxRates, { requireCurrentActiveLease: true });
  const taxRuntime = calculatePropertyTaxRuntime(safeProperty, details.annualNetCashflow);
  const activeLease = getActiveLease(safeProperty);
  const leaseHistory = activeLease ? calculateLeaseAdjustmentHistory(activeLease) : [];
  const nextLeaseUpdateDate = activeLease ? calculateLeaseNextUpdateDate(activeLease) : '';
  const rentRuleSummary = activeLease ? summarizeRentUpdateRule(activeLease.rentUpdateRule) : '';

  const galleryImageRefs = useMemo(() => {
    if (Array.isArray(safeProperty.imageUrls) && safeProperty.imageUrls.length > 0) {
      return normalizeGalleryUrls(safeProperty.imageUrls);
    }

    return normalizeGalleryUrls(safeProperty.imageUrl ? [safeProperty.imageUrl] : []);
  }, [safeProperty.imageUrl, safeProperty.imageUrls]);
  const galleryImages = useResolvedGalleryUrls(galleryImageRefs);
  const galleryThumbnailRefs = useMemo(
    () => normalizeGalleryUrls(safeProperty.imageThumbnailUrls ?? []),
    [safeProperty.imageThumbnailUrls]
  );
  const galleryThumbnailImages = useResolvedGalleryUrls(galleryThumbnailRefs);
  useEffect(() => {
    if (!ENABLE_REAL_PROPERTY_GALLERY && galleryImages.length > 0) {
      console.debug('[property-gallery] real gallery disabled, using safe placeholder', {
        imageCount: galleryImages.length,
      });
    }
  }, [galleryImages.length]);

  const [selectedImageIndex, setSelectedImageIndex] = useState(
    Math.min(safeProperty.primaryImageIndex ?? 0, Math.max(galleryImages.length - 1, 0))
  );
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<PropertyTab>(activeTabOverride ?? 'overview');
  const [selectedDocumentCategory, setSelectedDocumentCategory] = useState<
    'all' | PropertyDocumentCategoryKey
  >('all');
  const [touchStartX, setTouchStartX] = useState<number | null>(null);

  const operatingCurrency = safeProperty.operatingCurrency ?? safeProperty.currency ?? 'EUR';
  const propertyValueCurrency =
    safeProperty.propertyValueCurrency ??
    safeProperty.currentEstimatedValueCurrency ??
    safeProperty.purchasePriceCurrency ??
    operatingCurrency;
  const purchasePriceCurrency = safeProperty.purchasePriceCurrency ?? propertyValueCurrency;
  const currentEstimatedValueCurrency =
    safeProperty.currentEstimatedValueCurrency ?? propertyValueCurrency;
  const rentCurrency =
    activeLease?.monthlyRentCurrency ?? safeProperty.monthlyRentCurrency ?? operatingCurrency;
  const depositCurrency =
    activeLease?.securityDepositCurrency ??
    safeProperty.rentalDepositCurrency ??
    rentCurrency;
  const lateFeeCurrency =
    activeLease?.lateFeeCurrency ?? safeProperty.lateFeeCurrency ?? rentCurrency;
  const mortgageDisplayCurrency = safeMortgage?.currency ?? operatingCurrency;
  const totalCost = safeProperty.totalInitialInvestment || safeProperty.totalPurchaseCost;
  const ownMoney = details.ownCapitalInvested.total;
  const setupCosts = Math.max(
    totalCost - convertCurrency(safeProperty.purchasePrice, purchasePriceCurrency, operatingCurrency),
    0
  );
  const formatOperatingAmount = (value: number, sourceCurrency: typeof operatingCurrency = operatingCurrency) =>
    formatPortfolioDisplayCurrency(value, sourceCurrency, 'operating', {
      reportingCurrency: settings.currency,
      rateOverrides: fxRates,
    });
  const formatValuationAmount = (
    value: number,
    sourceCurrency: typeof propertyValueCurrency = propertyValueCurrency
  ) =>
    formatPortfolioDisplayCurrency(value, sourceCurrency, 'valuation', {
      reportingCurrency: settings.currency,
      rateOverrides: fxRates,
    });
  const formatPreciseAmount = (
    value: number,
    sourceCurrency: typeof operatingCurrency,
    domain: 'operating' | 'valuation'
  ) => formatPortfolioDisplayCurrency(value, sourceCurrency, domain, {
    reportingCurrency: settings.currency,
    rateOverrides: fxRates,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const formatReturnPercentage = (value: number, denominator: number) =>
    denominator > 0 ? formatPercentage(value) : '—';
  const formatPerSquareMeterAmount = (
    value: number,
    sourceCurrency: typeof propertyValueCurrency = propertyValueCurrency
  ) =>
    formatPortfolioDisplayCurrency(value, sourceCurrency, 'valuation', {
      reportingCurrency: settings.currency,
      rateOverrides: fxRates,
    });
  const formatMortgageBalanceAmount = (value: number) =>
    formatPortfolioDisplayCurrency(
      convertCurrency(value, operatingCurrency, mortgageDisplayCurrency),
      mortgageDisplayCurrency,
      'valuation',
      {
        reportingCurrency: settings.currency,
        rateOverrides: fxRates,
      }
    );
  const formatMortgageOperatingAmount = (value: number | null) =>
    value === null
      ? t('common.notSpecified')
      : formatPortfolioDisplayCurrency(
          convertCurrency(value, operatingCurrency, mortgageDisplayCurrency),
          mortgageDisplayCurrency,
          'operating',
          {
            reportingCurrency: settings.currency,
            rateOverrides: fxRates,
          }
        );
  const formatMortgageOperatingPreciseAmount = (value: number | null) =>
    value === null
      ? t('common.notSpecified')
      : formatPortfolioDisplayCurrency(
          convertCurrency(value, operatingCurrency, mortgageDisplayCurrency),
          mortgageDisplayCurrency,
          'operating',
          {
            reportingCurrency: settings.currency,
            rateOverrides: fxRates,
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }
        );

  const panelClass = `${appPanelClass} overflow-hidden rounded-[22px]`;
  const nestedPanelClass = `${appPanelSoftClass} rounded-[18px] shadow-[0_10px_18px_-24px_rgba(15,23,42,0.08)] dark:shadow-[0_14px_26px_-30px_rgba(2,6,23,0.54)]`;
  const insetPanelClass = `${appPanelInsetClass} rounded-[18px]`;
  const sectionTitleClass = `text-[11px] font-semibold tracking-[-0.01em] ${appTextStrongClass}`;
  const labelClass = `text-[10px] font-medium ${appTextSoftClass}`;
  const valueClass = `mt-0.5 text-[0.96rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`;
  const sectionEditButtonClass = `inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${appButtonMutedClass} ${appTextMutedClass} shadow-none hover:border-slate-300/60 hover:text-slate-700 dark:hover:border-cyan-400/18 dark:hover:text-cyan-300`;
  const cardPaddingClass = 'p-3.5 sm:p-4';
  const successValueClass = 'text-[#15803D] dark:text-emerald-300 finance-positive-value';
  const warningValueClass = 'text-amber-700 dark:text-amber-300';
  const infoValueClass = 'text-teal-700 dark:text-teal-300';
  const accentValueClass = 'text-cyan-700 dark:text-cyan-300';
  const dangerValueClass = 'text-rose-700 dark:text-rose-300';
  const taxBadgeToneClasses = {
    neutral: `${appPanelInsetClass} ${appTextMutedClass}`,
    info: 'bg-cyan-500/12 text-cyan-700 dark:text-cyan-300',
    success: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    warning: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
  } as const;
  const renderSectionHeader = (
    title: string,
    section: string,
    subtitle?: string,
    editable = true
  ) => (
    <div className="flex items-start justify-between gap-2.5">
      <div>
        <h4 className={sectionTitleClass}>{title}</h4>
        {subtitle ? <p className={`mt-0.5 text-[12px] leading-4.5 ${appTextMutedClass}`}>{subtitle}</p> : null}
      </div>
      {editable ? (
        <button
          type="button"
          onClick={() => onEdit(property, section)}
          className={sectionEditButtonClass}
          title={t('common.edit')}
        >
          <Edit className="h-3.5 w-3.5" />
          <span className="sr-only">{t('common.edit')}</span>
        </button>
      ) : null}
    </div>
  );

  useEffect(() => {
    if (GALLERY_SAFE_MODE) {
      return;
    }
    if (galleryImages.length === 0) {
      setSelectedImageIndex(0);
      return;
    }

    const nextIndex = Math.min(safeProperty.primaryImageIndex ?? 0, Math.max(galleryImages.length - 1, 0));
    if (nextIndex !== (selectedImageIndex ?? 0) && typeof console !== 'undefined' && nextIndex >= galleryImages.length) {
      console.debug('[property-gallery] invalid selected image index', {
        index: nextIndex,
        length: galleryImages.length,
      });
    }
    setSelectedImageIndex(nextIndex);
  }, [galleryImages, safeProperty.primaryImageIndex, safeProperty.id]);

  useEffect(() => {
    setActiveTab('overview');
  }, [safeProperty.id]);

  useEffect(() => {
    setSelectedDocumentCategory('all');
  }, [safeProperty.id]);

  useEffect(() => {
    if (activeTabOverride) {
      setActiveTab(activeTabOverride);
    }
  }, [activeTabOverride]);

  const documentCategoryMeta = useMemo<PropertyDocumentCategoryMeta[]>(
    () => [
      { key: 'legal', label: isSpanish ? 'Legal' : 'Legal' },
      { key: 'mortgage', label: isSpanish ? 'Hipoteca' : 'Mortgage' },
      { key: 'rental', label: isSpanish ? 'Alquiler' : 'Rental' },
      { key: 'expenses-tax', label: isSpanish ? 'Gastos e impuestos' : 'Expenses & Tax' },
      { key: 'insurance', label: isSpanish ? 'Seguros' : 'Insurance' },
      { key: 'renovations', label: isSpanish ? 'Reformas' : 'Renovations' },
      { key: 'other', label: isSpanish ? 'Otros' : 'Other' },
    ],
    [isSpanish]
  );

  const formatDocumentDate = (dateString: string) => {
    if (!dateString) {
      return isSpanish ? 'Sin fecha' : 'No date';
    }

    const parsedDate = new Date(dateString);

    if (Number.isNaN(parsedDate.getTime())) {
      return dateString;
    }

    return new Intl.DateTimeFormat(languageDateLocale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(parsedDate);
  };

  const formatRelativeUpload = (dateString: string) => {
    if (!dateString) {
      return isSpanish ? 'Sin cargas todavia' : 'No uploads yet';
    }

    const parsedDate = new Date(dateString);

    if (Number.isNaN(parsedDate.getTime())) {
      return isSpanish ? 'Fecha no disponible' : 'Date unavailable';
    }

    const diffMs = Date.now() - parsedDate.getTime();
    const diffDays = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));

    if (diffDays === 0) {
      return isSpanish ? 'Hoy' : 'Today';
    }

    if (diffDays === 1) {
      return isSpanish ? 'Hace 1 dia' : '1 day ago';
    }

    return isSpanish ? `Hace ${diffDays} dias` : `${diffDays} days ago`;
  };

  const {
    uploadedDocuments,
    criticalDocuments,
    suggestedDocuments,
    allDocumentRows,
    documentCountsByCategory,
    lastUploadedAt,
  } = useMemo(() => {
    const uploadedRows: PropertyDocumentListItem[] = [];
    const criticalRows: PropertyCriticalDocumentItem[] = [];
    const suggestedRows: PropertyDocumentListItem[] = [];
    const allRows: PropertyDocumentListItem[] = [];
    const counts: Record<PropertyDocumentCategoryKey, number> = {
      legal: 0,
      mortgage: 0,
      rental: 0,
      'expenses-tax': 0,
      insurance: 0,
      renovations: 0,
      other: 0,
    };
    const registeredNames = new Set<string>();

    const registerUploadedDocument = (
      item: Omit<PropertyDocumentListItem, 'status'> & { status?: PropertyDocumentStatus }
    ) => {
      const normalizedName = item.name.trim().toLowerCase();

      if (registeredNames.has(normalizedName)) {
        return;
      }

      registeredNames.add(normalizedName);
      const nextRow: PropertyDocumentListItem = {
        ...item,
        status: item.status ?? 'uploaded',
      };

      uploadedRows.push(nextRow);
      allRows.push(nextRow);
      counts[nextRow.category] += 1;
    };

    const expenseCategoryForType = (expenseType: string): PropertyDocumentCategoryKey => {
      if (expenseType === 'property-tax') {
        return 'expenses-tax';
      }

      if (
        expenseType === 'home-insurance' ||
        expenseType === 'life-insurance' ||
        expenseType === 'rent-default-insurance'
      ) {
        return 'insurance';
      }

      return 'expenses-tax';
    };

    (property.recurringExpenses ?? []).forEach((expense) => {
      const baseCategory = expenseCategoryForType(expense.expenseType);
      const fallbackName = `${expense.label || 'Property'} ${baseCategory === 'insurance' ? 'policy' : 'record'}`;

      if (expense.documentUrl?.trim()) {
        const fileName = getFileNameFromUrl(expense.documentUrl, fallbackName);
        registerUploadedDocument({
          id: `expense-${expense.id}`,
          name: fileName,
          category: baseCategory,
          typeLabel: getDocumentTypeFromFileName(fileName),
          uploadedAt: expense.lastPaymentDate || expense.nextExpectedUpdateDate || '',
          sourceLabel: expense.label,
          url: expense.documentUrl,
        });
      }

      expense.paymentHistory.forEach((payment) => {
        if (!payment.attachedDocumentUrl?.trim()) {
          return;
        }

        const fileName = getFileNameFromUrl(
          payment.attachedDocumentUrl,
          `${expense.label || 'Expense'} receipt`
        );

        registerUploadedDocument({
          id: `expense-payment-${expense.id}-${payment.id}`,
          name: fileName,
          category: baseCategory,
          typeLabel: getDocumentTypeFromFileName(fileName),
          uploadedAt: payment.paymentDate || expense.lastPaymentDate || '',
          sourceLabel: payment.coveredPeriod || expense.label,
          url: payment.attachedDocumentUrl,
        });
      });
    });

    const hasRentalContext =
      Boolean(activeLease) ||
      property.occupancyStatus === 'occupied' ||
      Boolean(property.leaseType?.trim()) ||
      Boolean(property.leaseEndDate?.trim());
    const hasMortgageContext =
      Boolean(mortgage) || property.hasMortgage || property.currentMortgageBalance > 0;
    const hasInsuranceContext =
      (property.annualHomeInsurance ?? 0) > 0 ||
      (property.annualLifeInsurance ?? 0) > 0 ||
      (property.annualRentDefaultInsurance ?? 0) > 0 ||
      (property.recurringExpenses ?? []).some((expense) =>
        ['home-insurance', 'life-insurance', 'rent-default-insurance'].includes(expense.expenseType)
      );
    const hasTaxContext =
      (property.annualIBI ?? 0) > 0 ||
      (property.ibiAndLocalTaxesAnnual ?? 0) > 0 ||
      (property.recurringExpenses ?? []).some((expense) => expense.expenseType === 'property-tax');
    const hasRenovationContext =
      (property.renovationCosts ?? 0) > 0 ||
      property.renovationConservation > 0 ||
      property.renovationImprovements > 0 ||
      property.renovatedYear != null;

    criticalRows.push({
      id: 'critical-purchase-deed',
      name: isSpanish ? 'Escritura de compraventa' : 'Purchase deed',
      category: 'legal',
      status: 'upload-needed',
      supportingText: property.purchaseDate
        ? formatLanguageDate(property.purchaseDate)
        : isSpanish
        ? 'Documento base de titularidad'
        : 'Primary ownership record',
    });

    if (hasMortgageContext) {
      criticalRows.push({
        id: 'critical-mortgage',
        name: isSpanish ? 'Acuerdo hipotecario' : 'Mortgage agreement',
        category: 'mortgage',
        status: 'upload-needed',
        supportingText:
          mortgage?.lenderName ||
          property.lenderName ||
          (isSpanish ? 'Financiacion activa' : 'Financing active'),
      });
    }

    if (hasRentalContext) {
      criticalRows.push({
        id: 'critical-rental',
        name: isSpanish ? 'Contrato de alquiler' : 'Rental agreement',
        category: 'rental',
        status: 'upload-needed',
        supportingText:
          activeLease?.endDate || property.leaseEndDate
            ? formatLanguageDate(activeLease?.endDate ?? property.leaseEndDate ?? '')
            : property.leaseType || (isSpanish ? 'Tenencia activa' : 'Active tenancy'),
      });
    }

    if (hasInsuranceContext) {
      criticalRows.push({
        id: 'critical-insurance',
        name: isSpanish ? 'Poliza de seguro' : 'Insurance policy',
        category: 'insurance',
        status: uploadedRows.some((item) => item.category === 'insurance') ? 'uploaded' : 'upload-needed',
        supportingText: isSpanish ? 'Cobertura del inmueble' : 'Property coverage record',
      });
    }

    if (hasTaxContext) {
      criticalRows.push({
        id: 'critical-tax',
        name: isSpanish ? 'Recibo fiscal' : 'Tax receipt',
        category: 'expenses-tax',
        status: uploadedRows.some((item) => item.category === 'expenses-tax') ? 'uploaded' : 'upload-needed',
        supportingText: isSpanish ? 'Impuestos y tasas del inmueble' : 'Property tax and local charges',
      });
    }

    const suggestionCandidates: Array<{
      id: string;
      name: string;
      category: PropertyDocumentCategoryKey;
      typeLabel: string;
      supportingText: string;
    }> = [
      {
        id: 'suggested-purchase-deed',
        name: isSpanish ? 'Escritura de compraventa' : 'Purchase deed',
        category: 'legal',
        typeLabel: isSpanish ? 'Documento legal' : 'Legal record',
        supportingText: isSpanish ? 'Titularidad y adquisicion' : 'Ownership and acquisition',
      },
      ...(hasInsuranceContext
        ? [
            {
              id: 'suggested-insurance-policy',
              name: isSpanish ? 'Poliza de seguro' : 'Insurance policy',
              category: 'insurance' as const,
              typeLabel: isSpanish ? 'Poliza' : 'Policy',
              supportingText: isSpanish ? 'Cobertura principal' : 'Primary coverage',
            },
          ]
        : []),
      ...(hasTaxContext
        ? [
            {
              id: 'suggested-tax-receipt',
              name: isSpanish ? 'Recibo fiscal' : 'Tax receipt',
              category: 'expenses-tax' as const,
              typeLabel: isSpanish ? 'Recibo' : 'Receipt',
              supportingText: isSpanish ? 'IBI y tasas locales' : 'IBI and local taxes',
            },
          ]
        : []),
      ...(hasMortgageContext
        ? [
            {
              id: 'suggested-mortgage-deed',
              name: isSpanish ? 'Escritura hipotecaria' : 'Mortgage deed',
              category: 'mortgage' as const,
              typeLabel: isSpanish ? 'Financiacion' : 'Financing',
              supportingText:
                mortgage?.lenderName ||
                property.lenderName ||
                (isSpanish ? 'Hipoteca activa' : 'Active mortgage'),
            },
          ]
        : []),
      ...(hasRentalContext
        ? [
            {
              id: 'suggested-rental-agreement',
              name: isSpanish ? 'Contrato de alquiler' : 'Rental agreement',
              category: 'rental' as const,
              typeLabel: isSpanish ? 'Arrendamiento' : 'Lease',
              supportingText: property.leaseType || (isSpanish ? 'Contexto de alquiler' : 'Rental context'),
            },
          ]
        : []),
      ...(hasRenovationContext
        ? [
            {
              id: 'suggested-renovation-file',
              name: isSpanish ? 'Archivo de reforma' : 'Renovation file',
              category: 'renovations' as const,
              typeLabel: isSpanish ? 'Proyecto' : 'Project',
              supportingText: isSpanish ? 'Facturas y alcance de obra' : 'Invoices and scope of work',
            },
          ]
        : []),
    ];

    suggestionCandidates.forEach((candidate) => {
      if (registeredNames.has(candidate.name.toLowerCase())) {
        return;
      }

      const row: PropertyDocumentListItem = {
        id: candidate.id,
        name: candidate.name,
        category: candidate.category,
        typeLabel: candidate.typeLabel,
        uploadedAt: '',
        sourceLabel: candidate.supportingText,
        status: 'suggested',
      };

      suggestedRows.push(row);
      allRows.push(row);
    });

    allRows.sort((left, right) => {
      if (left.status === 'uploaded' && right.status !== 'uploaded') {
        return -1;
      }

      if (left.status !== 'uploaded' && right.status === 'uploaded') {
        return 1;
      }

      if (left.uploadedAt && right.uploadedAt) {
        return new Date(right.uploadedAt).getTime() - new Date(left.uploadedAt).getTime();
      }

      if (left.uploadedAt) {
        return -1;
      }

      if (right.uploadedAt) {
        return 1;
      }

      return left.name.localeCompare(right.name);
    });

    const sortedUploads = [...uploadedRows].sort(
      (left, right) => new Date(right.uploadedAt || 0).getTime() - new Date(left.uploadedAt || 0).getTime()
    );

    return {
      uploadedDocuments: sortedUploads,
      criticalDocuments: criticalRows,
      suggestedDocuments: suggestedRows,
      allDocumentRows: allRows,
      documentCountsByCategory: counts,
      lastUploadedAt: sortedUploads.find((item) => item.uploadedAt)?.uploadedAt ?? '',
    };
  }, [activeLease, isSpanish, languageDateLocale, mortgage, property]);

  const filteredDocumentRows =
    selectedDocumentCategory === 'all'
      ? allDocumentRows
      : allDocumentRows.filter((item) => item.category === selectedDocumentCategory);
  const filteredDocumentsCount = filteredDocumentRows.length;
  const categoriesUsedCount = Object.values(documentCountsByCategory).filter((count) => count > 0).length;
  const missingCriticalDocumentsCount = criticalDocuments.filter(
    (item) => item.status !== 'uploaded'
  ).length;

  const occupancyLabel =
    property.occupancyStatus === 'occupied'
      ? t('properties.status.occupied')
      : property.occupancyStatus === 'vacant'
      ? t('properties.status.vacant')
      : t('properties.status.tbc');
  const localizedPropertyType =
    property.propertyType && propertyTypeValues.includes(property.propertyType as (typeof propertyTypeValues)[number])
      ? t(`properties.form.propertyTypeOptions.${property.propertyType}`)
      : property.propertyType;
  const localizedCountry =
    property.country === 'Spain'
      ? t('properties.form.countryOptions.spain')
      : property.country;
  const localizePropertyValue = (value: string | undefined) => {
    if (!value || !isSpanish) return value;
    const translations: Record<string, string> = {
      Furnished: 'Amueblado',
      Unfurnished: 'Sin amueblar',
      Renovated: 'Reformado',
      'Long-term residential': 'Residencial de larga duración',
      'Short-term': 'Corta estancia',
      Seasonal: 'Temporal',
      Tourist: 'Turístico',
    };
    return translations[value] ?? value;
  };
  const currencyContextLabel =
    settings.currency === 'ARS'
      ? isSpanish
        ? 'Patrimonio en USD · Operación en ARS'
        : 'Wealth in USD · Operations in ARS'
      : propertyValueCurrency === operatingCurrency
      ? `Valor y operación en ${propertyValueCurrency}`
      : `Valor base en ${propertyValueCurrency} · Operación en ${operatingCurrency}`;

  const pieData = [
    {
      name: t('properties.form.monthlyOperatingExpenses'),
      value: details.monthlyOperatingExpenses,
      color: '#f59e0b',
    },
    {
      name: t('properties.form.monthlyInsuranceCost'),
      value: details.monthlyInsuranceExpenses,
      color: '#0f766e',
    },
    {
      name: t('mortgages.card.monthlyPayment'),
      value: details.monthlyMortgagePayment,
      color: '#1e293b',
    },
    {
      name: t('properties.labels.netCashFlow'),
      value: Math.max(details.netMonthlyCashflow, 0),
      color: '#10b981',
    },
  ];

  const projectedAnnualAppreciationAmount = convertCurrency(
    safeProperty.currentEstimatedValue *
      ((safeProperty.expectedAnnualAppreciationPct ?? safeProperty.expectedPropertyAppreciationPct ?? 0) / 100),
    currentEstimatedValueCurrency,
    operatingCurrency,
    fxRates
  );
  const annualWealthAmounts = roundAnnualWealthCreationAmounts({
    cashflow: details.annualNetCashflow,
    principal: details.annualPrincipalAmortized ?? 0,
    appreciation: projectedAnnualAppreciationAmount,
  });
  const afterTaxCashflowBridge = getAfterTaxCashflowBridge(
    details.annualNetCashflow,
    taxRuntime.generic.estimatedTax,
    taxRuntime.generic.annualAfterTaxCashflow
  );
  const annualValueCreation = Object.values(annualWealthAmounts).reduce((total, amount) => total + amount, 0);
  const monthlyMortgageSplit = getConsistentMonthlyMortgageSplit(
    details.monthlyMortgagePayment,
    details.monthlyMortgageInterest,
    details.monthlyPrincipalAmortized
  );
  const totalOperatingAndInsurance =
    details.monthlyOperatingExpenses + details.monthlyInsuranceExpenses;
  const financeKpis: Array<{
    label: string;
    value: string;
    icon: LucideIcon;
    tone: 'success' | 'info' | 'warning';
    emphasis?: 'primary';
  }> = [
    {
      label: t('properties.form.netMonthlyCashflow'),
      value: formatOperatingAmount(details.netMonthlyCashflow),
      icon: Wallet2,
      tone: details.netMonthlyCashflow >= 0 ? 'success' : 'warning',
      emphasis: 'primary',
    },
    {
      label: t('properties.labels.netYield'),
      value: formatReturnPercentage(details.netYield, safeProperty.currentEstimatedValue),
      icon: CircleDollarSign,
      tone: 'success',
    },
    {
      label: 'ROCE',
      value: formatReturnPercentage(details.roce, details.investedCapital),
      icon: TrendingUp,
      tone: 'info',
    },
    {
      label: t('dashboard.annualValueCreation'),
      value: formatPreciseAmount(annualValueCreation, operatingCurrency, 'operating'),
      icon: Banknote,
      tone: 'warning',
    },
  ];
  const breakdownCards = [
    {
      label: t('properties.labels.monthlyRent'),
      amount: details.monthlyRent,
      value: formatOperatingAmount(details.monthlyRent),
      percentage:
        details.monthlyRent > 0 ? formatPercentage(100, 1) : formatPercentage(0, 1),
      amountShare:
        details.monthlyRent > 0
          ? formatPercentage((details.monthlyRent / Math.max(details.monthlyRent + totalOperatingAndInsurance + details.monthlyMortgagePayment, 1)) * 100, 0)
          : formatPercentage(0, 0),
      color: '#10b981',
      surface: '#f8fffb',
      border: '#dcefe5',
      valueClass: successValueClass,
      emphasis: 'major' as const,
    },
    {
      label: t('properties.form.monthlyOperatingExpenses'),
      amount: details.monthlyOperatingExpenses,
      value: formatOperatingAmount(details.monthlyOperatingExpenses),
      percentage:
        details.monthlyRent > 0
          ? formatPercentage((details.monthlyOperatingExpenses / details.monthlyRent) * 100, 1)
          : formatPercentage(0, 1),
      amountShare:
        details.totalMonthlyExpenses > 0
          ? formatPercentage((details.monthlyOperatingExpenses / details.totalMonthlyExpenses) * 100, 0)
          : formatPercentage(0, 0),
      color: '#f59e0b',
      surface: '#fffdf7',
      border: '#f1e6c9',
      valueClass: warningValueClass,
      emphasis: 'minor' as const,
    },
    {
      label: t('properties.form.monthlyInsuranceCost'),
      amount: details.monthlyInsuranceExpenses,
      value: formatOperatingAmount(details.monthlyInsuranceExpenses),
      percentage:
        details.monthlyRent > 0
          ? formatPercentage((details.monthlyInsuranceExpenses / details.monthlyRent) * 100, 1)
          : formatPercentage(0, 1),
      amountShare:
        details.totalMonthlyExpenses > 0
          ? formatPercentage((details.monthlyInsuranceExpenses / details.totalMonthlyExpenses) * 100, 0)
          : formatPercentage(0, 0),
      color: '#36506b',
      surface: '#fbfcfd',
      border: '#e3e9ee',
      valueClass: infoValueClass,
      emphasis: 'minor' as const,
    },
    {
      label: t('mortgages.card.monthlyPayment'),
      amount: details.monthlyMortgagePayment,
      value: formatOperatingAmount(details.monthlyMortgagePayment),
      percentage:
        details.monthlyRent > 0
          ? formatPercentage((details.monthlyMortgagePayment / details.monthlyRent) * 100, 1)
          : formatPercentage(0, 1),
      amountShare:
        details.totalMonthlyExpenses > 0
          ? formatPercentage((details.monthlyMortgagePayment / details.totalMonthlyExpenses) * 100, 0)
          : formatPercentage(0, 0),
      color: '#1e293b',
      surface: '#fcfcfd',
      border: '#e6e8ec',
      valueClass: appTextStrongClass,
      emphasis: 'strongOutflow' as const,
    },
    {
      label: t('properties.form.netMonthlyCashflow'),
      amount: details.netMonthlyCashflow,
      value: formatOperatingAmount(details.netMonthlyCashflow),
      percentage:
        details.monthlyRent > 0
          ? formatPercentage((details.netMonthlyCashflow / details.monthlyRent) * 100, 1)
          : formatPercentage(0, 1),
      amountShare:
        details.monthlyRent > 0
          ? formatPercentage((Math.abs(details.netMonthlyCashflow) / details.monthlyRent) * 100, 0)
          : formatPercentage(0, 0),
      color: details.netMonthlyCashflow >= 0 ? '#0f766e' : '#e11d48',
      surface: details.netMonthlyCashflow >= 0 ? '#f8fffb' : '#fff8f8',
      border: details.netMonthlyCashflow >= 0 ? '#dbeee6' : '#f5dfe3',
      valueClass: details.netMonthlyCashflow >= 0 ? successValueClass : dangerValueClass,
      emphasis: 'major' as const,
    },
  ];
  const investmentSummaryRows = [
    {
      label: t('properties.form.purchasePrice'),
      value: formatValuationAmount(property.purchasePrice, purchasePriceCurrency),
      valueClass: appTextStrongClass,
    },
    {
      label: t('properties.labels.ownMoney'),
      value: ownMoney === null ? t('common.notSpecified') : formatOperatingAmount(ownMoney),
      valueClass: appTextStrongClass,
    },
    {
      label: t('properties.labels.setupCosts'),
      value: formatValuationAmount(setupCosts),
      valueClass: appTextStrongClass,
    },
    {
      label: t('properties.labels.totalCost'),
      value: formatValuationAmount(totalCost),
      valueClass: successValueClass,
      emphasize: true,
    },
  ];
  const ownCapitalRows: Array<{ label: string; value: number; negative?: boolean }> = [];
  if (details.ownCapitalInvested.status === 'exact') {
    const ownCapital = details.ownCapitalInvested;
    if (ownCapital.purchasePrice !== null) ownCapitalRows.push({ label: t('properties.form.purchasePrice'), value: ownCapital.purchasePrice });
    if (ownCapital.mortgageFinancing !== null) ownCapitalRows.push({ label: t('properties.labels.mortgageFinancing'), value: ownCapital.mortgageFinancing, negative: true });
    if (ownCapital.acquisitionCosts !== null) ownCapitalRows.push({ label: t('properties.labels.acquisitionCosts'), value: ownCapital.acquisitionCosts });
    if ((ownCapital.mortgageFinancingCosts ?? 0) > 0) ownCapitalRows.push({ label: t('properties.labels.mortgageFinancingCosts'), value: ownCapital.mortgageFinancingCosts! });
    if (ownCapital.initialRenovationAndSetup !== null) ownCapitalRows.push({ label: t('properties.labels.initialRenovationSetup'), value: ownCapital.initialRenovationAndSetup });
    if ((ownCapital.otherOwnFundedCosts ?? 0) > 0) ownCapitalRows.push({ label: t('properties.form.otherInitialOwnFundedCosts'), value: ownCapital.otherOwnFundedCosts! });
  }
  const returnMetricRows = [
    {
      label: t('properties.labels.grossYield'),
      value: formatReturnPercentage(details.grossYield, safeProperty.currentEstimatedValue),
      icon: Coins,
      valueClass: appTextStrongClass,
    },
    {
      label: t('properties.labels.netYield'),
      value: formatReturnPercentage(details.netYield, safeProperty.currentEstimatedValue),
      icon: CircleDollarSign,
      valueClass: successValueClass,
    },
    {
      label: 'ROCE',
      value: formatReturnPercentage(details.roce, details.investedCapital),
      icon: TrendingUp,
      valueClass: accentValueClass,
    },
    {
      label: t('properties.labels.historicalAppreciation'),
      value: formatPercentage(details.appreciationPercentage),
      icon: ArrowDownUp,
      valueClass: appTextStrongClass,
    },
  ];
  const annualWealthParts = mapAnnualWealthCreationParts(
    {
      cashflow: t('dashboard.annualCashflowMetric'),
      principal: t('dashboard.annualPrincipalPaydown'),
      appreciation: t('dashboard.projectedAppreciation'),
    },
    {
      ...annualWealthAmounts,
    }
  );
  const operatingExpenseRows = [
    {
      label: t('properties.form.propertyManagement'),
      value: formatOperatingAmount(details.annualManagementFees),
    },
    {
      label: t('properties.form.annualCommunityFees'),
      value: formatOperatingAmount(details.annualCommunityFees),
    },
    {
      label: t('properties.form.annualIBI'),
      value: formatOperatingAmount(details.annualIbi),
    },
  ];
  const managementFeeUsesRateFallback =
    (safeProperty.annualManagementFees ?? 0) <= 0 &&
    (safeProperty.propertyManagementRate ?? 0) > 0 &&
    !(safeProperty.recurringExpenses ?? []).some((expense) => expense.expenseType === 'management-fees');
  const insuranceRows = [
    {
      label: t('properties.form.annualHomeInsurance'),
      value: formatOperatingAmount(details.annualHomeInsurance),
    },
    {
      label: t('properties.form.annualRentDefaultInsurance'),
      value: formatOperatingAmount(details.annualRentDefaultInsurance),
    },
    {
      label: t('properties.form.annualLifeInsurance'),
      value: formatOperatingAmount(details.annualLifeInsurance),
    },
  ];

  const heroMetrics = [
    {
      label: t('properties.labels.estimatedValue'),
      value: formatValuationAmount(property.currentEstimatedValue, currentEstimatedValueCurrency),
      tone: appTextStrongClass,
    },
    {
      label: t('properties.labels.monthlyRent'),
      value: formatOperatingAmount(details.monthlyRent),
      tone: successValueClass,
    },
    {
      label: t('properties.form.netMonthlyCashflow'),
      value: formatOperatingAmount(details.netMonthlyCashflow),
      tone: details.netMonthlyCashflow >= 0 ? successValueClass : dangerValueClass,
    },
    {
      label: t('mortgages.card.currentBalance'),
      value: formatMortgageBalanceAmount(details.currentMortgageBalance),
      tone: appTextStrongClass,
    },
  ];
  const operatingSummaryMetrics = [
    {
      label: t('properties.labels.monthlyRent'),
      value: formatOperatingAmount(details.monthlyRent),
      tone: successValueClass,
    },
    {
      label: t('properties.labels.totalExpenses'),
      value: formatOperatingAmount(details.totalMonthlyExpenses),
      tone: warningValueClass,
    },
    {
      label: t('properties.form.netMonthlyCashflow'),
      value: formatOperatingAmount(details.netMonthlyCashflow),
      tone: details.netMonthlyCashflow >= 0 ? successValueClass : dangerValueClass,
    },
  ];
  const patrimonySummaryMetrics = [
    {
      label: t('mortgages.card.currentBalance'),
      value: formatMortgageBalanceAmount(details.currentMortgageBalance),
      tone: appTextStrongClass,
    },
    {
      label: 'ROCE',
      value: formatReturnPercentage(details.roce, details.investedCapital),
      tone: accentValueClass,
    },
  ];
  const galleryEmptyTitle = isSpanish ? 'Todavía no hay imágenes cargadas' : 'No images uploaded yet';
  const galleryEmptyBody = isSpanish
    ? 'Añade fotos para completar la vista de la propiedad.'
    : 'Add photos to complete the property view.';
  const mortgageEmptyTitle = isSpanish ? 'No hay hipoteca vinculada' : 'No mortgage linked';
  const mortgageEmptyBody = isSpanish
    ? 'Puedes añadirla más adelante si la propiedad tiene financiación.'
    : 'You can add it later if the property has financing.';
  const mortgageRateValue: number | null =
    (mortgage
      ? [
          calculateCurrentRate(mortgage),
          mortgage.currentInterestRate,
          mortgage.interestRate,
          mortgage.baseInterestRate,
          mortgage.initialInterestRate,
        ].find((value): value is number => typeof value === 'number' && Number.isFinite(value))
      : property.initialInterestRateYear1 > 0
      ? property.initialInterestRateYear1
      : null) ?? null;
  const mortgageRemainingMonths = mortgage ? calculateRemainingMortgageMonths(mortgage) : 0;
  const mortgageRemainingTermLabel =
    mortgage && mortgageRemainingMonths > 0
      ? formatMortgageTermMonths(mortgageRemainingMonths)
      : mortgage?.mortgageTermMonths
      ? formatMortgageTermMonths(mortgage.mortgageTermMonths)
      : property.mortgageTermYears
      ? formatMortgageTermYears(property.mortgageTermYears)
      : t('common.notSpecified');
  const mortgageLenderLabel = mortgage?.lenderName || property.lenderName || t('common.notSpecified');
  const mortgageRateTypeLabel = mortgage
    ? mortgage.fixedOrVariable === 'variable'
      ? t('properties.mortgageImpact.variableRate')
      : t('properties.mortgageImpact.fixedRate')
    : t('common.notSpecified');
  const rawMortgageType = mortgage?.mortgageType?.trim();
  const mortgageTypeLabel = rawMortgageType === 'Fixed bonificable'
    ? isSpanish ? 'Fija bonificada' : 'Fixed with discounts'
    : rawMortgageType === 'Fixed'
      ? isSpanish ? 'Fija' : 'Fixed'
      : rawMortgageType === 'Variable'
        ? isSpanish ? 'Variable' : 'Variable'
        : rawMortgageType || mortgageRateTypeLabel;
  const mortgageRentBurdenLabel =
    details.monthlyRent > 0 && details.monthlyMortgagePayment > 0
      ? t('properties.mortgageImpact.rentBurden', {
          percentage: formatPercentage(details.mortgagePercentageOfRent, 0),
        })
      : t('properties.mortgageImpact.rentBurdenUnavailable');
  const mortgageProfileLabel = mortgage
    ? mortgage.fixedOrVariable === 'variable'
      ? t('properties.mortgageImpact.profileVariable', {
          term: mortgageRemainingTermLabel,
        })
      : t('properties.mortgageImpact.profileFixed', {
          term: mortgageRemainingTermLabel,
        })
    : t('properties.mortgageImpact.profileFallback');
  const taxSummaryLabels = {
    taxTitle: isSpanish ? 'Fiscalidad' : 'Tax',
    taxSubtitle: isSpanish
      ? 'Consulta el resultado fiscal estimado y cómo se refleja en el flujo neto de esta propiedad.'
      : 'Understand your tax position and after-tax cashflow for this property.',
    personalTaxProfile: isSpanish ? 'Perfil fiscal personal' : 'Personal Tax Profile',
    personalTaxProfileHelp: isSpanish
      ? 'Supuestos contextuales usados para calcular este resumen fiscal.'
      : 'Contextual assumptions used to calculate this tax summary.',
    editAssumptions: isSpanish ? 'Editar supuestos' : 'Edit assumptions',
    filingMode: isSpanish ? 'Modo de declaracion' : 'Filing mode',
    taxResidency: isSpanish ? 'Residencia fiscal' : 'Tax residency',
    country: isSpanish ? 'Pais' : 'Country',
    taxResultFlow: isSpanish ? 'Base imponible estimada' : 'Estimated taxable income',
    taxResultFlowHelp: isSpanish
      ? 'La base imponible y el impuesto se calculan con los supuestos fiscales; el puente de cashflow se muestra por separado.'
      : 'The taxable income and estimated tax use the saved tax assumptions; the cashflow bridge is shown separately.',
    cashflowBridgeTitle: isSpanish ? 'Puente de cashflow' : 'Cashflow bridge',
    cashflowBridgeHelp: isSpanish
      ? 'El impuesto estimado se resta del cashflow anual antes de impuestos; el resultado anual se divide entre 12.'
      : 'Estimated tax is subtracted from annual cashflow before tax; the annual result is divided by 12.',
    cashflowBeforeTax: isSpanish ? 'Cashflow anual antes de impuestos' : 'Annual cashflow before tax',
    annualAmount: isSpanish ? 'Importe anual' : 'Annual amount',
    totalDeductibleExpenses: isSpanish ? 'Total gastos deducibles' : 'Total deductible expenses',
    assumptionsPanel: isSpanish ? 'Supuestos fiscales' : 'Tax assumptions',
    assumptionsPanelHelp: isSpanish
      ? 'Resumen practico de reglas, alcance y advertencias.'
      : 'Practical summary of rules, scope, and guardrails.',
    practicalNotes: isSpanish ? 'Notas practicas' : 'Practical notes',
    noValue: isSpanish ? 'No especificado' : 'Not specified',
    grossRentalIncome: isSpanish ? 'Ingreso bruto por alquiler' : 'Gross rental income',
    deductibleExpenses: isSpanish ? 'Gastos deducibles' : 'Deductible expenses',
    nonDeductibleExpenses: isSpanish ? 'Gastos no deducibles' : 'Non-deductible expenses',
    netIncomeBeforeTax: isSpanish ? 'Base imponible antes del impuesto' : 'Taxable income before estimated tax',
    estimatedTax: isSpanish ? 'Impuesto estimado' : 'Estimated tax',
    annualAfterTaxCashflow: isSpanish ? 'Flujo anual después de impuestos' : 'Annual after-tax cashflow',
    monthlyAfterTaxCashflow: isSpanish ? 'Flujo mensual después de impuestos' : 'Monthly after-tax cashflow',
    ownershipPercentage: isSpanish ? 'Porcentaje de titularidad' : 'Ownership percentage',
    taxYear: isSpanish ? 'Año fiscal' : 'Tax year',
    taxModule: isSpanish ? 'Módulo fiscal' : 'Tax module',
    deductibleExpensesTitle: isSpanish ? 'Gastos deducibles' : 'Deductible expenses',
    deductibleExpensesHelp: isSpanish
      ? 'Categorías comunes reutilizadas entre módulos fiscales.'
      : 'Country-neutral categories reused across tax modules.',
    notesAndDisclaimers: isSpanish ? 'Notas y aclaraciones' : 'Notes & disclaimers',
    spainTaxRules: isSpanish ? 'Reglas fiscales de España' : 'Spain tax rules',
    spainTaxRulesHelp: isSpanish
      ? 'Se carga solo para propiedades en España.'
      : 'Loaded only for properties in Spain.',
    ownerType: isSpanish ? 'Tipo de titular' : 'Owner type',
    rentalType: isSpanish ? 'Tipo de alquiler' : 'Rental type',
    autonomousCommunity: isSpanish ? 'Comunidad autónoma' : 'Autonomous community',
    reductionRate: isSpanish ? 'Reducción aplicable' : 'Reduction rate',
    estimatedMarginalRate: isSpanish
      ? 'Tipo marginal estimado de IRPF'
      : 'Estimated personal marginal IRPF rate',
    taxableIncomeAfterReduction: isSpanish
      ? 'Base imponible tras reducción de vivienda'
      : 'Taxable income after housing reduction',
    spainDeductibleLabels: isSpanish ? 'Etiquetas deducibles en España' : 'Spain-specific deductible labels',
    howSpainWorks: isSpanish ? 'Cómo funciona en España' : 'How this works in Spain',
    oneTimeLeasing: isSpanish ? 'Coste puntual de captación' : 'One-time leasing',
    rentFlowSummary: isSpanish
      ? `${formatOperatingAmount(details.monthlyRent)} de ingresos y ${formatOperatingAmount(details.totalMonthlyExpenses)} de costes`
      : `${formatOperatingAmount(details.monthlyRent)} in and ${formatOperatingAmount(details.totalMonthlyExpenses)} out`,
    nextRentUpdate: isSpanish ? 'Próxima actualización' : 'Next rent update',
    rentUpdateRule: isSpanish ? 'Regla de actualización' : 'Rent update rule',
    actual12mExpenses: isSpanish ? 'Gastos reales últimos 12 meses' : 'Actual trailing 12M expenses',
    projected12mExpenses: isSpanish ? 'Gastos proyectados próximos 12 meses' : 'Projected next 12M expenses',
    appliedPercent: isSpanish ? '% aplicado' : '% applied',
    index: isSpanish ? 'Índice' : 'Index',
    noRentAdjustments: isSpanish
      ? 'Todavía no hay actualizaciones de renta registradas.'
      : 'No rent adjustments recorded yet.',
  };

  const taxModuleDisplayLabel = isSpanish
    ? ({
        'Spain Tax Module': 'Módulo fiscal de España',
        'Portugal Tax Module': 'Módulo fiscal de Portugal',
        'Argentina Tax Module': 'Módulo fiscal de Argentina',
        'Generic Tax Module': 'Módulo fiscal general',
      } as Record<string, string>)[taxRuntime.profile.label] ?? taxRuntime.profile.label
    : taxRuntime.profile.label;
  const taxResidencyCountry =
    settings.taxProfile.taxResidencyCountry?.trim() || localizedCountry || taxSummaryLabels.noValue;
  const getCountryFlag = (countryName: string | undefined | null) => {
    const normalized = (countryName ?? '').trim().toLowerCase();

    switch (normalized) {
      case 'spain':
      case 'espana':
      case 'españa':
        return 'ðŸ‡ªðŸ‡¸';
      case 'portugal':
        return 'ðŸ‡µðŸ‡¹';
      case 'argentina':
        return 'ðŸ‡¦ðŸ‡·';
      case 'united states':
      case 'usa':
      case 'us':
        return 'ðŸ‡ºðŸ‡¸';
      default:
        return null;
    }
  };
  const getSafeCountryFlag = (countryName: string | undefined | null) => {
    const normalized = (countryName ?? '').trim().toLowerCase();

    switch (normalized) {
      case 'spain':
      case 'espana':
      case 'españa':
        return '\u{1F1EA}\u{1F1F8}';
      case 'portugal':
        return '\u{1F1F5}\u{1F1F9}';
      case 'argentina':
        return '\u{1F1E6}\u{1F1F7}';
      case 'united states':
      case 'usa':
      case 'us':
        return '\u{1F1FA}\u{1F1F8}';
      default:
        return getCountryFlag(countryName);
    }
  };
  const propertyCountryFlag = getSafeCountryFlag(localizedCountry || property.country);
  const taxResidencyFlag = getSafeCountryFlag(taxResidencyCountry);
  const filingModeLabel = taxRuntime.spain?.ownerType || (isSpanish ? 'Individual' : 'Individual');
  const taxProfileEditSection = 'tax-assumptions';
  const taxProfileItems = [
    {
      key: 'country',
      label: taxSummaryLabels.country,
      value: localizedCountry || property.country || taxSummaryLabels.noValue,
      icon: Home,
      flag: propertyCountryFlag,
    },
    {
      key: 'tax-year',
      label: taxSummaryLabels.taxYear,
      value: String(taxRuntime.generic.taxYear),
      icon: CalendarDays,
    },
    {
      key: 'ownership',
      label: taxSummaryLabels.ownershipPercentage,
      value: formatPercentage(taxRuntime.generic.ownershipPercentage, 0),
      icon: Wallet2,
    },
    {
      key: 'tax-residency',
      label: taxSummaryLabels.taxResidency,
      value: taxResidencyCountry,
      icon: Shield,
      flag: taxResidencyFlag,
    },
    {
      key: 'filing-mode',
      label: taxSummaryLabels.filingMode,
      value: filingModeLabel,
      icon: Receipt,
    },
  ];

  const translatedTaxStatus = (label: string) => {
    if (!isSpanish) return label;
    const translations: Record<string, string> = {
      'Mortgage interest imported': 'Interés hipotecario importado',
      'Estimated tax available': 'Impuesto estimado disponible',
      'Tax estimate needs review': 'Estimación de impuestos pendiente de revisión',
      'Country-specific rules applied': 'Reglas específicas del país aplicadas',
      'Generic tax mode': 'Modo fiscal general',
    };
    return translations[label] ?? label;
  };
  const mortgageInterestBadge =
    taxRuntime.generic.deductibleExpenseItems.find((item) => item.id === 'mortgage-interest')?.badges?.[0];
  const estimateStatus = taxRuntime.generic.statusIndicators.find((status) => status.id === 'estimate-status');
  const estimateStatusBadge = estimateStatus ? { ...estimateStatus, label: translatedTaxStatus(estimateStatus.label) } : undefined;
  const countryStatus = taxRuntime.generic.statusIndicators.find((status) => status.id === 'country-status');
  const countryStatusBadge = countryStatus ? { ...countryStatus, label: translatedTaxStatus(countryStatus.label) } : undefined;
  const taxStatusBadges: Array<{
    id: string;
    label: string;
    tone: keyof typeof taxBadgeToneClasses;
    flag?: string | null;
  }> = [
    {
      id: 'module-badge',
      label: taxModuleDisplayLabel,
      tone: taxRuntime.profile.country.toLowerCase() === 'spain' ? 'info' : 'neutral',
      flag: getSafeCountryFlag(taxRuntime.profile.country),
    },
    ...(mortgageInterestBadge
      ? [
          {
            id: mortgageInterestBadge.id,
            label: translatedTaxStatus(mortgageInterestBadge.label),
            tone: mortgageInterestBadge.tone,
          },
        ]
      : []),
    ...(estimateStatusBadge ? [estimateStatusBadge] : []),
    ...(countryStatusBadge ? [countryStatusBadge] : []),
  ];
  const taxBaseCards = [
    {
      key: 'gross-rental-income',
      label: taxSummaryLabels.grossRentalIncome,
      value: formatOperatingAmount(taxRuntime.generic.grossRentalIncome),
      icon: CircleDollarSign,
      panelClass: 'border-sky-100 bg-sky-50/90',
      labelToneClass: 'text-sky-700',
      valueToneClass: appTextStrongClass,
      subtext: undefined,
    },
    {
      key: 'deductible-expenses',
      label: taxSummaryLabels.deductibleExpenses,
      value: formatOperatingAmount(taxRuntime.generic.deductibleExpenses),
      icon: Receipt,
      panelClass: 'border-amber-100 bg-amber-50/90',
      labelToneClass: 'text-amber-700',
      valueToneClass: appTextStrongClass,
      subtext: undefined,
    },
    {
      key: 'net-income-before-tax',
      label: taxSummaryLabels.netIncomeBeforeTax,
      value: formatOperatingAmount(taxRuntime.generic.netIncomeBeforeTax),
      icon: ArrowDownUp,
      panelClass: 'border-violet-100 bg-violet-50/90',
      labelToneClass: 'text-violet-700',
      valueToneClass: appTextStrongClass,
      subtext: undefined,
    },
    {
      key: 'estimated-tax',
      label: taxSummaryLabels.estimatedTax,
      value: formatOperatingAmount(taxRuntime.generic.estimatedTax),
      icon: Percent,
      panelClass: 'border-emerald-100 bg-emerald-50/90',
      labelToneClass: 'text-emerald-700',
      valueToneClass: 'text-emerald-700 dark:text-emerald-300',
      subtext: taxRuntime.spain
        ? formatPercentage(taxRuntime.spain.estimatedPersonalMarginalIrpfRate * 100, 1)
        : undefined,
    },
  ];
  const cashflowBridgeCards = [
    {
      key: 'cashflow-before-tax',
      label: taxSummaryLabels.cashflowBeforeTax,
      value: formatPreciseAmount(afterTaxCashflowBridge.annualCashflowBeforeTax, operatingCurrency, 'operating'),
      panelClass: 'border-sky-100 bg-sky-50/90',
      valueToneClass: appTextStrongClass,
    },
    {
      key: 'estimated-cashflow-tax',
      label: taxSummaryLabels.estimatedTax,
      value: formatPreciseAmount(afterTaxCashflowBridge.estimatedTax, operatingCurrency, 'operating'),
      panelClass: 'border-amber-100 bg-amber-50/90',
      valueToneClass: warningValueClass,
    },
    {
      key: 'cashflow-after-tax',
      label: taxSummaryLabels.annualAfterTaxCashflow,
      value: formatPreciseAmount(afterTaxCashflowBridge.annualAfterTaxCashflow, operatingCurrency, 'operating'),
      subtext: `${formatPreciseAmount(afterTaxCashflowBridge.monthlyAfterTaxCashflow, operatingCurrency, 'operating')} ${isSpanish ? '/ mes' : '/ month'}`,
      panelClass: 'border-[rgba(31,79,136,0.18)] bg-[linear-gradient(135deg,rgba(31,79,136,0.96),rgba(38,94,165,0.9))]',
      valueToneClass: 'text-white',
    },
  ];

  const taxSummaryFacts = [
    {
      key: 'tax-module',
      label: taxSummaryLabels.taxModule,
      value: taxModuleDisplayLabel,
    },
    {
      key: 'non-deductible-expenses',
      label: taxSummaryLabels.nonDeductibleExpenses,
      value: formatOperatingAmount(taxRuntime.generic.nonDeductibleExpenses),
    },
    taxRuntime.spain
      ? {
          key: 'reduction-rate',
          label: taxSummaryLabels.reductionRate,
          value: formatPercentage(taxRuntime.spain.reductionRate * 100, 0),
        }
      : {
          key: 'monthly-after-tax-cashflow',
          label: taxSummaryLabels.monthlyAfterTaxCashflow,
          value: formatOperatingAmount(taxRuntime.generic.monthlyAfterTaxCashflow),
        },
    taxRuntime.spain
      ? {
          key: 'taxable-income-after-reduction',
          label: taxSummaryLabels.taxableIncomeAfterReduction,
          value: formatOperatingAmount(taxRuntime.spain.taxableIncomeAfterHousingReduction),
        }
      : {
          key: 'estimated-tax',
          label: taxSummaryLabels.estimatedTax,
          value: formatOperatingAmount(taxRuntime.generic.estimatedTax),
        },
  ];

  const taxAssumptionItems = [
    {
      key: 'module',
      title: taxModuleDisplayLabel,
      body: isSpanish
        ? 'Reglas especificas del pais activas.'
        : 'Country-specific tax rules applied.',
      icon: Landmark,
    },
    {
      key: 'mortgage-interest',
      title: isSpanish ? 'Intereses hipotecarios deducibles' : 'Mortgage interest deductible',
      body: isSpanish
        ? 'Solo se deduce el interes; nunca el principal.'
        : 'Interest only. Principal is never deductible.',
      icon: Receipt,
    },
    {
      key: 'estimates-only',
      title: isSpanish ? 'Solo estimaciones' : 'Estimates only',
      body: isSpanish ? 'Resumen orientativo para planificacion.' : 'Planning estimate, not a filing output.',
      icon: Banknote,
    },
    {
      key: 'professional-review',
      title: isSpanish ? 'Confirmar con un profesional' : 'Confirm with a Professional',
      body: isSpanish
        ? 'Validar con asesor fiscal local.'
        : 'Validate with a local tax professional.',
      icon: Shield,
    },
  ];

  const taxPracticalNotes = [
    taxRuntime.spain
      ? {
          key: 'reduction-rate',
          label: taxSummaryLabels.reductionRate,
          value: formatPercentage(taxRuntime.spain.reductionRate * 100, 0),
        }
      : null,
    taxRuntime.spain
      ? {
          key: 'estimated-rate',
          label: taxSummaryLabels.estimatedMarginalRate,
          value: formatPercentage(taxRuntime.spain.estimatedPersonalMarginalIrpfRate * 100, 1),
        }
      : null,
    taxRuntime.spain
      ? {
          key: 'rental-type',
          label: taxSummaryLabels.rentalType,
          value: taxRuntime.spain.rentalType,
        }
      : null,
    taxRuntime.spain
      ? {
          key: 'autonomous-community',
          label: taxSummaryLabels.autonomousCommunity,
          value: taxRuntime.spain.autonomousCommunity,
        }
      : null,
  ].filter((item): item is { key: string; label: string; value: string } => Boolean(item));

  const purchasePricePerSqm =
    property.builtAreaSqm && property.builtAreaSqm > 0
      ? property.purchasePrice / property.builtAreaSqm
      : null;
  const currentEstimatedPricePerSqm =
    property.builtAreaSqm && property.builtAreaSqm > 0
      ? property.currentEstimatedValue / property.builtAreaSqm
      : null;

  const propertyMetadataItems: PropertyMetadataItem[] = [
    property.bedrooms
      ? {
          key: 'bedrooms',
          icon: BedDouble,
          value: `${property.bedrooms} ${t('properties.labels.bedroomsShort')}`,
        }
      : null,
    property.bathrooms
      ? {
          key: 'bathrooms',
          icon: Bath,
          value: `${property.bathrooms} ${t('properties.labels.bathroomsShort')}`,
        }
      : null,
    property.builtAreaSqm
      ? {
          key: 'builtAreaSqm',
          icon: Ruler,
          value: `${property.builtAreaSqm} m2`,
        }
      : null,
    property.parkingSpaces
      ? {
          key: 'parkingSpaces',
          icon: Home,
          value: isSpanish
            ? `${property.parkingSpaces} ${property.parkingSpaces === 1 ? 'plaza' : 'plazas'}`
            : `${property.parkingSpaces} ${property.parkingSpaces === 1 ? 'space' : 'spaces'}`,
        }
      : null,
    property.yearBuilt
      ? {
          key: 'yearBuilt',
          icon: CalendarDays,
          value: String(property.yearBuilt),
        }
      : null,
  ].filter(Boolean) as PropertyMetadataItem[];

  const propertyOverviewFacts = [
    localizedPropertyType
      ? { label: t('properties.labels.propertyType'), value: localizedPropertyType }
      : null,
    property.parkingCoverage
      ? {
          label: t('properties.form.parkingCoverage'),
          value:
            property.parkingCoverage === 'covered'
              ? t('properties.form.parkingCoverageOptions.covered')
              : t('properties.form.parkingCoverageOptions.uncovered'),
        }
      : null,
    property.hasStorageRoom
      ? { label: t('properties.form.storageIncluded'), value: t('common.yes') }
      : null,
    property.leaseType
      ? { label: t('properties.labels.leaseType'), value: property.leaseType }
      : null,
    rentRuleSummary
      ? { label: isSpanish ? 'Regla de actualización de renta' : 'Rent update rule', value: rentRuleSummary }
      : null,
    nextLeaseUpdateDate
      ? { label: isSpanish ? 'Próxima actualización de renta' : 'Next rent update', value: formatLanguageDate(nextLeaseUpdateDate) }
      : null,
    property.leaseEndDate
      ? { label: t('properties.labels.leaseEndDate'), value: formatLanguageDate(property.leaseEndDate) }
      : null,
    property.yearBuilt
      ? { label: t('properties.labels.yearBuilt'), value: String(property.yearBuilt) }
      : null,
    property.renovatedYear
      ? { label: t('properties.labels.renovatedYear'), value: String(property.renovatedYear) }
      : null,
    property.furnishedStatus
      ? { label: t('properties.labels.furnishedStatus'), value: property.furnishedStatus }
      : null,
    purchasePricePerSqm
      ? {
          label: t('properties.labels.purchasePerSqm'),
          value: `${formatPerSquareMeterAmount(purchasePricePerSqm, purchasePriceCurrency)}/m2`,
        }
      : null,
    currentEstimatedPricePerSqm
      ? {
          label: t('properties.labels.estimatedPerSqm'),
          value: `${formatPerSquareMeterAmount(
            currentEstimatedPricePerSqm,
            currentEstimatedValueCurrency
          )}/m2`,
        }
      : null,
  ].filter(
    (item): item is { label: string; value: string } => Boolean(item && item.value)
  );

  const leaseSummaryItems = [
    { label: t('properties.form.occupancyStatus'), value: occupancyLabel },
    activeLease?.endDate || property.leaseEndDate
      ? { label: isSpanish ? 'Fin del contrato' : 'Lease end', value: formatLanguageDate(activeLease?.endDate ?? property.leaseEndDate ?? '') }
      : null,
    property.leaseType ? { label: t('properties.form.leaseType'), value: localizePropertyValue(property.leaseType)! } : null,
    rentRuleSummary ? { label: isSpanish ? 'Regla de actualización de renta' : 'Rent update rule', value: rentRuleSummary } : null,
    nextLeaseUpdateDate ? { label: isSpanish ? 'Próxima actualización' : 'Next update', value: formatLanguageDate(nextLeaseUpdateDate) } : null,
    activeLease?.securityDeposit != null
      ? { label: 'Deposit', value: formatOperatingAmount(activeLease.securityDeposit ?? 0, depositCurrency) }
      : null,
  ].filter((item): item is { label: string; value: string } => Boolean(item && item.value));

  const propertyDetailItems = [
    localizedPropertyType ? { label: t('properties.form.propertyType'), value: localizedPropertyType } : null,
    property.bedrooms || property.bathrooms
      ? {
          label: `${t('properties.labels.bedroomsShort')} / ${t('properties.labels.bathroomsShort')}`,
          value: `${property.bedrooms ?? 0} / ${property.bathrooms ?? 0}`,
        }
      : null,
    property.builtAreaSqm ? { label: t('properties.form.builtAreaSqm'), value: `${property.builtAreaSqm} m2` } : null,
    property.floor != null ? { label: t('properties.form.floor'), value: String(property.floor) } : null,
    property.yearBuilt ? { label: t('properties.form.yearBuilt'), value: String(property.yearBuilt) } : null,
    property.renovatedYear ? { label: t('properties.form.renovatedYear'), value: String(property.renovatedYear) } : null,
    property.furnishedStatus ? { label: t('properties.form.furnishedStatus'), value: localizePropertyValue(property.furnishedStatus)! } : null,
    property.condition ? { label: t('properties.form.condition'), value: localizePropertyValue(property.condition)! } : null,
  ].filter((item): item is { label: string; value: string } => Boolean(item && item.value));

  const purchasePerSqm =
    property.builtAreaSqm && property.builtAreaSqm > 0 ? property.purchasePrice / property.builtAreaSqm : null;
  const estPerSqm =
    property.builtAreaSqm && property.builtAreaSqm > 0 ? property.currentEstimatedValue / property.builtAreaSqm : null;

  const purchaseDetailItems = [
    purchasePerSqm ? { label: t('properties.labels.purchasePerSqm'), value: `${formatValuationAmount(purchasePerSqm)}/m2` } : null,
    estPerSqm ? { label: t('properties.labels.estimatedPerSqm'), value: `${formatValuationAmount(estPerSqm)}/m2` } : null,
    totalCost > 0 ? { label: t('properties.form.totalInitialInvestment'), value: formatOperatingAmount(totalCost) } : null,
  ].filter((item): item is { label: string; value: string } => Boolean(item && item.value));

  const valuationIncrease =
    Number.isFinite(property.purchasePrice) &&
    property.purchasePrice > 0 &&
    Number.isFinite(property.currentEstimatedValue) &&
    property.currentEstimatedValue > 0
      ? property.currentEstimatedValue - property.purchasePrice
      : null;
  const valuationIncreasePercent =
    valuationIncrease !== null && property.purchasePrice > 0
      ? (valuationIncrease / property.purchasePrice) * 100
      : null;
  const mortgageLtv =
    details.currentMortgageBalance > 0 && property.currentEstimatedValue > 0
      ? (details.currentMortgageBalance / property.currentEstimatedValue) * 100
      : null;

  const tabItems: Array<{ key: PropertyTab; label: string }> = [
    { key: 'overview', label: t('properties.tabs.summary') },
    { key: 'finances', label: t('properties.tabs.finances') },
    { key: 'mortgage', label: t('properties.tabs.mortgage') },
    { key: 'documents', label: t('nav.documents') },
    { key: 'taxes', label: t('properties.tabs.tax') },
    { key: 'notes', label: t('common.notes') },
    { key: 'gallery', label: t('properties.tabs.gallery') },
  ];

  const currentGalleryImage = galleryImages[selectedImageIndex] ?? '';
  const safeCurrentGalleryImage = currentGalleryImage && typeof currentGalleryImage === 'string' ? currentGalleryImage : '';
  const hasMultipleImages = galleryImages.length > 1;

  const goToPreviousImage = () => {
    if (galleryImages.length === 0) {
      return;
    }

    setSelectedImageIndex((currentIndex) =>
      currentIndex === 0 ? galleryImages.length - 1 : currentIndex - 1
    );
  };

  const goToNextImage = () => {
    if (galleryImages.length === 0) {
      return;
    }

    setSelectedImageIndex((currentIndex) =>
      currentIndex === galleryImages.length - 1 ? 0 : currentIndex + 1
    );
  };

  const handleGalleryTouchStart = (event: React.TouchEvent<HTMLElement>) => {
    setTouchStartX(event.changedTouches[0]?.clientX ?? null);
  };

  const handleGalleryTouchEnd = (event: React.TouchEvent<HTMLElement>) => {
    if (!hasMultipleImages || touchStartX === null) {
      setTouchStartX(null);
      return;
    }

    const touchEndX = event.changedTouches[0]?.clientX ?? touchStartX;
    const delta = touchEndX - touchStartX;

    if (Math.abs(delta) < 40) {
      setTouchStartX(null);
      return;
    }

    if (delta < 0) {
      goToNextImage();
    } else {
      goToPreviousImage();
    }

    setTouchStartX(null);
  };

  const CustomTooltip = ({ active, payload }: any) => {
    if (!active || !payload?.length) {
      return null;
    }

    const item = payload[0]?.payload;

    return (
      <div className={`${chartTooltipSurfaceClass} min-w-[168px] rounded-2xl px-4 py-3`}>
        <p className={`text-sm font-semibold ${appTextStrongClass}`}>{item.name}</p>
        <p className={`mt-1 text-sm ${appTextMutedClass}`}>{formatOperatingAmount(item.value)}</p>
      </div>
    );
  };

  const renderHeroGallery = (showHeader = true, compact = false) => {
    if (!ENABLE_REAL_PROPERTY_GALLERY) {
      const safeLabels = galleryImages.slice(0, 6).map((_, index) => `Image ${index + 1}`);

      return (
        <div className={showHeader ? `border-b px-5 py-4 ${appBorderClass}` : ''}>
          <div className={`${insetPanelClass} rounded-[18px] p-4`}>
            {showHeader ? (
              <div className="mb-2.5 flex items-center justify-between gap-3">
                <div>
                  <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${appTextSoftClass}`}>
                    {t('properties.tabs.gallery')}
                  </p>
                  <p className={`mt-1 text-[13px] ${appTextMutedClass}`}>
                    {galleryImages.length} {galleryImages.length === 1 ? 'image' : 'images'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onEdit(property, 'gallery')}
                  className={sectionEditButtonClass}
                  title={t('common.edit')}
                >
                  <Edit className="h-3.5 w-3.5" />
                  <span className="sr-only">{t('common.edit')}</span>
                </button>
              </div>
            ) : null}
            <div className="rounded-[16px] border border-dashed border-[var(--app-border)] bg-[var(--app-panel-soft)] p-4">
              <p className={`text-sm font-medium ${appTextStrongClass}`}>Gallery temporarily simplified for stability</p>
              <ul className={`mt-3 space-y-1 text-sm ${appTextMutedClass}`}>
                {safeLabels.map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      );
    }

    const wrapperPaddingClass = compact ? 'p-1.5' : 'p-2';
    const galleryGridClass = compact ? 'grid grid-cols-1 gap-1.5' : 'grid grid-cols-1 gap-2';
    const frameMinHeightClass = compact
      ? 'min-h-[160px] sm:min-h-[196px]'
      : 'min-h-[220px] sm:min-h-[316px]';
    const imageMaxHeightClass = compact ? 'max-h-[250px]' : 'max-h-[470px]';
    const outerButtonPaddingClass = compact ? 'px-1.5 py-1.5 sm:px-2.5 sm:py-2.5' : 'px-2.5 py-2.5 sm:px-4 sm:py-4';
    const overlayPaddingClass = compact ? 'px-2.5 py-2.5 sm:px-3.5 sm:py-3.5' : 'px-4 py-4 sm:px-6 sm:py-6';
    const bottomThumbClass = compact ? 'h-12 w-18 rounded-[9px]' : 'h-14 w-20 rounded-[10px]';

    if (galleryImages.length === 0) {
      return (
        <div className={showHeader ? `border-b px-5 py-4 ${appBorderClass}` : ''}>
          <div className={`${nestedPanelClass} flex min-h-[160px] flex-col items-center justify-center border border-dashed ${appBorderClass} p-4 text-center`}>
            <p className={`text-base font-semibold tracking-[-0.02em] ${appTextStrongClass}`}>{galleryEmptyTitle}</p>
            <p className={`mt-2 max-w-sm text-sm leading-6 ${appTextMutedClass}`}>{galleryEmptyBody}</p>
            <button
              type="button"
              onClick={() => onEdit(property, 'gallery')}
              className={`mt-5 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium ${appButtonMutedClass} ${appTextMutedClass}`}
            >
              <Edit className="h-4 w-4" />
              <span>{t('common.edit')}</span>
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className={showHeader ? `border-b px-5 py-4 ${appBorderClass}` : ''}>
        <div className={`${insetPanelClass} overflow-hidden rounded-[18px] ${wrapperPaddingClass}`}>
          {showHeader ? (
            <div className="mb-2.5 flex items-center justify-between gap-3 px-1">
              <div>
                <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${appTextSoftClass}`}>
                  {t('properties.tabs.gallery')}
                </p>
                <p className={`mt-1 text-[13px] ${appTextMutedClass}`}>
                  {t(
                    galleryImages.length === 1
                      ? 'propertiesUi.galleryCount_one'
                      : 'propertiesUi.galleryCount_other',
                    { count: galleryImages.length }
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onEdit(property, 'gallery')}
                className={sectionEditButtonClass}
                title={t('common.edit')}
              >
                <Edit className="h-3.5 w-3.5" />
                <span className="sr-only">{t('common.edit')}</span>
              </button>
            </div>
          ) : null}
          <div className={galleryGridClass}>
            <div className="relative overflow-hidden rounded-[20px] border border-slate-200/40 bg-[linear-gradient(180deg,rgba(244,246,248,0.72)_0%,rgba(234,238,242,0.48)_100%)] shadow-[0_20px_48px_-42px_rgba(15,23,42,0.16)] dark:border-white/7 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.88)_0%,rgba(5,10,18,0.92)_100%)] dark:shadow-[0_30px_72px_-42px_rgba(2,6,23,0.52)]">
              <div className="absolute inset-0 scale-110 bg-cover bg-center opacity-25 blur-3xl saturate-[1.05] dark:opacity-36 dark:saturate-[1.12]" style={{ backgroundImage: safeCurrentGalleryImage ? `url(${safeCurrentGalleryImage})` : 'none' }} />
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(255,255,255,0.3),transparent_34%),linear-gradient(180deg,rgba(255,255,255,0.16)_0%,rgba(255,255,255,0.03)_42%,rgba(15,23,42,0.16)_100%)] dark:bg-[radial-gradient(circle_at_top_left,rgba(255,255,255,0.08),transparent_32%),radial-gradient(circle_at_bottom_right,rgba(56,189,248,0.08),transparent_26%),linear-gradient(180deg,rgba(8,15,28,0.12)_0%,rgba(8,15,28,0.34)_54%,rgba(8,15,28,0.62)_100%)]" />
              <div className="absolute inset-[1px] rounded-[23px] border border-white/14 dark:border-white/6" />
              <button type="button" onClick={() => setIsLightboxOpen(true)} onTouchStart={handleGalleryTouchStart} onTouchEnd={handleGalleryTouchEnd} className={`group relative block w-full ${outerButtonPaddingClass}`}>
                <div className={`relative flex items-center justify-center overflow-hidden rounded-[18px] border border-white/14 bg-[linear-gradient(180deg,rgba(255,255,255,0.38)_0%,rgba(255,255,255,0.14)_100%)] px-1 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_18px_40px_-36px_rgba(15,23,42,0.18)] dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(255,255,255,0.05)_0%,rgba(255,255,255,0.015)_100%)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_24px_48px_-32px_rgba(2,6,23,0.68)] ${frameMinHeightClass}`}>
                  <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(255,255,255,0.22),transparent_60%)] dark:bg-[radial-gradient(circle_at_center,rgba(255,255,255,0.05),transparent_58%)]" />
                  {safeCurrentGalleryImage ? (
                    <img src={safeCurrentGalleryImage} alt={`${property.name} ${t('propertiesUi.galleryCount_one', { count: selectedImageIndex + 1 })}`} className={`relative z-[1] w-full rounded-[16px] object-contain object-center drop-shadow-[0_24px_40px_rgba(15,23,42,0.2)] transition duration-300 group-hover:scale-[1.01] dark:drop-shadow-[0_28px_46px_rgba(2,6,23,0.42)] ${imageMaxHeightClass}`} />
                  ) : (
                    <div className={`relative z-[1] flex w-full items-center justify-center rounded-[16px] bg-[var(--app-panel-inset)] ${imageMaxHeightClass}`}>
                      <p className={appTextMutedClass}>No image available</p>
                    </div>
                  )}
                </div>
                <div className={`pointer-events-none absolute inset-x-0 top-0 z-[2] flex items-start justify-between gap-3 ${overlayPaddingClass}`}>
                  <span className={`inline-flex items-center gap-2 rounded-full border border-slate-200/45 bg-[linear-gradient(180deg,rgba(255,251,246,0.74)_0%,rgba(245,239,231,0.72)_100%)] px-3 py-1.5 text-xs font-medium text-slate-700 shadow-[0_12px_24px_-22px_rgba(15,23,42,0.12)] backdrop-blur-md dark:border-white/10 dark:bg-slate-950/42 dark:text-white dark:shadow-[0_18px_30px_-24px_rgba(2,6,23,0.55)] ${compact ? 'px-2.5 py-1 sm:sm:px-2.5 sm:py-1' : ''}`}>
                    <Expand className="h-3.5 w-3.5" />
                    <span className={`${compact ? 'hidden md:inline' : 'hidden sm:inline'}`}>{t('properties.labels.viewAllPhotos')}</span>
                  </span>
                  <span className="inline-flex items-center gap-2 rounded-full border border-slate-200/45 bg-[linear-gradient(180deg,rgba(255,251,246,0.74)_0%,rgba(245,239,231,0.72)_100%)] px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-[0_12px_24px_-22px_rgba(15,23,42,0.12)] backdrop-blur-md dark:border-white/10 dark:bg-slate-950/42 dark:text-white dark:shadow-[0_18px_30px_-24px_rgba(2,6,23,0.55)]">
                    {selectedImageIndex + 1} / {galleryImages.length}
                  </span>
                </div>
              </button>

              {hasMultipleImages ? (
                <>
                  <button type="button" onClick={goToPreviousImage} className="absolute left-3 top-1/2 z-[3] hidden -translate-y-1/2 rounded-full border border-slate-200/52 bg-[linear-gradient(180deg,rgba(255,251,246,0.78)_0%,rgba(245,239,231,0.76)_100%)] p-2.5 text-slate-700 shadow-[0_12px_24px_-24px_rgba(15,23,42,0.12)] backdrop-blur-md transition hover:border-slate-300/70 hover:text-slate-800 dark:border-white/10 dark:bg-slate-950/48 dark:text-white dark:shadow-[0_18px_40px_-28px_rgba(2,6,23,0.58)] dark:hover:text-cyan-300 sm:left-5 sm:block" aria-label={t('common.previousImage')}>
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button type="button" onClick={goToNextImage} className="absolute right-3 top-1/2 z-[3] hidden -translate-y-1/2 rounded-full border border-slate-200/52 bg-[linear-gradient(180deg,rgba(255,251,246,0.78)_0%,rgba(245,239,231,0.76)_100%)] p-2.5 text-slate-700 shadow-[0_12px_24px_-24px_rgba(15,23,42,0.12)] backdrop-blur-md transition hover:border-slate-300/70 hover:text-slate-800 dark:border-white/10 dark:bg-slate-950/48 dark:text-white dark:shadow-[0_18px_40px_-28px_rgba(2,6,23,0.58)] dark:hover:text-cyan-300 sm:right-5 sm:block" aria-label={t('common.nextImage')}>
                    <ChevronRight className="h-5 w-5" />
                  </button>
                </>
              ) : null}
            </div>

          </div>

          {galleryImages.length > 1 ? (
            <div className={`overflow-x-auto pb-1 ${compact ? 'mt-1 flex gap-1.5' : 'mt-2 flex gap-1.5'}`}>
              {galleryImages.map((imageUrl, index) => {
                const isActive = index === selectedImageIndex;
                return (
                  <button key={`${imageUrl}-${index}`} type="button" onClick={() => setSelectedImageIndex(index)} className={`group relative shrink-0 overflow-hidden rounded-[16px] border p-1 transition ${isActive ? 'border-cyan-400/24 bg-cyan-500/6 shadow-[0_12px_24px_-24px_rgba(6,182,212,0.24)]' : `${appBorderClass} bg-[var(--app-panel-soft)] hover:border-slate-300/55 hover:bg-[var(--app-panel-elevated)] dark:hover:border-white/14`}`}>
                    <img src={galleryThumbnailImages[index] ?? imageUrl} alt={`${property.name} thumbnail ${index + 1}`} className={`object-cover object-center transition duration-300 ${isActive ? 'scale-[1.01] brightness-100' : 'brightness-[0.94] group-hover:brightness-100'} ${bottomThumbClass}`} />
                    <span className={`pointer-events-none absolute right-3 top-3 h-2 w-2 rounded-full transition ${isActive ? 'bg-cyan-400 shadow-[0_0_0_4px_rgba(34,211,238,0.14)]' : 'bg-slate-400/40 group-hover:bg-slate-500/60 dark:bg-white/24 dark:group-hover:bg-[linear-gradient(180deg,rgba(255,251,246,0.64)_0%,rgba(245,239,231,0.62)_100%)]'}`} />
                    <span className={`pointer-events-none absolute inset-x-1.5 bottom-1.5 h-0.5 rounded-full transition ${isActive ? 'bg-gradient-to-r from-cyan-400 via-sky-500 to-cyan-400 opacity-100' : 'bg-slate-400 opacity-0 group-hover:opacity-35'}`} />
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  const renderSummaryPreview = () => {
    if (!currentGalleryImage) {
      return (
        <div className="flex min-h-[210px] flex-col items-center justify-center rounded-[18px] border border-dashed border-[var(--app-border)] bg-[var(--app-panel-inset)] px-5 py-7 text-center">
          <p className={`text-sm font-semibold ${appTextStrongClass}`}>{galleryEmptyTitle}</p>
          <p className={`mt-1.5 max-w-xs text-[13px] leading-5 ${appTextMutedClass}`}>{galleryEmptyBody}</p>
          <button type="button" onClick={() => onEdit(property, 'gallery')} className={`mt-4 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium ${appButtonMutedClass} ${appTextMutedClass}`}>
            <Plus className="h-3.5 w-3.5" />
            {t('properties.form.clickToUpload')}
          </button>
        </div>
      );
    }

    return (
      <div className="property-summary-gallery-frame">
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-[18px] bg-[var(--app-panel-inset)]">
          <button type="button" onClick={() => setIsLightboxOpen(true)} onTouchStart={handleGalleryTouchStart} onTouchEnd={handleGalleryTouchEnd} className="group block h-full w-full" aria-label={t('properties.labels.viewAllPhotos')}>
            <img src={currentGalleryImage} alt={`${property.name} ${selectedImageIndex + 1}`} className="h-full w-full object-contain object-center transition duration-300 group-hover:scale-[1.01]" />
          </button>
          <span className="absolute bottom-3 left-3 rounded-full bg-slate-950/72 px-2.5 py-1 text-[11px] font-semibold text-white">{selectedImageIndex + 1} / {galleryImages.length}</span>
          {hasMultipleImages ? <>
            <button type="button" onClick={goToPreviousImage} className="absolute bottom-3 right-12 inline-flex h-8 w-8 items-center justify-center rounded-full bg-slate-950/70 text-white transition hover:bg-slate-950" aria-label={t('properties.labels.viewAllPhotos')}><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" onClick={goToNextImage} className="absolute bottom-3 right-3 inline-flex h-8 w-8 items-center justify-center rounded-full bg-slate-950/70 text-white transition hover:bg-slate-950" aria-label={t('properties.labels.viewAllPhotos')}><ChevronRight className="h-4 w-4" /></button>
          </> : null}
        </div>
        {galleryImages.length > 1 ? <div className="flex h-[60px] shrink-0 gap-1.5 overflow-hidden sm:gap-2">
          {galleryImages.slice(0, 5).map((imageUrl, index) => <button key={`${imageUrl}-${index}`} type="button" onClick={() => setSelectedImageIndex(index)} className={`h-[56px] min-w-0 flex-1 basis-0 overflow-hidden rounded-[10px] border p-0.5 transition sm:h-[62px] ${index === selectedImageIndex ? 'border-blue-600 ring-1 ring-blue-600' : `${appBorderClass} opacity-75 hover:opacity-100`}`}><img src={galleryThumbnailImages[index] ?? imageUrl} alt={`${property.name} thumbnail ${index + 1}`} className="h-full w-full rounded-[7px] object-cover" /></button>)}
          {galleryImages.length > 5 ? <button type="button" onClick={() => setActiveTab('gallery')} className={`flex h-[56px] w-10 shrink-0 items-center justify-center rounded-[10px] border border-dashed text-[10px] font-semibold sm:h-[62px] ${appBorderClass} ${appTextMutedClass}`}>+{galleryImages.length - 5}</button> : null}
        </div> : null}
      </div>
    );
  };

  const renderCompactStatCard = (label: string, value: string, subtext?: string, toneClass = appTextStrongClass) => (
    <div className="rounded-[16px] border border-slate-200/70 bg-white px-3.5 py-3.5 shadow-[0_8px_18px_-18px_rgba(15,23,42,0.16)]">
      <p className={`text-[12px] font-medium ${appTextMutedClass}`}>{label}</p>
      <p className={`mt-1.5 text-[1rem] font-semibold tracking-[-0.03em] ${toneClass}`}>{value}</p>
      {subtext ? <p className={`mt-1 text-[12px] leading-5 ${appTextMutedClass}`}>{subtext}</p> : null}
    </div>
  );

  const getDocumentCategoryLabel = (categoryKey: PropertyDocumentCategoryKey) =>
    documentCategoryMeta.find((item) => item.key === categoryKey)?.label ?? categoryKey;

  const getDocumentStatusMeta = (status: PropertyDocumentStatus) => {
    if (status === 'uploaded') {
      return {
        label: isSpanish ? 'Cargado' : 'Uploaded',
        className: 'border border-emerald-200 bg-emerald-50 text-emerald-700',
      };
    }

    if (status === 'missing') {
      return {
        label: isSpanish ? 'Falta' : 'Missing',
        className: 'border border-rose-200 bg-rose-50 text-rose-700',
      };
    }

    if (status === 'upload-needed') {
      return {
        label: isSpanish ? 'Carga necesaria' : 'Upload needed',
        className: 'border border-amber-200 bg-amber-50 text-amber-700',
      };
    }

    return {
      label: isSpanish ? 'Sugerido' : 'Suggested',
      className: 'border border-slate-200 bg-slate-50 text-slate-700',
    };
  };

  const renderDocumentsEmptyState = () => (
    <div className={`${nestedPanelClass} overflow-hidden`}>
      <div className="border-b border-slate-200/70 px-6 py-5">
        <h3 className={`text-[1.1rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
          {isSpanish ? 'Documentos' : 'Documents'}
        </h3>
        <p className={`mt-1.5 max-w-2xl text-sm leading-6 ${appTextMutedClass}`}>
          {isSpanish
            ? 'Consulta los documentos vinculados y lleva un control claro de lo que todavía falta reunir.'
            : 'Review linked documents and keep track of the records you still need to collect.'}
        </p>
      </div>
      <div className="px-6 py-8">
        <div className="rounded-[26px] border border-slate-200/80 bg-[linear-gradient(180deg,rgba(255,255,255,0.96)_0%,rgba(248,250,252,0.94)_100%)] px-6 py-10 text-center shadow-[0_24px_48px_-40px_rgba(15,23,42,0.16)]">
          <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-[24px] border border-slate-200/70 bg-[linear-gradient(180deg,#ffffff_0%,#f8fafc_100%)] shadow-[0_18px_30px_-28px_rgba(15,23,42,0.18)]">
            <FileText className="h-9 w-9 text-slate-400" />
          </div>
          <h4 className={`mt-4 text-xl font-semibold tracking-[-0.04em] ${appTextStrongClass}`}>
            {isSpanish ? 'Todavía no hay documentos vinculados' : 'No documents linked yet'}
          </h4>
          <p className={`mx-auto mt-2 max-w-xl text-sm leading-6 ${appTextMutedClass}`}>
            {isSpanish
              ? 'Puedes añadir enlaces de referencia desde Editar. La aplicación todavía no almacena archivos adjuntos.'
              : 'You can add reference links from Edit. The app does not store file attachments yet.'}
          </p>
          <button type="button" onClick={() => onEdit(property, 'documents')} className={`mt-4 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold ${appButtonMutedClass} ${appTextStrongClass}`}>
            <Edit className="h-4 w-4" />
            {isSpanish ? 'Gestionar enlaces de referencia' : 'Manage reference links'}
          </button>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {documentCategoryMeta
              .filter((item) =>
                ['legal', 'rental', 'expenses-tax', 'insurance', 'renovations'].includes(item.key)
              )
              .map((item) => (
                <span
                  key={item.key}
                  className="rounded-full border border-slate-200/80 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-600"
                >
                  {item.label}
                </span>
              ))}
          </div>
        </div>

        {suggestedDocuments.length > 0 ? (
          <div className="mt-6 rounded-[22px] border border-slate-200/75 bg-white px-5 py-4 shadow-[0_20px_40px_-36px_rgba(15,23,42,0.14)]">
            <div className="flex items-center gap-2">
              <Landmark className="h-4 w-4 text-slate-400" />
              <p className={`text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                {isSpanish ? 'Documentos sugeridos' : 'Suggested documents'}
              </p>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              {suggestedDocuments.slice(0, 3).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 rounded-[18px] border border-slate-200/75 bg-[var(--app-panel-inset)] px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className={`truncate text-sm font-medium ${appTextStrongClass}`}>{item.name}</p>
                    <p className={`mt-1 text-[12px] ${appTextMutedClass}`}>{item.sourceLabel}</p>
                  </div>
                  <span className="h-3 w-3 rounded-full border border-slate-200 bg-white" />
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );

  const renderInfoGrid = (items: Array<{ label: string; value: string }>) => (
    <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-2 sm:gap-x-4 sm:gap-y-1">
      {items.map((item) => (
        <div
          key={`${item.label}-${item.value}`}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 border-b border-[var(--app-border)] py-2 last:border-b-0 sm:py-2.5"
        >
          <p className={`min-w-0 text-[12px] leading-5 ${appTextMutedClass}`}>{item.label}</p>
          <p className={`text-right text-[13px] font-semibold leading-5 ${appTextStrongClass}`}>{item.value}</p>
        </div>
      ))}
    </div>
  );

  const renderPropertyHeaderDetails = () => (
    <div className="flex flex-wrap items-start gap-3.5">
      <div className="flex h-10 w-10 items-center justify-center rounded-[16px] border border-[var(--app-border)] bg-[var(--app-panel-inset)] text-[var(--app-nav-active-fg)]">
        <Home className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <h3 className={`text-[1.45rem] font-semibold leading-tight tracking-[-0.04em] ${appTextStrongClass} sm:text-[1.85rem]`}>{property.name}</h3>
          <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium ${getOccupancyBadgeClasses(property.occupancyStatus)}`}>{occupancyLabel}</span>
        </div>
        <p className={`mt-1 text-[12px] ${appTextMutedClass}`}>{property.city}, {localizedCountry}</p>
        <p className={`mt-0.5 text-[12px] ${appTextMutedClass}`}>{property.address}</p>
        <p className={`mt-1.5 inline-flex rounded-full border border-[var(--app-border)] bg-[var(--app-panel-inset)] px-2.5 py-0.5 text-[10px] font-medium ${appTextMutedClass}`}>
          {currencyContextLabel}
        </p>
        <div className="mt-3.5 grid grid-cols-2 gap-2 xl:grid-cols-5">
          {heroMetrics.map((metric) => (
            <div key={metric.label} className="rounded-[18px] border border-slate-200/75 bg-white px-4 py-3 shadow-[0_10px_22px_-26px_rgba(15,23,42,0.18)]">
              <p className={labelClass}>{metric.label}</p>
              <p className={`mt-1.5 text-[1rem] font-semibold tracking-[-0.04em] sm:text-[1.15rem] ${metric.tone}`}>{metric.value}</p>
            </div>
          ))}
        </div>
        {propertyOverviewFacts.length > 0 ? (
          <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {propertyOverviewFacts.map((fact) => (
              <div
                key={`${fact.label}-${fact.value}`}
                className="rounded-[18px] border border-slate-200/70 bg-[var(--app-panel-inset)] px-3.5 py-3"
              >
                <p className={labelClass}>{fact.label}</p>
                <p className={`mt-1 text-[13px] font-medium leading-4.5 ${appTextStrongClass}`}>
                  {fact.value}
                </p>
              </div>
            ))}
          </div>
        ) : null}
        <div className="mt-3.5 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <div>
            <p className={labelClass}>{t('properties.labels.purchaseDate')}</p>
            <p className={`mt-1 font-medium ${appTextStrongClass}`}>{property.purchaseDate ? formatLanguageDate(property.purchaseDate) : t('common.notSpecified')}</p>
          </div>
          <div>
            <p className={labelClass}>{t('properties.form.occupancyStatus')}</p>
            <p className={`mt-1 font-medium ${appTextStrongClass}`}>{occupancyLabel}</p>
          </div>
          <div>
            <p className={labelClass}>{t('properties.labels.monthlyRent')}</p>
            <p className={`mt-1 font-medium ${successValueClass}`}>{formatOperatingAmount(details.monthlyRent)}</p>
          </div>
        </div>
        {propertyMetadataItems.length > 0 ? (
          <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2">
            {propertyMetadataItems.map((item) => {
              const Icon = item.icon;

              return (
                <div
                  key={item.key}
                  className={`inline-flex items-center gap-2 text-[12px] font-medium leading-5 ${appTextMutedClass}`}
                >
                  <Icon className="h-[15px] w-[15px] shrink-0 text-slate-400 dark:text-slate-500" />
                  <span className={`whitespace-nowrap ${appTextStrongClass}`}>{item.value}</span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className={panelClass}>
      <div className={`border-b px-4 py-3 sm:px-5 sm:py-3 ${appBorderClass} ${appPanelHeroClass}`} />

      {false && activeTab === 'overview' ? (
        <div
          data-tutorial-id="property-summary-overview"
          className={`border-b px-4 py-4 sm:px-5 sm:py-5 ${appBorderClass} ${appPanelHeroClass}`}
        >
          <div className="grid grid-cols-1 gap-4.5 xl:grid-cols-[minmax(0,1.15fr)_minmax(390px,0.85fr)]">
            <div className="min-w-0">
              {renderPropertyHeaderDetails()}
            </div>
            <div className="min-w-0">
              {renderSummaryPreview()}
            </div>
          </div>
        </div>
      ) : null}

      <div className={`border-b px-3.5 sm:px-4.5 ${appBorderClass}`}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <label className="block sm:hidden">
              <span className="sr-only">{isSpanish ? 'Seccion de la propiedad' : 'Property section'}</span>
              <select
                value={activeTab}
                onChange={(event) => {
                  const nextTab = event.target.value as PropertyTab;
                  onRequestTabChange?.(nextTab);
                  setActiveTab(nextTab);
                }}
                className={`w-full ${appSelectClass} rounded-2xl px-3.5 py-2 text-[13px] font-medium ${appTextStrongClass}`}
              >
                {tabItems.map((tab) => (
                  <option key={tab.key} value={tab.key}>
                    {tab.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="-mx-1 hidden h-11 gap-1 overflow-x-auto px-1 sm:flex sm:flex-wrap sm:overflow-visible">
              {tabItems.map((tab) => {
                const isActive = tab.key === activeTab;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    data-tutorial-id={
                      tab.key === 'finances'
                        ? 'property-tab-finances'
                        : tab.key === 'mortgage'
                        ? 'property-tab-mortgage'
                        : undefined
                    }
                    onClick={() => {
                      onRequestTabChange?.(tab.key);
                      setActiveTab(tab.key);
                    }}
                    className={`relative h-11 whitespace-nowrap px-3 text-[13px] font-medium transition after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full ${isActive ? 'text-[var(--app-nav-active-fg)] after:bg-[var(--app-nav-active-fg)]' : `${appTextMutedClass} after:bg-transparent hover:text-slate-700 dark:hover:text-slate-200`} ${tutorialTargetId === (tab.key === 'finances' ? 'property-tab-finances' : tab.key === 'mortgage' ? 'property-tab-mortgage' : null) ? 'app-tutorial-target' : ''}`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            {canGenerateReport ? (
              <button
                type="button"
                onClick={() => onGenerateReport?.(property)}
                className={`rounded-full px-3 py-1 text-[11px] font-medium ${appButtonMutedClass} ${appTextMutedClass} hover:border-cyan-400/20 hover:text-cyan-700 dark:hover:text-cyan-300`}
                title={t('common.generateInvestmentMemo')}
              >
                {t('propertiesUi.report')}
              </button>
            ) : null}
            <button type="button" onClick={() => onDelete(property.id)} className={`rounded-full p-1.5 ${appButtonMutedClass} text-rose-500 hover:border-rose-400/20 hover:text-rose-600 dark:text-rose-300 dark:hover:text-rose-200`} title={t('common.delete')}>
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
      {activeTab === 'overview' ? (
        <div data-tutorial-id="property-summary-overview" className="property-summary-layout space-y-3 px-4 py-3 sm:px-5 sm:py-3.5">
          <header className="property-summary-heading flex flex-wrap items-end justify-between gap-3 px-1 pt-1">
            <div className="min-w-0"><h2 className={`text-[1.9rem] font-semibold tracking-[-0.05em] ${appTextStrongClass} sm:text-[2.2rem]`}>{property.name}</h2>
              <p className={`mt-1.5 inline-flex items-center gap-1.5 text-[13px] font-medium ${appTextStrongClass}`}><MapPin className="h-3.5 w-3.5 text-[var(--app-nav-active-fg)]" />{[property.city, localizedCountry].filter(Boolean).join(', ')}</p>
              {property.address ? <span className={`ml-2 text-[13px] ${appTextMutedClass}`}>{property.address}</span> : null}</div>
            <span className={`rounded-full px-3 py-1 text-[11px] font-medium ${getOccupancyBadgeClasses(property.occupancyStatus)}`}>{occupancyLabel}</span>
          </header>

          <section className="property-summary-hero grid grid-cols-1 items-start gap-4">
            <div className={`property-summary-gallery-card ${nestedPanelClass} min-w-0 overflow-hidden p-2`}>{renderSummaryPreview()}</div>
            <div className={`property-summary-financials ${nestedPanelClass} min-w-0 p-4 sm:p-5`}>
              <div className="mb-3 flex justify-end gap-1.5">
                <button type="button" onClick={() => onEdit(property, 'property-details')} className={`${sectionEditButtonClass} h-8 w-auto gap-1.5 px-2 text-slate-700`} title={t('properties.labels.propertyDetails')} aria-label={t('properties.labels.propertyDetails')}><Edit className="h-3.5 w-3.5" strokeWidth={2.2} /><span className="text-[10px] font-semibold">{isSpanish ? 'Detalles' : 'Details'}</span></button>
                <button type="button" onClick={() => onEdit(property, 'purchase-details')} className={`${sectionEditButtonClass} h-8 w-auto gap-1.5 px-2 text-slate-700`} title={t('propertiesUi.purchaseAndValuation')} aria-label={t('propertiesUi.purchaseAndValuation')}><Edit className="h-3.5 w-3.5" strokeWidth={2.2} /><span className="text-[10px] font-semibold">{isSpanish ? 'Compra' : 'Purchase'}</span></button>
              </div>
              <div className="property-summary-kpis grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {[...heroMetrics,
                  { label: isSpanish ? 'Patrimonio neto' : 'Property equity', value: formatOperatingAmount(details.equity), tone: appTextStrongClass },
                  { label: 'ROCE', value: formatPercentage(details.roce), tone: details.roce >= 0 ? successValueClass : dangerValueClass },
                ].map((metric, index) => {
                  const Icon = [Home, Coins, TrendingUp, Landmark, Wallet2, Percent][index];
                  const subtext = index === 3 && mortgageLtv !== null ? `${formatPercentage(mortgageLtv, 1)} LTV` : undefined;
                  const metricTone = metric.tone === successValueClass ? 'text-[#15803D] dark:text-emerald-300' : metric.tone;
                  return <div key={metric.label} className="min-w-0 rounded-[14px] border border-slate-200 bg-white px-3 py-3 shadow-[0_5px_14px_-12px_rgba(15,23,42,0.22)] sm:px-3.5">
                    <div className="flex items-center gap-2"><Icon className="h-4 w-4 shrink-0 text-slate-700"/><p className="truncate text-[11px] font-semibold text-slate-700">{metric.label}</p></div>
                    <p className={`mt-2 truncate text-[1.7rem] font-bold tracking-[-0.045em] ${metricTone}`}>{metric.value}</p>{subtext ? <p className="text-[10px] text-slate-700">{subtext}</p> : null}
                  </div>;
                })}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-x-5 gap-y-0.5 border-t border-[var(--app-border)] pt-3 sm:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3">
                {[{label:t('properties.labels.purchaseDate'),value:property.purchaseDate ? formatLanguageDate(property.purchaseDate) : t('common.notSpecified')},valuationIncreasePercent !== null ? {label:isSpanish ? 'Cambio de valor' : 'Value change',value:`${valuationIncreasePercent >= 0 ? '+' : ''}${formatPercentage(valuationIncreasePercent,1)}`} : null,...propertyDetailItems,...purchaseDetailItems.slice(0,2)].filter((fact): fact is {label:string;value:string} => fact !== null).map(fact=><div key={fact.label} className="flex min-w-0 items-baseline justify-between gap-2 py-1.5"><span className={`truncate text-[11px] text-slate-700 ${appTextMutedClass}`}>{fact.label}</span><span className={`truncate text-right text-[11px] font-semibold ${appTextStrongClass}`}>{fact.value}</span></div>)}
              </div>
            </div>
          </section>

          <section className="property-summary-primary grid grid-cols-1 items-start gap-3">
            <div className={`${nestedPanelClass} ${cardPaddingClass}`}>
              <h3 className={`text-base font-semibold tracking-[-0.025em] ${appTextStrongClass}`}>{isSpanish ? 'Rendimiento del alquiler' : 'Rental Performance'}</h3>
              <RentHistory property={property} receivables={rentReceivables} payments={rentPayments} />
            </div>
            <div className={`${nestedPanelClass} ${cardPaddingClass}`}>
              <h3 className={`text-base font-semibold tracking-[-0.025em] ${appTextStrongClass}`}>{isSpanish ? 'Resumen de inversion' : 'Investment Overview'}</h3>
              <p className={`mt-1 text-[11px] ${appTextMutedClass}`}>{isSpanish ? 'Capital, costes y rentabilidad' : 'Capital, costs and returns'}</p>
              <div className="mt-3 divide-y divide-[var(--app-border)]">
                {investmentSummaryRows.map((row) => <div key={row.label} className={`flex items-center justify-between gap-3 py-2 text-[12px] ${row.emphasize ? 'rounded-lg bg-emerald-50 px-2.5 text-emerald-900' : ''}`}><span className={row.emphasize ? 'font-semibold' : appTextMutedClass}>{row.label}</span><span className={`font-semibold ${row.valueClass}`}>{row.value}</span></div>)}
              </div>
            </div>
          </section>

          <section className="property-summary-secondary grid grid-cols-1 items-start gap-3 md:grid-cols-2 2xl:grid-cols-4">
            <div className={`${nestedPanelClass} ${cardPaddingClass}`}>
              <div className="flex items-center justify-between gap-2"><h3 className={`text-sm font-semibold ${appTextStrongClass}`}>{t('properties.tabs.mortgage')}</h3><button type="button" onClick={() => setActiveTab('mortgage')} className="text-[11px] font-medium text-[var(--app-nav-active-fg)]">{t('propertiesUi.viewAll')} <ChevronRight className="inline h-3.5 w-3.5" /></button></div>
              {mortgage || property.hasMortgage ? <div className="mt-3 grid grid-cols-1 gap-2"><p className={`text-[12px] font-semibold ${appTextStrongClass}`}>{mortgageLenderLabel}</p><p className={`text-xl font-bold ${appTextStrongClass}`}>{formatMortgageBalanceAmount(details.currentMortgageBalance)}</p>{[{label:t('mortgages.card.monthlyPayment'),value:formatMortgageOperatingAmount(details.monthlyMortgagePayment)},{label:t('properties.mortgageImpact.interestRate'),value:mortgageRateValue !== null ? `${formatPercentage(mortgageRateValue,2)} ${mortgageRateTypeLabel}` : t('common.notSpecified')},{label:t('properties.mortgageImpact.remainingTerm'),value:mortgageRemainingTermLabel},{label:'LTV',value:mortgageLtv !== null ? formatPercentage(mortgageLtv,1) : t('common.notSpecified')}].map(row=><div key={row.label} className="flex items-center justify-between gap-2 border-t border-[var(--app-border)] pt-2 text-[11px]"><span className={appTextMutedClass}>{row.label}</span><span className={`font-semibold ${appTextStrongClass}`}>{row.value}</span></div>)}</div> : <p className={`mt-2 text-xs ${appTextMutedClass}`}>{mortgageEmptyTitle}</p>}
            </div>
            <div className={`${nestedPanelClass} ${cardPaddingClass}`}>
              <div className="flex items-center justify-between gap-2"><h3 className={`text-sm font-semibold ${appTextStrongClass}`}>{t('propertiesUi.leaseAndTenancy')}</h3><button type="button" onClick={() => onEdit(property, 'lease-tenancy')} className={sectionEditButtonClass} title={t('common.edit')}><Edit className="h-3.5 w-3.5 text-slate-700" strokeWidth={2.2} /><span className="sr-only">{t('common.edit')}</span></button></div>
              <div className="mt-2">{renderInfoGrid(leaseSummaryItems)}</div>
            </div>
            <div className={`${nestedPanelClass} ${cardPaddingClass}`}>
              <div className="flex items-center justify-between gap-2"><h3 className={`text-sm font-semibold ${appTextStrongClass}`}>{isSpanish ? 'Gastos' : 'Expense History'}</h3></div>
              <ExpenseHistory property={property} rules={propertyExpenseRules} obligations={expenseObligations} payments={expensePayments} />
            </div>
            <div className={`${nestedPanelClass} ${cardPaddingClass}`}>
              <div className="flex items-center justify-between gap-2"><h3 className={`text-sm font-semibold ${appTextStrongClass}`}>{t('nav.documents')}</h3><button type="button" onClick={() => setActiveTab('documents')} className="text-[11px] font-medium text-[var(--app-nav-active-fg)]">{t('propertiesUi.viewAll')} <ChevronRight className="inline h-3.5 w-3.5" /></button></div>
              {uploadedDocuments.length > 0 ? <div className="mt-2 divide-y divide-[var(--app-border)]">{uploadedDocuments.slice(0,3).map((document)=><button key={document.id} type="button" onClick={()=>setActiveTab('documents')} className="flex w-full items-center gap-2 py-2 text-left"><FileText className="h-4 w-4 shrink-0 text-blue-700"/><span className={`min-w-0 flex-1 truncate text-[11px] font-medium ${appTextStrongClass}`}>{document.name}</span><span className={`shrink-0 text-[10px] ${appTextMutedClass}`}>{document.uploadedAt ? formatLanguageDate(document.uploadedAt) : document.typeLabel}</span></button>)}</div> : <p className={`mt-2 text-xs ${appTextMutedClass}`}>{t('propertiesUi.noDocumentsUploaded')}</p>}
            </div>
          </section>
        </div>
      ) : null}
      {false && activeTab === 'overview' ? (
        <div>
          <div className="px-5 py-5 sm:px-6 sm:py-6">
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.15fr)_minmax(0,0.95fr)]">
              <div className={`${nestedPanelClass} p-4`}>
                {renderSectionHeader(isSpanish ? 'Resumen del activo' : 'Asset overview', 'basic-info')}
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                  <div className="rounded-[18px] border border-[var(--app-border)] bg-white px-3.5 py-3.5">
                    <p className={labelClass}>{t('properties.labels.propertyType')}</p>
                    <p className={valueClass}>{localizedPropertyType || t('common.notSpecified')}</p>
                  </div>
                  <div className="rounded-[18px] border border-[var(--app-border)] bg-white px-3.5 py-3.5">
                    <p className={labelClass}>{t('properties.labels.purchaseDate')}</p>
                    <p className={valueClass}>
                      {property.purchaseDate ? formatLanguageDate(property.purchaseDate) : t('common.notSpecified')}
                    </p>
                  </div>
                  <div className="rounded-[18px] border border-[var(--app-border)] bg-white px-3.5 py-3.5 sm:col-span-2">
                    <p className={labelClass}>{isSpanish ? 'Direccion' : 'Address'}</p>
                    <p className={valueClass}>{[property.address, property.city, localizedCountry].filter(Boolean).join(', ') || t('common.notSpecified')}</p>
                  </div>
                </div>
              </div>

              <div className={`${nestedPanelClass} p-4`}>
                {renderSectionHeader(t('dashboard.cashflowAndReturns'), 'cashflow')}
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <div className="rounded-[22px] border border-[var(--app-border)] bg-white px-4 py-4">
                    <p className={labelClass}>{isSpanish ? 'Ingresos y gastos' : 'Income and expenses'}</p>
                    <div className="mt-3 space-y-3">
                      {operatingSummaryMetrics.map((item) => (
                        <div key={item.label} className="flex items-center justify-between gap-4">
                          <span className={`text-sm ${appTextMutedClass}`}>{item.label}</span>
                          <span className={`text-[15px] font-semibold tracking-[-0.02em] ${item.tone}`}>{item.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-[22px] border border-[var(--app-border)] bg-white px-4 py-4">
                    <p className={labelClass}>{isSpanish ? 'Patrimonio y rentabilidad' : 'Equity and returns'}</p>
                    <div className="mt-3 space-y-3">
                      {patrimonySummaryMetrics.map((item) => (
                        <div key={item.label} className="flex items-center justify-between gap-4">
                          <span className={`text-sm ${appTextMutedClass}`}>{item.label}</span>
                          <span className={`text-[15px] font-semibold tracking-[-0.02em] ${item.tone}`}>{item.value}</span>
                        </div>
                      ))}
                    </div>
                    <p className={`mt-4 text-sm leading-6 ${appTextMutedClass}`}>{t('properties.labels.roceFormula')}</p>
                  </div>
                </div>
              </div>

              <div className={`${nestedPanelClass} p-5`}>
                {renderSectionHeader(t('properties.labels.mortgage'), 'mortgage', undefined, false)}
                {mortgage || property.hasMortgage ? (
                  <div className="mt-4 space-y-3 text-sm">
                    <div className="flex items-center justify-between">
                      <span className={appTextMutedClass}>{t('mortgages.card.currentBalance')}</span>
                      <span className={`font-semibold ${appTextStrongClass}`}>{formatMortgageBalanceAmount(details.currentMortgageBalance)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className={appTextMutedClass}>{t('mortgages.card.monthlyPayment')}</span>
                      <span className={`font-semibold ${appTextStrongClass}`}>{formatMortgageOperatingPreciseAmount(details.monthlyMortgagePayment)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className={appTextMutedClass}>{t('properties.form.annualPrincipalAmortized')}</span>
                      <span className={`font-semibold ${successValueClass}`}>{formatMortgageOperatingAmount(details.annualPrincipalAmortized)}</span>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 rounded-[22px] border border-dashed border-[var(--app-border)] bg-white px-4 py-5">
                    <p className={`text-sm font-medium ${appTextStrongClass}`}>{mortgageEmptyTitle}</p>
                    <p className={`mt-1 text-sm leading-6 ${appTextMutedClass}`}>{mortgageEmptyBody}</p>
                  </div>
                )}
              </div>
            </div>
            {activeLease != null ? (
              <div className={`mt-5 ${nestedPanelClass} p-5`}>
                {renderSectionHeader(isSpanish ? 'Renta y contrato' : 'Rent and lease', 'lease-rent-rule')}
                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div>
                    <p className={labelClass}>{isSpanish ? 'Renta actual' : 'Current rent'}</p>
                    <p className={`mt-1 font-semibold ${successValueClass}`}>{formatOperatingAmount(activeLease!.monthlyRent ?? 0, rentCurrency)}</p>
                  </div>
                  <div>
                    <p className={labelClass}>{isSpanish ? 'Fianza' : 'Deposit'}</p>
                    <p className={`mt-1 font-semibold ${appTextStrongClass}`}>
                      {activeLease!.securityDeposit != null
                        ? formatOperatingAmount(activeLease!.securityDeposit ?? 0, depositCurrency)
                        : t('common.notSpecified')}
                    </p>
                  </div>
                  <div>
                    <p className={labelClass}>{isSpanish ? 'Recargo por demora' : 'Late fee'}</p>
                    <p className={`mt-1 font-semibold ${appTextStrongClass}`}>
                      {activeLease!.lateFeeAmount != null
                        ? formatOperatingAmount(activeLease!.lateFeeAmount ?? 0, lateFeeCurrency)
                        : t('common.notSpecified')}
                    </p>
                  </div>
                  <div>
                    <p className={labelClass}>{taxSummaryLabels.nextRentUpdate}</p>
                    <p className={`mt-1 font-semibold ${appTextStrongClass}`}>
                      {nextLeaseUpdateDate ? formatLanguageDate(nextLeaseUpdateDate) : t('common.notSpecified')}
                    </p>
                  </div>
                  <div>
                    <p className={labelClass}>{taxSummaryLabels.rentUpdateRule}</p>
                    <p className={`mt-1 font-semibold ${appTextStrongClass}`}>{rentRuleSummary || t('common.notSpecified')}</p>
                  </div>
                  <div>
                    <p className={labelClass}>{taxSummaryLabels.actual12mExpenses}</p>
                    <p className={`mt-1 font-semibold ${warningValueClass}`}>
                      {formatOperatingAmount(details.actualTrailing12MonthsExpenses)}
                    </p>
                  </div>
                  <div>
                    <p className={labelClass}>{taxSummaryLabels.projected12mExpenses}</p>
                    <p className={`mt-1 font-semibold ${appTextStrongClass}`}>
                      {formatOperatingAmount(details.projectedNext12MonthsExpenses)}
                    </p>
                  </div>
                </div>
                <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200/60 dark:border-slate-800">
                  <table className="w-full text-sm">
                    <thead className={appPanelInsetClass}>
                      <tr>
                        <th className="px-3 py-2 text-left">Fecha</th>
                        <th className="px-3 py-2 text-right">Renta anterior</th>
                        <th className="px-3 py-2 text-right">Nueva renta</th>
                        <th className="px-3 py-2 text-right">{taxSummaryLabels.appliedPercent}</th>
                        <th className="px-3 py-2 text-left">{taxSummaryLabels.index}</th>
                        <th className="px-3 py-2 text-left">Fuente</th>
                      </tr>
                    </thead>
                    <tbody>
                      {leaseHistory.length === 0 ? (
                        <tr>
                          <td colSpan={6} className={`px-3 py-4 text-center ${appTextMutedClass}`}>
                            {taxSummaryLabels.noRentAdjustments}
                          </td>
                        </tr>
                      ) : (
                        leaseHistory.map((entry) => (
                          <tr key={entry.id} className={`border-t ${appBorderClass}`}>
                            <td className="px-3 py-2">{formatLanguageDate(entry.adjustmentDate)}</td>
                            <td className="px-3 py-2 text-right">{formatOperatingAmount(entry.previousRent, rentCurrency)}</td>
                            <td className="px-3 py-2 text-right">{formatOperatingAmount(entry.newRent, rentCurrency)}</td>
                            <td className="px-3 py-2 text-right">{formatPercentage(entry.percentageApplied)}</td>
                            <td className="px-3 py-2">{entry.indexUsed ? entry.indexUsed.toUpperCase() : '—'}</td>
                            <td className="px-3 py-2">{entry.ruleSource}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {activeTab === 'finances' ? (
        <div className="property-finances-layout px-4 py-3 sm:px-5">
          <section className="property-finances-kpis grid grid-cols-2 gap-2.5 xl:grid-cols-4">
            {financeKpis.map((metric, index) => {
              const Icon = metric.icon;
              const metricIsPositive = index === 0 ? details.netMonthlyCashflow >= 0 : index === 1 ? details.netYield >= 0 : index === 2 ? details.roce >= 0 : annualValueCreation >= 0;
              const tone = metricIsPositive ? successValueClass : dangerValueClass;
              return <article key={metric.label} className="property-finances-card flex min-w-0 items-center gap-3 px-3.5 py-3 sm:px-4">
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${index === 2 ? 'bg-blue-50 text-blue-700' : index === 3 ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-700'}`}><Icon className="h-5 w-5" /></span>
                <div className="min-w-0"><p className="truncate text-[14px] font-semibold text-slate-600">{metric.label}</p><p className={`mt-0.5 truncate text-[clamp(1.75rem,3.05vh,2.6rem)] font-bold leading-tight tracking-[-0.05em] ${tone}`}>{metric.value}</p>{index === 0 ? <p className={`truncate text-[14px] ${appTextMutedClass}`}>{t('dashboardUi.propertiesOnly.netMonthlyCashflowTitle')}</p> : null}</div>
              </article>;
            })}
          </section>

          <section className="property-finances-row property-finances-primary grid gap-3">
            <article className="property-finances-card min-w-0 p-3.5 sm:p-4">
              <h3 className={`text-base font-bold tracking-[-0.03em] ${appTextStrongClass}`}>{t('properties.labels.monthlyCashflowBreakdown')}</h3>
              <div className="property-finances-chart-grid mt-2 grid min-w-0 items-center gap-3">
                <div className="property-finances-donut relative mx-auto aspect-square w-full max-w-[288px]">
                  <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={pieData.filter((segment) => segment.value > 0)} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="88%" paddingAngle={2} stroke="#fff" strokeWidth={2}>{pieData.filter((segment) => segment.value > 0).map((entry) => <Cell key={entry.name} fill={entry.color} />)}</Pie><Tooltip content={<CustomTooltip />} /></PieChart></ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center"><span className={`text-[12px] ${appTextMutedClass}`}>{t('properties.form.netMonthlyCashflow')}</span><strong className={`mt-1 text-[clamp(1.25rem,2.3vh,1.8rem)] leading-tight ${details.netMonthlyCashflow >= 0 ? successValueClass : dangerValueClass}`}>{formatOperatingAmount(details.netMonthlyCashflow)}</strong><span className={`mt-1 text-[12px] ${appTextMutedClass}`}>{t('properties.labels.monthly')}</span></div>
                </div>
                <div className="min-w-0">
                  {breakdownCards.map((card) => {
                    const kind = getCashflowBreakdownKind(
                      card.label,
                      t('properties.labels.monthlyRent'),
                      t('properties.form.netMonthlyCashflow')
                    );
                    return <div key={card.label} className={`flex min-w-0 items-center justify-between gap-2 border-b border-slate-200 py-2 last:border-0 ${kind === 'net' ? 'rounded-md bg-emerald-50 px-2 font-semibold' : ''}`}>
                      <span className="flex min-w-0 items-center gap-2"><i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: card.color }} /><span className={`truncate text-[14px] ${appTextStrongClass}`}>{card.label}</span></span><span className={`shrink-0 text-right text-[14px] font-semibold ${card.valueClass}`}>{getCashflowBreakdownDisplayValue(card.value, kind, card.amount)}</span>
                    </div>;
                  })}
                  <details className="mt-2"><summary className="cursor-pointer text-[12px] font-semibold text-blue-700">{t('propertiesUi.viewAll')}</summary><div className="mt-1 grid grid-cols-2 gap-x-3">{breakdownCards.map((card) => <p key={`${card.label}-share`} className={`py-1 text-[12px] ${appTextMutedClass}`}>{card.label}: {card.percentage} / {card.amountShare}</p>)}</div></details>
                </div>
              </div>
            </article>
            <article className="property-finances-card min-w-0 p-3.5 sm:p-4">
              <h3 className={`text-base font-bold tracking-[-0.03em] ${appTextStrongClass}`}>{t('dashboardUi.propertiesOnly.afterTaxCashflowTitle')}</h3>
              <div className="mt-2 divide-y divide-slate-200">
                <div className="flex justify-between gap-3 py-2 text-[12px]"><span className={appTextMutedClass}>{t('dashboardUi.propertiesOnly.netMonthlyCashflowTitle')}</span><strong className={appTextStrongClass}>{formatOperatingAmount(details.netMonthlyCashflow)}</strong></div>
                <div className="flex justify-between gap-3 py-2 text-[12px]"><span className={appTextMutedClass}>{t('properties.labels.estimatedTax')}</span><strong className={dangerValueClass}>{taxRuntime.generic.estimatedTax > 0 ? `-${formatOperatingAmount(taxRuntime.generic.estimatedTax / 12)}` : '—'}</strong></div>
              </div>
              <div className={`mt-2 rounded-xl bg-emerald-50 px-3.5 py-2.5 ${taxRuntime.generic.monthlyAfterTaxCashflow >= 0 ? '' : 'bg-rose-50'}`}><p className={`text-[12px] font-semibold ${appTextStrongClass}`}>{t('dashboardUi.propertiesOnly.afterTaxCashflowTitle')}</p><p className={`text-[clamp(1.45rem,2.6vh,2rem)] font-bold leading-tight ${taxRuntime.generic.estimatedTax > 0 ? (taxRuntime.generic.monthlyAfterTaxCashflow >= 0 ? successValueClass : dangerValueClass) : appTextMutedClass}`}>{taxRuntime.generic.estimatedTax > 0 ? formatOperatingAmount(taxRuntime.generic.monthlyAfterTaxCashflow) : '—'}</p><p className={`text-[12px] ${appTextMutedClass}`}>{taxRuntime.generic.estimatedTax > 0 ? taxSummaryLabels.monthlyAfterTaxCashflow : t('dashboardUi.propertiesOnly.setTaxAssumptions')}</p></div>
              <div className="mt-2 grid grid-cols-2 gap-2">{returnMetricRows.slice(0, 2).map((metric) => <div key={metric.label} className="rounded-lg bg-slate-50 px-2.5 py-2"><p className={`text-[12px] ${appTextMutedClass}`}>{metric.label}</p><p className={`text-sm font-bold ${metric.valueClass}`}>{metric.value}</p></div>)}</div>
            </article>
          </section>

          <section className="property-finances-row property-finances-secondary grid gap-3">
            <article className="property-finances-card min-w-0 p-3.5 sm:p-4">
              <h3 className={`text-base font-bold tracking-[-0.03em] ${appTextStrongClass}`}>{t('properties.labels.ownCapitalInvested')}</h3>
              <div className="mt-1 divide-y divide-slate-200">{details.ownCapitalInvested.status === 'incomplete' ? <p className={`py-2 text-xs ${appTextMutedClass}`}>{t('properties.labels.capitalDataIncomplete')}</p> : details.ownCapitalInvested.status === 'legacy-total' ? <div className="flex justify-between gap-2 py-2 text-xs"><span>{t('properties.labels.legacyTotal')}</span><strong>{formatOperatingAmount(details.ownCapitalInvested.total ?? 0)}</strong></div> : ownCapitalRows.map((row) => <div key={row.label} className="flex justify-between gap-2 py-1.5 text-[12px]"><span className={`truncate ${appTextMutedClass}`}>{row.label}</span><strong className={`shrink-0 ${appTextStrongClass}`}>{row.negative ? '-' : ''}{formatOperatingAmount(row.value)}</strong></div>)}</div>
              {details.ownCapitalInvested.status === 'exact' ? <div className="mt-1 flex justify-between gap-2 rounded-lg bg-emerald-50 px-2.5 py-2 text-xs font-bold text-[#15803D]"><span>{t('properties.labels.ownCapitalInvested')}</span><span>{formatOperatingAmount(details.ownCapitalInvested.total ?? 0)}</span></div> : null}
              <details className="mt-1"><summary className="cursor-pointer text-[12px] font-semibold text-blue-700">{t('properties.labels.investmentSummary')}</summary>{investmentSummaryRows.map((row) => <div key={row.label} className="flex justify-between gap-2 py-1 text-[12px]"><span className={appTextMutedClass}>{row.label}</span><strong className={row.valueClass}>{row.value}</strong></div>)}</details>
            </article>
            <article className="property-finances-card min-w-0 p-3.5 sm:p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className={`text-base font-bold tracking-[-0.03em] ${appTextStrongClass}`}>{t('dashboard.annualValueCreation')}</h3><strong className={`text-xl font-bold ${annualValueCreation >= 0 ? successValueClass : dangerValueClass}`}>{formatPreciseAmount(annualValueCreation, operatingCurrency, 'operating')}</strong></div>
              <div className="mt-2 flex h-7 overflow-hidden rounded-lg bg-slate-100" aria-label={t('dashboard.annualValueCreation')}>
                {(() => { const total = annualWealthParts.reduce((sum, part) => sum + Math.abs(part.amount), 0) || 1; return annualWealthParts.map((part) => <div key={part.key} className="flex h-full min-w-0 items-center justify-center overflow-hidden px-1 text-[12px] font-bold" style={{ width: `${Math.abs(part.amount) / total * 100}%`, backgroundColor: part.color, color: part.key === 'appreciation' && part.amount >= 0 ? '#142238' : '#fff' }} title={`${part.label}: ${formatPercentage(Math.abs(part.amount) / total * 100, 1)}`} aria-label={`${part.label}: ${formatPercentage(Math.abs(part.amount) / total * 100, 1)}`}><span className="truncate">{formatPercentage(Math.abs(part.amount) / total * 100, 0)}</span></div>); })()}
              </div>
              <div className="mt-2 grid gap-1">{annualWealthParts.map((part) => <div key={part.key} className="flex justify-between gap-2 text-[12px]"><span className="flex min-w-0 items-center gap-2"><i className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: part.color }} /><span className={`truncate ${appTextMutedClass}`}>{part.label}</span></span><strong className={part.amount < 0 ? dangerValueClass : successValueClass}>{formatPreciseAmount(part.amount, operatingCurrency, 'operating')}</strong></div>)}</div>
              <div className="mt-2 border-t border-slate-200 pt-2">{returnMetricRows.slice(2).map((metric) => <div key={metric.label} className="flex justify-between gap-2 py-0.5 text-[12px]"><span className={appTextMutedClass}>{metric.label}</span><strong className={metric.valueClass}>{metric.value}</strong></div>)}</div>
            </article>
          </section>

          <section className="property-finances-row property-finances-costs grid gap-3">
            {[{ title: t('properties.labels.operatingExpenses'), rows: operatingExpenseRows, total: details.annualOperatingExpenses, icon: Coins, tone: 'amber' }, { title: t('properties.labels.insurance'), rows: insuranceRows, total: details.annualInsuranceExpenses, icon: Shield, tone: 'green' }].map((group) => { const Icon = group.icon; return <article key={group.title} className="property-finances-card min-w-0 p-3.5 sm:p-4"><header className="flex items-center justify-between gap-2"><h3 className={`text-sm font-bold ${appTextStrongClass}`}><Icon className="mr-1.5 inline h-4 w-4 text-blue-700" />{group.title}</h3><button type="button" onClick={() => onEdit(property, group.tone === 'amber' ? 'expenses' : 'insurance')} className="shrink-0 text-[14px] font-semibold text-blue-700">{t('propertiesUi.viewAll')} &gt;</button></header><div className="mt-1 divide-y divide-slate-200">{group.rows.map((row) => <div key={row.label} className="flex justify-between gap-2 py-1.5 text-[14px]"><span className={`truncate ${appTextMutedClass}`}>{row.label}{group.tone === 'amber' && row.label === t('properties.form.propertyManagement') && managementFeeUsesRateFallback ? <span className={`mt-0.5 block text-[11px] font-normal ${warningValueClass}`}>{isSpanish ? `Estimado con la tasa cargada (${formatPercentage(safeProperty.propertyManagementRate ?? 0)}); confirma el importe.` : `Estimated from the saved rate (${formatPercentage(safeProperty.propertyManagementRate ?? 0)}); confirm the amount.`}</span> : null}</span><strong className={appTextStrongClass}>{row.value}</strong></div>)}</div><div className={`mt-1 flex justify-between gap-2 rounded-lg px-2.5 py-2 text-sm font-bold ${group.tone === 'amber' ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 finance-positive-value'}`}><span>{t('properties.labels.annualExpenses')}</span><span>{formatOperatingAmount(group.total)}</span></div></article>; })}
          </section>
        </div>
      ) : null}
      {activeTab === 'mortgage' ? (
        <div className="grid grid-cols-1 items-start gap-4 px-5 py-5 xl:grid-cols-2">
          <div className="space-y-4">
            <div className={`${nestedPanelClass} px-4 py-4 sm:px-5 sm:py-5`}>
              <div className="flex items-start gap-3">
                <div className="rounded-2xl bg-[rgba(31,79,136,0.08)] p-2.5 text-[var(--app-nav-active-fg)]">
                  <Banknote className="h-5 w-5" />
                </div>
                <div>
                  <h3 className={`text-[1.35rem] font-semibold tracking-[-0.04em] ${appTextStrongClass} sm:text-[1.55rem]`}>
                    {t('properties.mortgageImpact.title')}
                  </h3>
                  <p className={`mt-1 max-w-2xl text-sm leading-6 ${appTextMutedClass}`}>
                    {t('properties.mortgageImpact.subtitle')}
                  </p>
                </div>
              </div>
            </div>

            {mortgage || property.hasMortgage ? (
              <>
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,0.94fr)_minmax(0,1.18fr)]">
                  <section className={`${nestedPanelClass} px-4 py-4 sm:px-5 sm:py-5`}>
                    <div className="flex items-center gap-2.5">
                      <div className="rounded-2xl bg-[rgba(14,165,233,0.09)] p-2 text-sky-600 dark:text-sky-300">
                        <Shield className="h-4.5 w-4.5" />
                      </div>
                      <div>
                        <p className={`text-[1rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                          {t('properties.mortgageImpact.overviewTitle')}
                        </p>
                        <p className={`mt-0.5 text-[12px] ${appTextMutedClass}`}>
                          {mortgageLenderLabel}
                        </p>
                      </div>
                    </div>

                    <div className={`mt-4 divide-y ${appBorderClass}`}>
                      <div className="flex items-center justify-between gap-3 py-3">
                        <p className={`text-[0.92rem] ${appTextMutedClass}`}>{t('properties.form.lenderName')}</p>
                        <p className={`text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>{mortgageLenderLabel}</p>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-3">
                        <p className={`text-[0.92rem] ${appTextMutedClass}`}>{t('mortgages.card.currentBalance')}</p>
                        <p className={`text-[1.1rem] font-semibold tracking-[-0.04em] ${appTextStrongClass}`}>{formatMortgageBalanceAmount(details.currentMortgageBalance)}</p>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-3">
                        <p className={`text-[0.92rem] ${appTextMutedClass}`}>{t('mortgages.card.monthlyPayment')}</p>
                          <p className={`text-[1.1rem] font-semibold tracking-[-0.04em] ${appTextStrongClass}`}>{formatMortgageOperatingPreciseAmount(details.monthlyMortgagePayment)}</p>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-3">
                        <p className={`text-[0.92rem] ${appTextMutedClass}`}>{t('properties.mortgageImpact.interestRate')}</p>
                        <p className={`text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                          {mortgageRateValue !== null ? formatPercentage(mortgageRateValue, 2) : t('common.notSpecified')}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-3">
                        <p className={`text-[0.92rem] ${appTextMutedClass}`}>{t('properties.mortgageImpact.remainingTerm')}</p>
                        <p className={`text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>{mortgageRemainingTermLabel}</p>
                      </div>
                    </div>
                  </section>

                  <section className={`${nestedPanelClass} px-4 py-4 sm:px-5 sm:py-5`}>
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <div className="rounded-2xl bg-[rgba(16,185,129,0.09)] p-2 text-emerald-600 dark:text-emerald-300">
                          <TrendingUp className="h-4.5 w-4.5" />
                        </div>
                        <p className={`text-[1rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                          {t('properties.mortgageImpact.impactTitle')}
                        </p>
                      </div>
                      <div className={`hidden rounded-full border px-3 py-1 text-[11px] font-medium sm:inline-flex ${appBorderClass} ${appTextMutedClass}`}>
                        {t('properties.mortgageImpact.impactBadge')}
                      </div>
                    </div>

                    <div className={`mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 md:divide-x ${appBorderClass}`}>
                      <div className="space-y-3 md:pr-4">
                        <p className={`text-[11px] font-semibold uppercase tracking-[0.18em] ${appTextSoftClass}`}>
                          {t('properties.mortgageImpact.monthlyColumn')}
                        </p>
                        <div className="rounded-[18px] border border-[rgba(15,23,42,0.06)] bg-white/75 px-4 py-3">
                          <p className={`text-[0.86rem] ${appTextMutedClass}`}>{t('properties.form.monthlyMortgageInterest')}</p>
                          <p className={`mt-1 text-[1.35rem] font-semibold tracking-[-0.04em] ${warningValueClass}`}>
                            {formatMortgageOperatingPreciseAmount(monthlyMortgageSplit.interest)}
                          </p>
                        </div>
                        <div className="rounded-[18px] border border-[rgba(15,23,42,0.06)] bg-white/75 px-4 py-3">
                          <p className={`text-[0.86rem] ${appTextMutedClass}`}>{t('properties.mortgageImpact.monthlyPrincipal')}</p>
                          <p className={`mt-1 text-[1.35rem] font-semibold tracking-[-0.04em] ${successValueClass}`}>
                            {formatMortgageOperatingPreciseAmount(monthlyMortgageSplit.principal)}
                          </p>
                        </div>
                      </div>

                      <div className="space-y-3 md:pl-4">
                        <p className={`text-[11px] font-semibold uppercase tracking-[0.18em] ${appTextSoftClass}`}>
                          {t('properties.mortgageImpact.annualColumn')}
                        </p>
                        <div className="rounded-[18px] border border-[rgba(15,23,42,0.06)] bg-white/75 px-4 py-3">
                          <p className={`text-[0.86rem] ${appTextMutedClass}`}>{t('properties.form.annualMortgageInterest')}</p>
                          <p className={`mt-1 text-[1.35rem] font-semibold tracking-[-0.04em] ${warningValueClass}`}>
                            {formatMortgageOperatingAmount(details.annualMortgageInterest)}
                          </p>
                        </div>
                        <div className="rounded-[18px] border border-[rgba(15,23,42,0.06)] bg-white/75 px-4 py-3">
                          <p className={`text-[0.86rem] ${appTextMutedClass}`}>{t('properties.mortgageImpact.annualPrincipalPaydown')}</p>
                          <p className={`mt-1 text-[1.35rem] font-semibold tracking-[-0.04em] ${successValueClass}`}>
                            {formatMortgageOperatingAmount(details.annualPrincipalAmortized)}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className={`mt-4 rounded-[18px] border px-4 py-3 ${appBorderClass} bg-[rgba(248,250,252,0.9)]`}>
                      <p className={`text-[0.94rem] ${appTextStrongClass}`}>{mortgageRentBurdenLabel}</p>
                    </div>
                  </section>
                </div>

                <section className={`${nestedPanelClass} px-4 py-4 sm:px-5 sm:py-5`}>
                  <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.25fr)_280px]">
                    <div>
                      <div className="flex items-center gap-2.5">
                        <div className="rounded-2xl bg-[rgba(20,184,166,0.09)] p-2 text-teal-600 dark:text-teal-300">
                          <Coins className="h-4.5 w-4.5" />
                        </div>
                        <div>
                          <p className={`text-[1rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                            {t('properties.mortgageImpact.equityTitle')}
                          </p>
                          <p className={`mt-0.5 text-[12px] ${appTextMutedClass}`}>
                            {t('properties.mortgageImpact.equitySubtitle')}
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
                        <div className={`rounded-[18px] border px-4 py-3 ${appBorderClass}`}>
                          <p className={`text-[0.8rem] ${appTextMutedClass}`}>{t('properties.form.lenderName')}</p>
                          <p className={`mt-1 text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>{mortgageLenderLabel}</p>
                        </div>
                        <div className={`rounded-[18px] border px-4 py-3 ${appBorderClass}`}>
                          <p className={`text-[0.8rem] ${appTextMutedClass}`}>{t('properties.mortgageImpact.mortgageType')}</p>
                          <p className={`mt-1 text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>{mortgageTypeLabel}</p>
                        </div>
                        <div className={`rounded-[18px] border px-4 py-3 ${appBorderClass}`}>
                          <p className={`text-[0.8rem] ${appTextMutedClass}`}>{t('properties.mortgageImpact.rateStructure')}</p>
                          <p className={`mt-1 text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>{mortgageRateTypeLabel}</p>
                        </div>
                        <div className={`rounded-[18px] border px-4 py-3 ${appBorderClass}`}>
                          <p className={`text-[0.8rem] ${appTextMutedClass}`}>{t('properties.mortgageImpact.remainingTerm')}</p>
                          <p className={`mt-1 text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>{mortgageRemainingTermLabel}</p>
                        </div>
                      </div>

                      <div className={`mt-4 rounded-[18px] border px-4 py-3 ${appBorderClass} bg-[rgba(248,250,252,0.9)]`}>
                        <p className={`text-sm leading-6 ${appTextMutedClass}`}>{mortgageProfileLabel}</p>
                      </div>
                    </div>

                    <div className="flex">
                      <div className="w-full rounded-[22px] border border-emerald-100 bg-[linear-gradient(180deg,rgba(236,253,245,0.96),rgba(248,250,252,0.96))] px-5 py-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.95)]">
                        <p className={`text-[0.78rem] font-semibold uppercase tracking-[0.2em] ${appTextSoftClass}`}>
                          {t('properties.mortgageImpact.equityHighlightLabel')}
                        </p>
                        <p className={`mt-3 text-[2rem] font-semibold tracking-[-0.05em] ${successValueClass}`}>
                          {formatMortgageOperatingAmount(details.annualPrincipalAmortized)}
                        </p>
                        <p className={`mt-3 text-sm leading-6 ${appTextMutedClass}`}>
                          {t('properties.mortgageImpact.equityHighlightBody', {
                            amount: formatMortgageOperatingAmount(details.annualPrincipalAmortized),
                          })}
                        </p>
                      </div>
                    </div>
                  </div>
                </section>
              </>
            ) : (
              <div className={`${nestedPanelClass} px-4 py-5 sm:px-5 sm:py-6`}>
                <div className="rounded-[22px] border border-dashed border-[var(--app-border)] bg-white/75 px-4 py-5">
                  <p className={`text-base font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>{mortgageEmptyTitle}</p>
                  <p className={`mt-1.5 max-w-xl text-sm leading-6 ${appTextMutedClass}`}>{mortgageEmptyBody}</p>
                  <button
                    type="button"
                    onClick={() => onEdit(property, 'mortgage')}
                    className={`mt-5 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium ${appButtonMutedClass} ${appTextMutedClass}`}
                  >
                    <Edit className="h-4 w-4" />
                    <span>{t('properties.mortgageImpact.addMortgage')}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}
      {activeTab === 'documents' ? (
        <div className="space-y-5 px-5 py-5">
          {uploadedDocuments.length === 0 ? (
            renderDocumentsEmptyState()
          ) : (
            <>
              <div className={`${nestedPanelClass} overflow-hidden`}>
                <div className="border-b border-slate-200/70 px-6 py-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="max-w-3xl">
                      <h3 className={`text-[1.75rem] font-semibold tracking-[-0.05em] ${appTextStrongClass}`}>
                        {isSpanish ? 'Documentos' : 'Documents'}
                      </h3>
                      <p className={`mt-2 text-sm leading-6 ${appTextMutedClass}`}>
                        {isSpanish
                          ? 'Almacena contratos, archivos hipotecarios, facturas, polizas, recibos fiscales y otros registros operativos del inmueble.'
                          : 'Store contracts, mortgage files, invoices, insurance records, tax receipts, and other operational property records here.'}
                      </p>
                    </div>
                    <div className="inline-flex items-center gap-2 self-start rounded-full border border-slate-200/80 bg-white px-3.5 py-1.5 text-[12px] font-medium text-slate-600">
                      <Clock3 className="h-3.5 w-3.5" />
                      <span>
                        {isSpanish
                          ? 'Centro documental presentacional'
                          : 'Presentational document hub'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-5 px-6 py-5">
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-4">
                    {renderCompactStatCard(
                      isSpanish ? 'Archivos totales' : 'Total files',
                      String(uploadedDocuments.length),
                      filteredDocumentsCount !== allDocumentRows.length
                        ? isSpanish
                          ? `${filteredDocumentsCount} visibles en este filtro`
                          : `${filteredDocumentsCount} visible in this filter`
                        : undefined
                    )}
                    {renderCompactStatCard(
                      isSpanish ? 'Criticos pendientes' : 'Missing critical docs',
                      String(missingCriticalDocumentsCount),
                      isSpanish ? 'Segun el contexto del inmueble' : 'Based on this property context',
                      missingCriticalDocumentsCount > 0 ? warningValueClass : successValueClass
                    )}
                    {renderCompactStatCard(
                      isSpanish ? 'Ultima carga' : 'Last upload',
                      formatRelativeUpload(lastUploadedAt),
                      lastUploadedAt ? formatDocumentDate(lastUploadedAt) : undefined,
                      infoValueClass
                    )}
                    {renderCompactStatCard(
                      isSpanish ? 'Categorias usadas' : 'Categories used',
                      String(categoriesUsedCount),
                      isSpanish ? 'Sobre archivos cargados' : 'Across uploaded files',
                      accentValueClass
                    )}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedDocumentCategory('all')}
                      className={`rounded-full border px-3.5 py-1.5 text-[12px] font-medium transition ${
                        selectedDocumentCategory === 'all'
                          ? 'border-[rgba(31,79,136,0.14)] bg-[rgba(31,79,136,0.08)] text-[var(--app-nav-active-fg)]'
                          : 'border-slate-200/80 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-800'
                      }`}
                    >
                      {isSpanish ? 'Todas' : 'All'}
                      <span className="ml-1.5 text-[11px] opacity-70">{allDocumentRows.length}</span>
                    </button>
                    {documentCategoryMeta.map((item) => {
                      const isActive = selectedDocumentCategory === item.key;
                      const count = documentCountsByCategory[item.key];

                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => setSelectedDocumentCategory(item.key)}
                          className={`rounded-full border px-3.5 py-1.5 text-[12px] font-medium transition ${
                            isActive
                              ? 'border-[rgba(31,79,136,0.14)] bg-[rgba(31,79,136,0.08)] text-[var(--app-nav-active-fg)]'
                              : 'border-slate-200/80 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-800'
                          }`}
                        >
                          {item.label}
                          {count > 0 ? <span className="ml-1.5 text-[11px] opacity-70">{count}</span> : null}
                        </button>
                      );
                    })}
                  </div>

                  <div className="rounded-[22px] border border-slate-200/75 bg-white px-5 py-5 shadow-[0_20px_40px_-36px_rgba(15,23,42,0.12)]">
                    <div className="mb-4 flex items-center justify-between gap-3">
                      <div>
                        <p className={`text-[1rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                          {isSpanish ? 'Documentos criticos' : 'Critical Documents'}
                        </p>
                        <p className={`mt-1 text-sm ${appTextMutedClass}`}>
                          {isSpanish
                            ? 'La prioridad se adapta a si hay hipoteca, alquiler o cobertura activa.'
                            : 'Priority adapts to mortgage, rental, and insurance context.'}
                        </p>
                      </div>
                      <span className="rounded-full border border-slate-200/80 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-600">
                        {isSpanish ? 'Sin flujo de carga todavia' : 'No upload flow yet'}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                      {criticalDocuments.map((item) => {
                        const statusMeta = getDocumentStatusMeta(item.status);

                        return (
                          <div
                            key={item.id}
                            className="flex items-start gap-3 rounded-[18px] border border-slate-200/75 bg-[var(--app-panel-inset)] px-4 py-3.5"
                          >
                            <div className="flex h-11 w-11 items-center justify-center rounded-[14px] border border-slate-200/70 bg-white text-slate-500">
                              {item.category === 'legal' ? (
                                <Landmark className="h-5 w-5" />
                              ) : item.category === 'mortgage' ? (
                                <Receipt className="h-5 w-5" />
                              ) : item.category === 'insurance' ? (
                                <Shield className="h-5 w-5" />
                              ) : (
                                <FileText className="h-5 w-5" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className={`text-sm font-semibold ${appTextStrongClass}`}>{item.name}</p>
                                <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${statusMeta.className}`}>
                                  {statusMeta.label}
                                </span>
                              </div>
                              <p className={`mt-1 text-[12px] ${appTextMutedClass}`}>
                                {getDocumentCategoryLabel(item.category)} · {item.supportingText}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="rounded-[22px] border border-slate-200/75 bg-white shadow-[0_20px_40px_-36px_rgba(15,23,42,0.12)]">
                    <div className="border-b border-slate-200/70 px-5 py-4">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className={`text-[1rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                            {isSpanish ? 'Todos los documentos' : 'All Documents'}
                          </p>
                          <p className={`mt-1 text-sm ${appTextMutedClass}`}>
                            {isSpanish
                              ? 'Listado completo de archivos cargados y sugerencias activas para esta propiedad.'
                              : 'Full list of uploaded files and active suggestions for this property.'}
                          </p>
                        </div>
                        <div className={`inline-flex items-center gap-2 rounded-full border border-slate-200/80 bg-[var(--app-panel-inset)] px-3 py-1.5 text-[12px] ${appTextMutedClass}`}>
                          <Clock3 className="h-3.5 w-3.5" />
                          <span>{filteredDocumentsCount}</span>
                        </div>
                      </div>
                    </div>

                    {filteredDocumentRows.length > 0 ? (
                      <div className="overflow-x-auto">
                        <table className="min-w-full border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200/70 bg-[var(--app-panel-inset)] text-left">
                              <th className={`px-5 py-3 text-[12px] font-medium ${appTextMutedClass}`}>
                                {isSpanish ? 'Archivo' : 'File name'}
                              </th>
                              <th className={`px-5 py-3 text-[12px] font-medium ${appTextMutedClass}`}>
                                {isSpanish ? 'Categoria' : 'Category'}
                              </th>
                              <th className={`px-5 py-3 text-[12px] font-medium ${appTextMutedClass}`}>
                                {isSpanish ? 'Tipo' : 'Type'}
                              </th>
                              <th className={`px-5 py-3 text-[12px] font-medium ${appTextMutedClass}`}>
                                {isSpanish ? 'Fecha de carga' : 'Date uploaded'}
                              </th>
                              <th className={`px-5 py-3 text-[12px] font-medium ${appTextMutedClass}`}>
                                {isSpanish ? 'Acciones' : 'Actions'}
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredDocumentRows.map((item) => {
                              const statusMeta = getDocumentStatusMeta(item.status);

                              return (
                                <tr key={item.id} className="border-b border-slate-100 last:border-b-0">
                                  <td className="px-5 py-3.5 align-top">
                                    <div className="flex items-start gap-3">
                                      <div className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-[12px] border border-slate-200/70 bg-[var(--app-panel-inset)] text-slate-500">
                                        <FileText className="h-4 w-4" />
                                      </div>
                                      <div className="min-w-0">
                                        <p className={`truncate text-sm font-medium ${appTextStrongClass}`}>{item.name}</p>
                                        <p className={`mt-1 text-[12px] ${appTextMutedClass}`}>{item.sourceLabel}</p>
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-5 py-3.5 align-top">
                                    <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-700">
                                      {getDocumentCategoryLabel(item.category)}
                                    </span>
                                  </td>
                                  <td className="px-5 py-3.5 align-top">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className={`text-sm ${appTextStrongClass}`}>{item.typeLabel}</span>
                                      <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${statusMeta.className}`}>
                                        {statusMeta.label}
                                      </span>
                                    </div>
                                  </td>
                                  <td className={`px-5 py-3.5 align-top text-sm ${appTextMutedClass}`}>
                                    {item.status === 'uploaded'
                                      ? formatDocumentDate(item.uploadedAt)
                                      : isSpanish
                                      ? 'Pendiente'
                                      : 'Pending'}
                                  </td>
                                  <td className="px-5 py-3.5 align-top">
                                    {item.url ? (
                                      <a
                                        href={item.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[12px] font-medium ${appButtonMutedClass} ${appTextMutedClass}`}
                                      >
                                        <FileText className="h-3.5 w-3.5" />
                                        <span>{isSpanish ? 'Abrir' : 'Open'}</span>
                                      </a>
                                    ) : (
                                      <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[12px] font-medium ${appButtonMutedClass} ${appTextMutedClass}`}>
                                        <Clock3 className="h-3.5 w-3.5" />
                                        <span>{isSpanish ? 'Solo sugerencia' : 'Suggestion only'}</span>
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="px-5 py-8 text-center">
                        <FolderOpen className="mx-auto h-7 w-7 text-slate-400" />
                        <p className={`mt-3 text-sm font-medium ${appTextStrongClass}`}>
                          {isSpanish ? 'No hay documentos en esta categoria' : 'No documents in this category'}
                        </p>
                        <p className={`mt-1 text-sm ${appTextMutedClass}`}>
                          {isSpanish
                            ? 'Prueba con otro filtro o sube un archivo administrativo.'
                            : 'Try another filter or upload an administrative file.'}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {suggestedDocuments.length > 0 ? (
                <div className={`${nestedPanelClass} px-5 py-4`}>
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-500" />
                    <p className={`text-[0.98rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                      {isSpanish ? 'Sugerencias contextuales' : 'Contextual suggestions'}
                    </p>
                  </div>
                  <p className={`mt-1.5 text-sm leading-6 ${appTextMutedClass}`}>
                    {isSpanish
                      ? 'Solo se muestran sugerencias relevantes para esta propiedad. No se marcan como obligatorias si no hay hipoteca o alquiler.'
                      : 'Only relevant suggestions are shown for this property. They are not treated as required when there is no mortgage or rental context.'}
                  </p>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {activeTab === 'taxes' ? (
        <div className="space-y-4 px-5 py-5">
          <div className={`${nestedPanelClass} overflow-hidden border border-[rgba(31,79,136,0.08)] bg-[linear-gradient(180deg,rgba(240,246,255,0.9),rgba(255,255,255,0.98))] px-3.5 py-2.5 sm:px-4 sm:py-3`}>
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-3">
                    <div className="rounded-lg border border-[rgba(31,79,136,0.1)] bg-white p-1.5 text-[var(--app-nav-active-fg)] shadow-[0_10px_18px_-24px_rgba(31,79,136,0.45)]">
                      <Receipt className="h-3 w-3" />
                    </div>
                    <p className={`text-[0.9rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                      {taxSummaryLabels.personalTaxProfile}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {taxStatusBadges.map((badge) => (
                      <span
                        key={badge.id}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${taxBadgeToneClasses[badge.tone]}`}
                      >
                        {badge.flag ? <span className="mr-1.5">{badge.flag}</span> : null}
                        {badge.label}
                      </span>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onEdit(property, taxProfileEditSection)}
                  className={`inline-flex items-center gap-1.5 self-start rounded-full px-2 py-0.5 text-[10px] font-medium ${appButtonMutedClass} ${appTextMutedClass} hover:border-cyan-400/20 hover:text-cyan-700 dark:hover:text-cyan-300`}
                >
                  <Edit className="h-2.5 w-2.5" />
                  {taxSummaryLabels.editAssumptions}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                {taxProfileItems.map((item) => {
                  const Icon = item.icon;

                  return (
                    <div key={item.key} className="flex min-w-[132px] items-center gap-2">
                      <Icon className={`h-2.5 w-2.5 ${appTextMutedClass}`} />
                      <div className="min-w-0">
                        <p className={labelClass}>{item.label}</p>
                        <p className={`mt-0.5 truncate text-[0.86rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                          {item.flag ? <span className="mr-1.5">{item.flag}</span> : null}
                          {item.value}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className={`${nestedPanelClass} overflow-hidden px-3.5 py-3.5 sm:px-4 sm:py-4`}>
            <div>
              <p className={`text-[0.94rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                {taxSummaryLabels.taxResultFlow}
              </p>
              <p className={`mt-0.5 text-[12px] leading-4.5 ${appTextMutedClass}`}>
                {taxSummaryLabels.taxResultFlowHelp}
              </p>
            </div>

            <div className="mt-2 grid grid-cols-1 gap-1.5 xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
              {taxBaseCards.map((card, index) => {
                const Icon = card.icon;

                return (
                  <React.Fragment key={card.key}>
                    <div className={`rounded-[14px] border px-2.5 py-1.5 shadow-[0_12px_24px_-30px_rgba(15,23,42,0.2)] ${card.panelClass}`}>
                      <div className={`inline-flex rounded-md bg-white/80 p-1.25 ${card.labelToneClass}`}>
                        <Icon className="h-3 w-3" />
                      </div>
                      <p className={`mt-1 text-[9.5px] font-semibold uppercase tracking-[0.11em] leading-3 ${card.labelToneClass}`}>
                        {card.label}
                      </p>
                      <p className={`mt-0.5 text-[1.24rem] font-semibold tracking-[-0.05em] leading-none ${card.valueToneClass}`}>
                        {card.value}
                      </p>
                      {card.subtext ? (
                        <p className={`mt-0.5 text-[9.5px] font-medium leading-3 ${appTextMutedClass}`}>
                          {card.subtext}
                        </p>
                      ) : null}
                    </div>

                    {index < taxBaseCards.length - 1 ? (
                      <div className="hidden items-center justify-center xl:flex">
                        <span className={`text-[1.1rem] font-semibold ${appTextSoftClass}`}>
                          {index === 0 ? '−' : index === 1 ? '=' : '→'}
                        </span>
                      </div>
                    ) : null}
                  </React.Fragment>
                );
              })}
            </div>

            <div className={`${appPanelInsetClass} mt-2 grid grid-cols-2 gap-x-3 gap-y-1 rounded-[14px] px-2.5 py-1.5 md:grid-cols-4`}>
              {taxSummaryFacts.map((fact) => (
                <div key={fact.key}>
                  <p className={`text-[10px] font-medium leading-3 ${appTextSoftClass}`}>{fact.label}</p>
                  <p className={`mt-0.5 text-[0.92rem] font-semibold tracking-[-0.03em] leading-4 ${appTextStrongClass}`}>
                    {fact.value}
                  </p>
                </div>
              ))}
            </div>

            <div className="mt-3 rounded-[14px] border border-[var(--app-border)] bg-white/80 px-3 py-3">
              <div>
                <p className={`text-[0.94rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                  {taxSummaryLabels.cashflowBridgeTitle}
                </p>
                <p className={`mt-0.5 text-[12px] leading-4.5 ${appTextMutedClass}`}>
                  {taxSummaryLabels.cashflowBridgeHelp}
                </p>
              </div>
              <div className="mt-2 grid grid-cols-1 items-stretch gap-1.5 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
                {cashflowBridgeCards.map((card, index) => (
                  <React.Fragment key={card.key}>
                    <div className={`rounded-[14px] border px-3 py-2 ${card.panelClass}`}>
                      <p className={`text-[9.5px] font-semibold uppercase tracking-[0.11em] leading-3 ${index === 2 ? 'text-white/80' : appTextMutedClass}`}>
                        {card.label}
                      </p>
                      <p className={`mt-1 text-[1.22rem] font-semibold tracking-[-0.04em] leading-tight ${card.valueToneClass}`}>
                        {card.value}
                      </p>
                      {card.subtext ? (
                        <p className="mt-0.5 text-[10px] font-medium text-white/80">{card.subtext}</p>
                      ) : null}
                    </div>
                    {index < cashflowBridgeCards.length - 1 ? (
                      <div className="hidden items-center justify-center md:flex">
                        <span className={`text-[1.1rem] font-semibold ${appTextSoftClass}`}>
                          {index === 0 ? '−' : '='}
                        </span>
                      </div>
                    ) : null}
                  </React.Fragment>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-[minmax(0,2fr)_280px]">
            <div className={`${nestedPanelClass} overflow-hidden px-3.5 py-3.5 sm:px-4 sm:py-4`}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className={`text-[0.96rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                    {taxSummaryLabels.deductibleExpensesTitle}
                  </p>
                  <p className={`mt-0.5 text-[12px] leading-4.5 ${appTextMutedClass}`}>
                    {taxSummaryLabels.deductibleExpensesHelp}
                  </p>
                </div>
                <div className="rounded-[12px] border border-[rgba(31,79,136,0.08)] bg-[rgba(31,79,136,0.04)] px-2.5 py-1 text-right">
                  <p className={`text-[9px] font-medium ${appTextSoftClass}`}>{taxSummaryLabels.totalDeductibleExpenses}</p>
                  <p className={`mt-0.5 text-[0.9rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                    {formatOperatingAmount(taxRuntime.generic.deductibleExpenses)}
                  </p>
                </div>
              </div>

              <div className="mt-2.5 overflow-hidden rounded-[16px] border border-[var(--app-border)] bg-white">
                <div className={`grid grid-cols-[minmax(0,1fr)_auto] gap-4 border-b border-[var(--app-border)] px-3.5 py-2 text-[9px] font-semibold uppercase tracking-[0.12em] ${appTextSoftClass}`}>
                  <p>{taxSummaryLabels.deductibleExpensesTitle}</p>
                  <p>{taxSummaryLabels.annualAmount}</p>
                </div>

                {taxRuntime.generic.deductibleExpenseItems.length > 0 ? (
                  taxRuntime.generic.deductibleExpenseItems.map((item, index) => (
                    <div
                      key={item.id}
                      className={`grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-3.5 py-2 ${
                        index < taxRuntime.generic.deductibleExpenseItems.length - 1
                          ? 'border-b border-[var(--app-border)]'
                          : ''
                      }`}
                    >
                      <div>
                        {item.groupLabel ? (
                          <p className={`text-[8px] font-semibold uppercase tracking-[0.16em] ${appTextSoftClass}`}>
                            {item.groupLabel}
                          </p>
                        ) : null}
                        <p className={`text-[0.88rem] font-semibold tracking-[-0.02em] ${appTextStrongClass}`}>
                          {item.uiLabel ?? item.label}
                        </p>
                        <p className={`mt-0.5 text-[10px] leading-3.5 ${appTextMutedClass}`}>
                          {item.uiLabel ? item.label : item.description || taxSummaryLabels.noValue}
                        </p>
                        {item.badges?.length ? (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {item.badges.map((badge) => (
                              <span
                                key={badge.id}
                                className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${taxBadgeToneClasses[badge.tone]}`}
                              >
                                {badge.label}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      <p className={`text-right text-[0.88rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                        {formatOperatingAmount(item.value)}
                      </p>
                    </div>
                  ))
                ) : (
                  <div className="px-4 py-5">
                    <p className={`text-sm ${appTextMutedClass}`}>{t('propertiesUi.noDeductibleExpenses')}</p>
                  </div>
                )}
              </div>
            </div>

            <div className={`${nestedPanelClass} overflow-hidden border border-[rgba(15,23,42,0.05)] bg-[rgba(255,255,255,0.72)] px-3 py-3.5 sm:px-3.5 sm:py-4`}>
              <div>
                <p className={`text-[0.92rem] font-semibold tracking-[-0.03em] ${appTextStrongClass}`}>
                  {taxSummaryLabels.assumptionsPanel}
                </p>
                <p className={`mt-0.5 text-[11px] leading-4 ${appTextMutedClass}`}>
                  {taxSummaryLabels.assumptionsPanelHelp}
                </p>
              </div>

              <div className="mt-2.5 space-y-1.5">
                {taxAssumptionItems.map((item) => {
                  const Icon = item.icon;

                  return (
                    <div key={item.key} className="flex items-start gap-1.5 rounded-[10px] border border-[rgba(15,23,42,0.05)] bg-white/85 px-2 py-1.5">
                      <div className="rounded-md bg-[rgba(31,79,136,0.05)] p-1.25 text-[var(--app-nav-active-fg)]">
                        <Icon className="h-3 w-3" />
                      </div>
                      <div>
                        <p className={`text-[0.8rem] font-semibold tracking-[-0.02em] ${appTextStrongClass}`}>
                          {item.title}
                        </p>
                        <p className={`mt-0.5 text-[10px] leading-3.5 ${appTextMutedClass}`}>
                          {item.body}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {taxPracticalNotes.length > 0 ? (
                <div className="mt-2.5 rounded-[14px] border border-amber-200/80 bg-amber-50/65 px-3 py-2.5">
                  <p className={`text-[10px] font-semibold uppercase tracking-[0.14em] text-amber-700`}>
                    {taxSummaryLabels.practicalNotes}
                  </p>
                  <div className="mt-2 space-y-1">
                    {taxPracticalNotes.map((item) => (
                      <div key={item.key} className="flex items-center justify-between gap-3">
                        <span className={`text-[10px] ${appTextMutedClass}`}>{item.label}</span>
                        <span className={`text-[10px] font-semibold ${appTextStrongClass}`}>{item.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {taxRuntime.generic.disclaimers.length > 0 ? (
                <div className="mt-2.5 rounded-[14px] border border-dashed border-[var(--app-border)] bg-[var(--app-panel-inset)] px-3 py-2.5">
                  <p className={`text-[10px] leading-3.5 ${appTextMutedClass}`}>
                    {taxRuntime.generic.disclaimers[0]}
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {activeTab === 'notes' ? (
        <div className="space-y-5 px-5 py-5">
          <div className={`${nestedPanelClass} ${cardPaddingClass}`}>
            {renderSectionHeader(t('properties.labels.quickNotes'), 'notes')}
            {property.notes ? (
              <div className="mt-3 flex items-start gap-3">
                <div className="rounded-2xl border border-[var(--app-border)] bg-white p-2.5 text-[var(--app-nav-active-fg)]">
                  <StickyNote className="h-4 w-4" />
                </div>
                <p className={`text-[14px] leading-6 ${appTextMutedClass}`}>{property.notes}</p>
              </div>
            ) : (
              <div className="mt-4 rounded-[22px] border border-dashed border-[var(--app-border)] bg-white px-4 py-5">
                <p className={`text-sm font-medium ${appTextStrongClass}`}>
                  {isSpanish ? 'Todavía no hay notas' : 'No notes yet'}
                </p>
                <p className={`mt-1 text-sm leading-6 ${appTextMutedClass}`}>
                  {isSpanish
                    ? 'Agrega aquí detalles útiles sobre el inmueble o su gestión.'
                    : 'Add useful details about the property or its management here.'}
                </p>
              </div>
            )}
          </div>

          <div className={`${nestedPanelClass} ${cardPaddingClass}`}>
            {renderSectionHeader(isSpanish ? 'Notas fiscales' : 'Tax notes', 'tax')}
            {property.taxNotes ? (
              <p className={`mt-3 text-[14px] leading-6 ${appTextMutedClass}`}>{property.taxNotes}</p>
            ) : (
              <p className={`mt-3 text-sm ${appTextMutedClass}`}>
                {isSpanish ? 'No hay notas fiscales guardadas.' : 'No tax notes saved.'}
              </p>
            )}
          </div>
        </div>
      ) : null}

      {activeTab === 'gallery' ? <div>{renderHeroGallery(true)}</div> : null}

      {isLightboxOpen && safeCurrentGalleryImage ? (
        <div className={`fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm ${appOverlayClass}`}>
          <div className="relative w-full max-w-6xl">
            <button type="button" onClick={() => setIsLightboxOpen(false)} className={`absolute right-0 top-0 z-10 rounded-full p-2 transition ${appButtonMutedClass} ${appTextStrongClass}`} aria-label={t('common.closeGallery')}>
              <X className="h-5 w-5" />
            </button>
            <div className={`overflow-hidden rounded-[28px] p-4 ${appPanelClass}`}>
              <div className="relative">
                <img src={safeCurrentGalleryImage} alt={`${property.name} expanded ${selectedImageIndex + 1}`} className="h-[72vh] w-full rounded-[20px] bg-[var(--app-panel-inset)] object-contain object-center" />
                <div className={`absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full px-3 py-1 text-sm font-medium ${appPanelClass} ${appTextStrongClass}`}>{selectedImageIndex + 1} / {galleryImages.length}</div>
                {hasMultipleImages ? (
                  <>
                    <button type="button" onClick={goToPreviousImage} className={`absolute left-4 top-1/2 -translate-y-1/2 rounded-full p-2 transition ${appButtonMutedClass} ${appTextStrongClass} hover:border-cyan-400/40 hover:text-cyan-700 dark:hover:text-cyan-300`} aria-label={t('common.previousImage')}><ChevronLeft className="h-5 w-5" /></button>
                    <button type="button" onClick={goToNextImage} className={`absolute right-4 top-1/2 -translate-y-1/2 rounded-full p-2 transition ${appButtonMutedClass} ${appTextStrongClass} hover:border-cyan-400/40 hover:text-cyan-700 dark:hover:text-cyan-300`} aria-label={t('common.nextImage')}><ChevronRight className="h-5 w-5" /></button>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
