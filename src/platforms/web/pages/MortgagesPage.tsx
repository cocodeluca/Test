import { MortgageBonificationChoices } from '../components/MortgageBonificationChoices';
import { findEquivalentImportedMortgage, selectMortgageImportProperty } from '../../../common/utils/mortgageImportSafety';
import { getMortgageLaterScenarioAcrossCaps, updateMortgageBonificationChoice } from '../../../common/utils/mortgageBonifications';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Plus,
  Sparkles,
  ShieldCheck,
  Percent,
  Tag,
} from 'lucide-react';
import { MortgageForm } from '../components/MortgageForm';
import { MortgageCard } from '../components/MortgageCard';
import { PortfolioItemSelect } from '../components/PortfolioItemSelect';
import { useSettings } from '../context/SettingsContext';
import { Mortgage, MortgageBonification, OpportunityAttachment, Property } from '../../../common/types';
import {
  analyzeMortgageDocument,
  applyMortgageDocumentAnalysis,
  createEmptyMortgage,
  MortgageDocumentAnalysis,
  MortgageDocumentFieldStatus,
} from '../../../common/utils/mortgageDocuments';
import {
  createAttachmentFromFile,
  detectOpportunityAttachmentType,
} from '../../../common/utils/opportunities';
import {
  appBorderClass,
  appButtonMutedClass,
  appButtonPrimaryClass,
  appInputClass,
  appOverlayClass,
  appPanelClass,
  appPanelInsetClass,
  appTextMutedClass,
  appTextSoftClass,
  appTextStrongClass,
} from '../styles/dashboardTheme';
import { getMortgageSelectorLabel, normalizeSelectedMortgageId } from './mortgageSelection';
import {
  getConfirmedMortgageImportFields,
  getMortgageImportConfirmationFields,
  getMortgageImportRequiredChecks,
  getNextMortgageReviewFieldId,
  initializeMortgageReviewFields,
  isMortgageReviewFieldResolved,
  MortgageReviewedField,
  saveMortgageReviewDraft,
  startMortgageReviewDraft,
  updateMortgageReviewDraft,
  updateOpenMortgageReviewGroups,
} from '../../../common/utils/mortgageReviewState';

interface MortgagesPageProps {
  properties: Property[];
  mortgages: Mortgage[];
  onAddMortgage: (mortgage: Mortgage) => void;
  onEditMortgage: (mortgage: Mortgage) => void;
  onDeleteMortgage: (id: string) => void;
}

type ReviewField = MortgageReviewedField;
const inputClass = `w-full ${appInputClass}`;
const reviewFieldLabels: Partial<Record<ReviewField['field'], string>> = {
  propertyId: 'Inmueble vinculado', lenderName: 'Entidad prestamista', referenceNumber: 'Número de referencia',
  interestType: 'Tipo de interés', mortgageStartDate: 'Fecha de inicio', collateralAddress: 'Dirección de la garantía',
  principalAmount: 'Capital del préstamo', currency: 'Moneda', termYears: 'Plazo',
  totalPayments: 'Número de cuotas', repaymentFrequency: 'Frecuencia de pago', initialRate: 'Tipo inicial',
  initialRateMonths: 'Duración del tipo inicial', baseRate: 'Tipo posterior', initialMonthlyPayment: 'Cuota inicial',
  regularMonthlyPayment: 'Cuota posterior', valuationAmount: 'Valor orientativo del inmueble (hipotético)', bonificationMax: 'Bonificación máxima',
  bonificationItems: 'Bonificaciones indicadas', mandatoryProducts: 'Productos indicados como obligatorios',
  optionalProducts: 'Productos indicados como opcionales',
};
const getReviewFieldLabel = (field: ReviewField) => reviewFieldLabels[field.field] ?? field.label;
const getReviewFieldValue = (field: ReviewField, currencyCode?: string) => {
  if (field.normalizedValue === null) return 'No aparece en la FEIN';
  if (typeof field.normalizedValue === 'number' && !Number.isFinite(field.normalizedValue)) return 'Por confirmar';
  if (Array.isArray(field.normalizedValue)) {
    return field.normalizedValue.map((item) => typeof item === 'string'
      ? item
      : `${item.label}${typeof item.bonusPoints === 'number' && Number.isFinite(item.bonusPoints) ? ` — ${item.bonusPoints.toFixed(2)} puntos porcentuales` : ''}`).join('\n');
  }
  if (typeof field.normalizedValue === 'boolean') return field.normalizedValue ? 'Sí' : 'No';
  if (field.field === 'initialRateMonths') return `${field.normalizedValue} meses`;
  const numberValue = typeof field.normalizedValue === 'number' ? field.normalizedValue : null;
  if (field.field === 'principalAmount' || field.field === 'initialMonthlyPayment' || field.field === 'regularMonthlyPayment' || field.field === 'valuationAmount') {
    const amount = typeof field.normalizedValue === 'number'
      ? new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(field.normalizedValue)
      : field.value.replace(/\s*EUR\s*$/i, '');
    const currency = currencyCode === undefined ? '€' : currencyCode;
    return `${amount} ${field.field === 'principalAmount' || field.field === 'valuationAmount' ? currency : `${currency}/mes`}`;
  }
  if (field.field.toLowerCase().includes('rate')) {
    const rate = typeof field.normalizedValue === 'number'
      ? new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(field.normalizedValue)
      : field.value.replace(/\s*%\s*$/, '');
    return `${rate} %`;
  }
  if (field.field === 'bonificationMax') return `${numberValue?.toFixed(2) ?? field.value} puntos porcentuales`;
  if (field.field === 'termYears') return `${field.value} años`;
  if (field.field === 'termMonths') return `${field.value} meses`;
  if (field.field === 'totalPayments') return `${field.value} cuotas`;
  return field.value;
};
const statusTone: Record<MortgageDocumentFieldStatus, string> = {
  found_high_confidence: 'mortgage-review-field--high',
  found_low_confidence: 'mortgage-review-field--low',
  missing: 'mortgage-review-field--missing',
  needs_user_confirmation: 'mortgage-review-field--confirmation',
};

const reviewGroups = [
  {
    id: 'identity',
    title: 'Datos de la hipoteca',
    fields: ['lenderName', 'interestType'],
  },
  {
    id: 'economics',
    title: 'Importes y condiciones',
    fields: ['principalAmount', 'currency', 'termYears', 'termMonths', 'totalPayments', 'repaymentFrequency', 'initialRate', 'initialRateMonths', 'baseRate', 'initialMonthlyPayment', 'regularMonthlyPayment'],
  },
  {
    id: 'other-detected',
    title: 'Otros datos detectados',
    fields: ['referenceNumber', 'mortgageStartDate', 'scenarioChangeDate', 'collateralAddress', 'valuationAmount'],
  },
  {
    id: 'fees',
    title: 'Bonificaciones detectadas',
    fields: ['bonificationMax', 'bonificationItems', 'mandatoryProducts', 'optionalProducts'],
  },
];

export const MortgageImportReviewModal: React.FC<{
  attachment: OpportunityAttachment;
  analysis: MortgageDocumentAnalysis;
  properties: Property[];
  mortgages?: Mortgage[];
  onBack: () => void;
  onCancel: () => void;
  onCreate: (analysis: MortgageDocumentAnalysis) => void;
}> = ({ attachment, analysis, properties, mortgages = [], onCancel, onCreate }) => {
  const [fields, setFields] = useState<ReviewField[]>(
    () => initializeMortgageReviewFields(analysis.extractedFields)
  );
  const [openReviewGroups, setOpenReviewGroups] = useState<string[]>([]);
  const [openReviewFieldId, setOpenReviewFieldId] = useState<string | null>(null);
  const [reviewFieldDraft, setReviewFieldDraft] = useState<ReviewField | null>(null);
  const [initialRateDurationUnit, setInitialRateDurationUnit] = useState<'meses' | 'años'>('meses');

  useEffect(() => {
    setFields(
      initializeMortgageReviewFields(analysis.extractedFields)
    );
  }, [analysis]);

  const getField = (fieldKey: ReviewField['field']) => fields.find((field) => field.field === fieldKey);
  const [bonusChoicesDraft, setBonusChoicesDraft] = useState<MortgageBonification[] | null>(null);
  const bonusField = getField('bonificationItems');
  const bonuses = (Array.isArray(bonusField?.normalizedValue) ? bonusField.normalizedValue : []) as MortgageBonification[];
  const numberField = (key: ReviewField['field']) => { const value = getField(key)?.normalizedValue; return typeof value === 'number' && Number.isFinite(value) ? value : null; };
  const capField = getField('bonificationMax');
  const ageCapMatch = capField?.sourceText.normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/reduccion maxima total posible sera de\s*([\d.,]+)\s*puntos\s+o\s+de\s*([\d.,]+)\s*puntos/i);
  const scenarioCaps = isMortgageReviewFieldResolved(capField) ? [numberField('bonificationMax')]
    : ageCapMatch ? [Number(ageCapMatch[1].replace(',', '.')), Number(ageCapMatch[2].replace(',', '.'))] : [null];
  const later = getMortgageLaterScenarioAcrossCaps(bonusChoicesDraft ?? bonuses, numberField('baseRate'), scenarioCaps);
  const fmt = (value: number | null) => value === null || !Number.isFinite(value) ? 'Por confirmar' : value.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const isResolved = isMortgageReviewFieldResolved;
  const requiredChecks = getMortgageImportRequiredChecks(fields);
  const unresolvedRequired = requiredChecks.filter((item) => !item.resolved);
  const propertyField = getField('propertyId');
  const selectedImportProperty = properties.find(property => property.id === propertyField?.normalizedValue);
  const propertyResolved = Boolean(selectedImportProperty && isResolved(propertyField));
  const duplicate = findEquivalentImportedMortgage(applyMortgageDocumentAnalysis({ ...analysis, extractedFields: getConfirmedMortgageImportFields(fields) }, properties, createEmptyMortgage([], { propertyId: '' })), mortgages);
  const canCreateMortgage = unresolvedRequired.length === 0 && propertyResolved && !duplicate && !reviewFieldDraft && !bonusChoicesDraft;
  const hasResolvedTerm = requiredChecks.find((item) => item.label.toLowerCase().includes('plazo'))?.resolved ?? false;
  const hasResolvedPayment = requiredChecks.find((item) => item.label.toLowerCase().includes('cuota mensual'))?.resolved ?? false;

  const groupedFields = useMemo(
    () =>
      reviewGroups.map((group) => ({
        ...group,
        items: fields.filter((field) => group.fields.includes(field.field)),
      })),
    [fields]
  );

  const computedMissing = [
    !selectedImportProperty ? 'Selecciona un inmueble válido.' : !propertyResolved ? 'Confirma el inmueble propuesto.' : null,
    duplicate ? 'Ya existe una hipoteca equivalente para este inmueble. Revisa el registro existente; no se creará ni actualizará automáticamente.' : null,
    reviewFieldDraft || bonusChoicesDraft ? 'Guarda o descarta la revisión pendiente.' : null,
    !isResolved(getField('lenderName')) ? 'Confirma la entidad prestamista.' : null,
    !isResolved(getField('principalAmount')) ? 'Confirma el capital inicial del préstamo.' : null,
    !isResolved(getField('currency')) ? 'Confirma la moneda del préstamo.' : null,
    !isResolved(getField('interestType')) ? 'Confirma si la hipoteca es fija, variable o mixta.' : null,
    !isResolved(getField('initialRate')) ? 'Confirma el tipo de interés inicial.' : null,
    !hasResolvedTerm ? 'Confirma el plazo o el número total de cuotas.' : null,
    !hasResolvedPayment ? 'Confirma la cuota mensual o el calendario de pagos.' : null,
  ].filter((item): item is string => Boolean(item));
  const requiredFieldKeys = new Set([
    'propertyId', 'lenderName', 'principalAmount', 'interestType',
    'termYears', 'totalPayments', 'initialMonthlyPayment', 'regularMonthlyPayment',
  ]);
  const attentionQuestions = fields
    .filter((field) =>
      (field.status === 'needs_user_confirmation' || field.status === 'missing' || (field.status === 'found_low_confidence' && !isResolved(field))) &&
      !requiredFieldKeys.has(field.field)
    )
    .map((field) => ({
      id: field.id,
      label: field.label,
      message: field.reviewMessage || (field.status === 'missing' ? 'Not found in the document.' : `Confirm the detected ${field.label.toLowerCase()}.`),
    }));
  const readyRequiredCount = requiredChecks.filter((item) => item.resolved).length;
  const applicableLaterScenario = getField('baseRate')?.normalizedValue != null || getField('regularMonthlyPayment')?.normalizedValue != null;
  const attentionFieldKeys = new Set<ReviewField['field']>([
    'lenderName', 'principalAmount', 'currency', 'interestType', 'initialRate',
    'termYears', 'termMonths', 'totalPayments', 'initialMonthlyPayment',
    'regularMonthlyPayment', 'baseRate',
  ]);
  const attentionFields = fields.filter((field) => {
    if (field.field === 'propertyId') return false;
    if ((field.field === 'termYears' || field.field === 'termMonths' || field.field === 'totalPayments') && hasResolvedTerm) return false;
    if ((field.field === 'initialMonthlyPayment' || field.field === 'regularMonthlyPayment') && hasResolvedPayment && isResolved(field)) return false;
    if ((field.field === 'baseRate' || field.field === 'regularMonthlyPayment') && !applicableLaterScenario) return false;
    return attentionFieldKeys.has(field.field) && !isResolved(field) && !['baseRate', 'regularMonthlyPayment'].includes(field.field);
  });
  const termYears = numberField('termYears');
  const termMonthsValue = numberField('termMonths');
  const paymentCount = numberField('totalPayments');
  const termSummary = typeof termYears === 'number'
    ? `${new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 }).format(termYears)} años${typeof termMonthsValue === 'number' ? ` (${new Intl.NumberFormat('es-ES').format(termMonthsValue)} meses)` : typeof paymentCount === 'number' ? ` (${new Intl.NumberFormat('es-ES').format(paymentCount)} cuotas)` : ''}`
    : typeof termMonthsValue === 'number'
    ? `${new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 }).format(termMonthsValue / 12)} años (${new Intl.NumberFormat('es-ES').format(termMonthsValue)} meses)${typeof paymentCount === 'number' && paymentCount !== termMonthsValue ? ` · ${new Intl.NumberFormat('es-ES').format(paymentCount)} cuotas` : ''}`
    : typeof paymentCount === 'number'
    ? `${new Intl.NumberFormat('es-ES').format(paymentCount)} cuotas`
    : null;
  const loanCurrency = typeof getField('currency')?.normalizedValue === 'string'
    ? String(getField('currency')?.normalizedValue)
    : '';
  const currencySymbol = loanCurrency === 'EUR' ? '€' : loanCurrency === 'USD' ? 'US$' : loanCurrency === 'GBP' ? '£' : loanCurrency;

  const updateField = (fieldId: string, updates: Partial<ReviewField>) => {
    if (reviewFieldDraft?.id === fieldId) {
      setReviewFieldDraft((current) => current ? updateMortgageReviewDraft(current, updates) : current);
      return;
    }
    setFields((current) =>
      current.map((field) => {
        if (field.id !== fieldId) {
          return field;
        }
        return {
          ...field,
          ...updates,
        };
      })
    );
  };

  const openFieldReview = (field: ReviewField) => {
    setReviewFieldDraft(startMortgageReviewDraft(fields, field.id));
    setOpenReviewFieldId(field.id);
  };
  const cancelFieldReview = () => {
    setReviewFieldDraft(null);
    setOpenReviewFieldId(null);
  };
  const saveFieldReview = () => {
    if (!reviewFieldDraft) return;
    const draft = {
      ...reviewFieldDraft,
      approved: true,
      status: reviewFieldDraft.status === 'missing' || reviewFieldDraft.status === 'needs_user_confirmation' ? 'found_low_confidence' as const : reviewFieldDraft.status,
      reviewMessage: undefined,
    };
    setFields((current) => saveMortgageReviewDraft(current, draft));
    setReviewFieldDraft(null);
    setOpenReviewFieldId(null);
  };

  const openAnotherFieldReview = (field: ReviewField) => {
    if (reviewFieldDraft && !window.confirm('¿Descartar el borrador sin guardar y revisar este otro dato?')) return;
    openFieldReview(field);
  };

  const canApproveField = (field: ReviewField) =>
    field.status !== 'missing' &&
    field.normalizedValue !== null &&
    (typeof field.normalizedValue !== 'number' || Number.isFinite(field.normalizedValue)) &&
    !(field.status === 'needs_user_confirmation' && /classif/i.test(field.reviewMessage ?? ''));

  const createAnalysisPayload = (): MortgageDocumentAnalysis => ({
    ...analysis,
    extractedFields: getConfirmedMortgageImportFields(fields).filter(field => field.field !== 'bonificationItems').concat(bonusField ? [{ ...bonusField, normalizedValue: bonuses }] : []),
    summary: {
      ...analysis.summary,
      missingInformation: computedMissing,
      lowConfidenceFields: fields
        .filter((field) => field.approved && field.status === 'found_low_confidence')
        .map((field) => field.label),
      needsConfirmationFields: getMortgageImportConfirmationFields(fields),
    },
  });

  const renderFieldInput = (field: ReviewField) => {
    if (field.field === 'propertyId') {
      return (
        <select
          value={isResolved(field) && properties.some(property => property.id === field.normalizedValue) ? String(field.normalizedValue) : ''}
          aria-label="Linked property (required)"
          aria-required="true"
          onChange={(event) =>
            updateField(field.id, selectMortgageImportProperty(field, event.target.value, properties))
          }
          className={`${inputClass} mortgage-review-property-select`}
        >
          <option value="">Selecciona el inmueble</option>
          {properties.map((property) => (
            <option key={property.id} value={property.id}>
              {property.name} - {property.city}
            </option>
          ))}
        </select>
      );
    }

    const isNumeric = [
      'principalAmount',
      'termYears',
      'totalPayments',
      'initialRate',
      'initialRateMonths',
      'baseRate',
      'initialMonthlyPayment',
      'regularMonthlyPayment',
      'valuationAmount',
      'bonificationMax',
    ].includes(field.field);
    const isList = ['bonificationItems', 'mandatoryProducts', 'optionalProducts'].includes(field.field);

    if (field.field === 'interestType') {
      const currentValue = typeof field.normalizedValue === 'string' ? field.normalizedValue : field.value;
      return (
        <select
          value={currentValue || ''}
          onChange={(event) =>
            updateField(field.id, {
              value: event.target.value,
              normalizedValue: event.target.value,
              approved: event.target.value !== '',
              status: event.target.value ? 'found_high_confidence' : 'needs_user_confirmation',
              confidence: event.target.value ? 'high' : field.confidence,
            })
          }
          className={inputClass}
        >
          <option value="">Seleccionar tipo</option>
          <option value="Fixed">Fijo</option>
          <option value="Variable">Variable</option>
          <option value="Mixed">Mixto</option>
        </select>
      );
    }

    if (field.field === 'repaymentFrequency') {
      const currentValue = typeof field.normalizedValue === 'string' ? field.normalizedValue : field.value;
      return (
        <select
          value={currentValue || ''}
          onChange={(event) =>
            updateField(field.id, {
              value: event.target.value,
              normalizedValue: event.target.value,
              approved: event.target.value !== '',
              status: event.target.value ? 'found_high_confidence' : 'needs_user_confirmation',
              confidence: event.target.value ? 'high' : field.confidence,
            })
          }
          className={inputClass}
        >
          <option value="">Seleccionar frecuencia</option>
          <option value="monthly">Mensual</option>
          <option value="quarterly">Trimestral</option>
          <option value="yearly">Anual</option>
        </select>
      );
    }

    if (isList) {
      return (
        <textarea
          value={
            Array.isArray(field.normalizedValue)
              ? field.normalizedValue
                  .map((item) => (typeof item === 'string' ? item : `${item.label}${field.field === 'bonificationItems' && typeof item.bonusPoints === 'number' && Number.isFinite(item.bonusPoints) ? ` — ${item.bonusPoints.toFixed(2)} puntos porcentuales` : ''}`))
                  .join('\n')
              : field.status === 'needs_user_confirmation' && field.normalizedValue === null
              ? ''
              : field.value
          }
          onChange={(event) =>
            updateField(field.id, {
              value: event.target.value,
              normalizedValue:
                field.field === 'bonificationItems'
                  ? event.target.value
                      .split('\n')
                      .map((item) => item.trim())
                      .filter(Boolean)
                      .map((item, index) => {
                        const points = item.match(/^(.*?)\s+—\s+(\d+(?:[.,]\d+)?)\s*pp$/i);
                        return {
                          key: `manual-bonification-${index + 1}`,
                          label: points ? points[1].trim() : item,
                          active: false,
                          available: true,
                          bonusPoints: points ? Number(points[2].replace(',', '.')) : null,
                          status: 'inactive' as const,
                          notes: null,
                          source: 'user' as const,
                        };
                      })
                  : event.target.value
                      .split('\n')
                      .map((item) => item.trim())
                      .filter(Boolean),
              approved: event.target.value.trim().length > 0,
              status: event.target.value.trim().length > 0 ? 'found_high_confidence' : 'missing',
              confidence: event.target.value.trim().length > 0 ? 'high' : field.confidence,
              reviewMessage: undefined,
            })
          }
          rows={3}
          className={inputClass}
        />
      );
    }

    return (
      <input
        type={isNumeric ? 'number' : field.field === 'mortgageStartDate' ? 'date' : 'text'}
        value={
          isNumeric
            ? typeof field.normalizedValue === 'number' && Number.isFinite(field.normalizedValue) ? field.normalizedValue : ''
            : field.status === 'missing' || field.normalizedValue === null
            ? ''
            : field.value
        }
        onChange={(event) =>
          updateField(field.id, {
            value: event.target.value,
            normalizedValue:
              isNumeric
                ? event.target.value === ''
                  ? null
                  : Number(event.target.value || 0)
                : event.target.value,
            approved: event.target.value.trim().length > 0,
            status: event.target.value.trim().length > 0 ? 'found_high_confidence' : 'missing',
            confidence: event.target.value.trim().length > 0 ? 'high' : field.confidence,
            reviewMessage: undefined,
          })
        }
        className={inputClass}
        step={isNumeric ? '0.01' : undefined}
      />
    );
  };

  return (
    <div className={`mortgage-import-review-overlay fixed inset-0 z-[80] flex items-center justify-center overflow-hidden p-3 backdrop-blur-[2px] sm:p-4 ${appOverlayClass}`}>
      <div className={`mortgage-import-review-shell mx-auto flex max-h-[calc(100dvh-1.5rem)] w-full max-w-6xl flex-col overflow-hidden rounded-[28px] p-4 sm:max-h-[calc(100dvh-2rem)] sm:rounded-[34px] sm:p-6 ${appPanelClass}`}>
        <div className={`mortgage-import-review-header flex shrink-0 flex-col gap-4 border-b pb-4 sm:pb-5 lg:flex-row lg:items-center lg:justify-between ${appBorderClass}`}>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">Importación de FEIN</p>
            <h2 className={`mt-2 text-[1.9rem] font-semibold tracking-tight ${appTextStrongClass}`}>Revisa la hipoteca</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p className={`max-w-2xl text-sm leading-6 ${appTextMutedClass}`}>Confirma las condiciones y marca las bonificaciones que cumples.</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2 lg:justify-end">
            <button type="button" onClick={onCancel} className={`rounded-xl px-4 py-2.5 ${appButtonMutedClass} ${appTextMutedClass}`}>Cancelar</button>
            <div className="flex flex-col items-start gap-1"><button type="button" disabled={!canCreateMortgage} onClick={() => onCreate(createAnalysisPayload())} className={`mortgage-review-create-button ${appButtonPrimaryClass}`}>Crear hipoteca</button>{!canCreateMortgage ? <p className="max-w-xs text-xs text-amber-700">Falta: {computedMissing.join(' ')}</p> : null}</div>
          </div>
        </div>

        <div className="mortgage-import-review-content mt-4 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 sm:mt-5 sm:pr-2">
          <section className="space-y-4">
            <div className="fein-property"><label>Inmueble <span aria-hidden="true">*</span></label>{getField('propertyId') ? renderFieldInput(getField('propertyId')!) : null}{selectedImportProperty && !propertyResolved ? <small>Propuesto por el documento: {selectedImportProperty.name}. Selecciónalo para confirmar el vínculo.</small> : null}</div>
            <div className="fein-summary">
              <strong>{getField('lenderName')?.value ?? 'Entidad por confirmar'}</strong>
              <div><small>Préstamo</small><strong>{getField('principalAmount') ? getReviewFieldValue(getField('principalAmount')!, currencySymbol) : 'Por confirmar'}</strong></div>
              <div><small>Plazo</small><strong>{termSummary ?? 'Por confirmar'}</strong></div>
              <div><small>Cuota inicial</small><strong>{getField('initialMonthlyPayment') ? getReviewFieldValue(getField('initialMonthlyPayment')!, currencySymbol) : 'Por confirmar'}</strong></div>
            </div>
            <div className="fein-panels">
              <section className="fein-panel"><h3><Percent aria-hidden="true" />Tipos de interés</h3>
                <div className="fein-rate-cards">
                  <div className="fein-initial"><small>PERÍODO INICIAL</small><strong>{fmt(numberField('initialRate'))} %</strong><p>{numberField('initialRateMonths') !== null ? numberField('initialRateMonths') + ' meses según FEIN' : getField('scenarioChangeDate')?.normalizedValue ? 'Hasta ' + getField('scenarioChangeDate')!.value : 'Duración no indicada · revisar FEIN'}</p></div>
                  <span aria-hidden="true">→</span>
                  <div><small>DESPUÉS DEL PERÍODO INICIAL</small><strong>{fmt(numberField('baseRate'))} %</strong><p>Tipo base</p></div>
                </div>
                <p className="fein-info">La cuota inicial se mantiene durante este período. Las bonificaciones solo se aplican después.</p>
                {getField('baseRate')?.normalizedValue != null && !isResolved(getField('baseRate')) ? <label className="fein-confirm"><input type="checkbox" checked={false} onChange={() => updateField(getField('baseRate')!.id, { approved: true, status: 'found_low_confidence' })} /> Confirmar el tipo base posterior detectado en la FEIN</label> : null}
              </section>
              <section className="fein-panel"><h3><Tag aria-hidden="true" />Bonificaciones de esta FEIN</h3>
                <h4>Condiciones contractuales ({bonuses.filter(item => item.feinCategory !== 'combined-offered').length})</h4>
                <MortgageBonificationChoices items={bonusChoicesDraft ?? bonuses} onChange={(index, item) => {
                  setBonusChoicesDraft(updateMortgageBonificationChoice(bonusChoicesDraft ?? bonuses, index, item.active));
                }} />
                {bonusChoicesDraft ? <div className="fein-bonus-draft-actions"><span>Cambios sin guardar en el borrador de importación</span><button type="button" onClick={() => setBonusChoicesDraft(null)}>Descartar elecciones</button><button type="button" onClick={() => { if (bonusField) updateField(bonusField.id, { normalizedValue: bonusChoicesDraft }); setBonusChoicesDraft(null); }}>Guardar elecciones en el borrador</button></div> : null}
                {bonuses.some(item => item.feinCategory === 'combined-offered') ? <details className="fein-proposal"><summary>Productos combinados/ofrecidos en la propuesta ({bonuses.filter(item => item.feinCategory === 'combined-offered').length})</summary><p>No confirma contratación ni activa descuentos.</p><ul>{bonuses.filter(item => item.feinCategory === 'combined-offered').map(item => <li key={item.key}>{item.label}</li>)}</ul></details> : null}
                {getField('bonificationMax')?.reviewMessage ? <p className="fein-footnote">{getField('bonificationMax')!.reviewMessage} Confirma el límite aplicable en el detalle antes de calcular el tipo posterior.</p> : null}
                <div className="fein-result"><div><small>BONIFICACIÓN ELEGIDA</small><strong>{fmt(later.selected)} / {fmt(numberField('bonificationMax'))} pts máx.</strong>{later.applied !== null && later.selected !== null && later.selected > later.applied ? <small>Se aplica el máximo: {fmt(later.applied)} puntos</small> : null}</div><div><small>TIPO POSTERIOR ESTIMADO</small><strong>{fmt(later.rate)}{later.rate !== null ? ' %' : ''}</strong></div></div>
                <p className="fein-footnote">{bonuses.some(item => item.available !== false && item.selectionConfirmed === false) ? 'Hay condiciones pendientes de elegir. ' : ''}La cuota posterior se recalculará al iniciarse ese período.</p>
              </section>
            </div>
            {attentionFields.length > 0 ? <div className={`${appPanelClass} rounded-[28px] p-5`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className={`text-lg font-semibold ${appTextStrongClass}`}>Datos que requieren revisión</h3>
                {attentionFields.length ? <span className={appTextMutedClass}>{attentionFields.length} campos</span> : null}
              </div>
              {attentionFields.length ? <div className="mt-3 space-y-2">
                {attentionFields.map((field) => {
                  const group = reviewGroups.find((item) => item.fields.includes(field.field));
                  const isOpen = openReviewFieldId === field.id;
                  const displayedField = isOpen && reviewFieldDraft?.id === field.id ? reviewFieldDraft : field;
                  return <div key={field.id} className={`mortgage-review-attention-row rounded-2xl border px-3 py-3 ${statusTone[field.status]}`}>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`font-semibold ${appTextStrongClass}`}>{getReviewFieldLabel(field)}</span>
                          <span className="mortgage-review-attention-badge">{field.status === 'missing' ? 'No encontrado' : field.status === 'found_low_confidence' ? 'Confianza baja' : 'Por confirmar'}</span>
                        </div>
                        <p className={`mt-1 text-sm ${appTextMutedClass}`}>Valor detectado: <strong>{getReviewFieldValue(field)}</strong></p>
                      </div>
                      {group ? <button type="button" aria-expanded={isOpen} onClick={() => {
                        const nextFieldId = getNextMortgageReviewFieldId(openReviewFieldId, field.id);
                        if (nextFieldId === null) cancelFieldReview();
                        else openAnotherFieldReview(field);
                      }} className={`shrink-0 rounded-xl px-3 py-2 text-sm ${appButtonMutedClass} ${appTextStrongClass}`}>{isOpen ? 'Cerrar detalle y descartar borrador' : 'Revisar detalle'}</button> : null}
                    </div>
                    {isOpen ? <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3">
                      {displayedField.field === 'initialRateMonths' ? <div className="grid gap-3 sm:grid-cols-2">
                        <label className="text-sm">Duración<input aria-label="Duración del tipo inicial" type="number" min="1" value={typeof displayedField.normalizedValue === 'number' ? initialRateDurationUnit === 'años' ? displayedField.normalizedValue / 12 : displayedField.normalizedValue : ''} onChange={(event) => {
                          const displayedValue = event.target.value === '' ? null : Number(event.target.value);
                          const durationMonths = displayedValue === null ? null : displayedValue * (initialRateDurationUnit === 'años' ? 12 : 1);
                          updateField(displayedField.id, { value: durationMonths === null ? '' : String(durationMonths), normalizedValue: durationMonths, status: durationMonths !== null ? 'found_high_confidence' : 'missing', approved: durationMonths !== null });
                        }} className={`${inputClass} mt-1`} /></label>
                        <label className="text-sm">Unidad<select aria-label="Unidad de duración" value={initialRateDurationUnit} onChange={(event) => setInitialRateDurationUnit(event.target.value as 'meses' | 'años')} className={`${inputClass} mt-1`}><option value="meses">meses</option><option value="años">años</option></select></label>
                      </div> : <div className="mt-1">{renderFieldInput(displayedField)}</div>}
                      <div className="mt-3 rounded-xl bg-blue-100/70 p-3 text-sm"><strong>Texto de la FEIN</strong><p className="mt-1 whitespace-pre-wrap italic">{displayedField.sourceText || 'No se encontró texto de origen asociado a este dato en la extracción.'}</p></div>
                      <div className="mt-3 flex justify-end gap-2"><button type="button" onClick={cancelFieldReview} className={`rounded-xl px-3 py-2 text-sm ${appButtonMutedClass}`}>Cancelar</button><button type="button" onClick={saveFieldReview} className={`rounded-xl px-3 py-2 text-sm ${appButtonPrimaryClass}`}>Guardar revisión</button></div>
                    </div> : null}
                  </div>;
                })}
              </div> : <p className={`mt-3 text-sm ${appTextMutedClass}`}>No quedan campos adicionales pendientes.</p>}
            </div> : null}
            <details className="fein-secondary"><summary>Revisar datos y condiciones de la FEIN</summary>
            {groupedFields.map((group) =>
              group.items.length > 0 ? (
                <details
                  key={group.id}
                  open={openReviewGroups.includes(group.id)}
                  onToggle={(event) => {
                    // React may run the state updater after this event has ended,
                    // so capture currentTarget.open before scheduling the update.
                    const isOpen = event.currentTarget.open;
                    setOpenReviewGroups((current) =>
                      updateOpenMortgageReviewGroups(current, group.id, isOpen)
                    );
                  }}
                  className={`${appPanelInsetClass} rounded-[28px] p-5`}
                >
                  <summary className={`cursor-pointer list-none text-lg font-semibold ${appTextStrongClass}`}>
                    {group.title}<span className={`ml-2 text-sm font-normal ${appTextMutedClass}`}>{group.items.length} campos</span>
                  </summary>
                  <div className="mt-4">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className={`text-lg font-semibold ${appTextStrongClass}`}>{group.title}</h3>
                    {group.id !== 'fees' ? <button
                      type="button"
                      onClick={() =>
                        setFields((current) =>
                          current.map((field) =>
                            group.fields.includes(field.field) && field.status === 'found_high_confidence' ? { ...field, approved: true } : field
                          )
                        )
                      }
                      className={`rounded-xl px-3 py-2 text-sm ${appButtonMutedClass} ${appTextStrongClass}`}
                    >
                      Aceptar detectados
                    </button> : null}
                  </div>
                  <div className="mt-4 space-y-3">
                    {group.items.map((field) => (
                      <div key={field.id} className={`mortgage-review-field rounded-[22px] border p-4 ${field.field === 'bonificationItems' ? 'mortgage-review-bonus-detected' : statusTone[field.status]}`}>
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className={`text-sm font-semibold ${appTextStrongClass}`}>{getReviewFieldLabel(field)}</p>
                              <span className={`mortgage-review-status inline-flex rounded-full border px-2.5 py-1 text-[11px] font-semibold ${field.field === 'bonificationItems' ? 'mortgage-review-bonus-detected' : statusTone[field.status]}`}>
                                {field.field === 'bonificationItems' ? 'Detectado en la FEIN' : field.status === 'found_high_confidence' ? 'Detectado' : field.status === 'found_low_confidence' ? 'Revisar valor' : field.status === 'missing' ? 'No encontrado' : 'Por confirmar'}
                              </span>
                            </div>
                            <div className={`mt-2 rounded-[16px] border px-3 py-2 ${appBorderClass} ${appPanelInsetClass}`}>
                              <p className={`text-sm font-semibold ${appTextStrongClass}`}>{field.status === 'missing' ? 'No aparece en la FEIN' : field.status === 'needs_user_confirmation' ? 'Requiere confirmación' : 'Valor detectado'}</p>
                              <p className={`mt-1 whitespace-pre-line text-sm ${appTextMutedClass}`}>{getReviewFieldValue(field)}</p>
                            </div>
                            <details className="mt-3">
                              <summary className={`cursor-pointer text-xs font-medium ${appTextMutedClass}`}>Ver origen</summary>
                              <div className={`mt-2 rounded-[16px] border px-3 py-2 text-xs leading-5 ${appBorderClass} ${appPanelInsetClass}`}>
                              <p className={`font-semibold ${appTextStrongClass}`}>Raw extraction</p>
                                <p className={`mt-1 ${appTextMutedClass}`}>
                                  {field.status === 'needs_user_confirmation' && field.normalizedValue === null
                                    ? 'No extracted value; confirmation is required'
                                    : field.value || 'No raw value captured'}
                                </p>
                              <p className={`mt-2 font-semibold ${appTextStrongClass}`}>Mapped value</p>
                              <p className={`mt-1 whitespace-pre-line ${appTextMutedClass}`}>
                                {field.normalizedValue === null
                                  ? 'No mapped value'
                                  : Array.isArray(field.normalizedValue)
                                  ? field.normalizedValue
                                      .map((item) => (typeof item === 'string' ? item : `${item.label}${field.field === 'bonificationItems' && item.bonusPoints !== null ? ` — ${item.bonusPoints.toFixed(2)} puntos porcentuales` : ''}`))
                                      .join('\n')
                                  : field.field === 'bonificationMax' && typeof field.normalizedValue === 'number' && Number.isFinite(field.normalizedValue)
                                  ? `${field.normalizedValue.toFixed(2)} pp`
                                  : typeof field.normalizedValue === 'number' && !Number.isFinite(field.normalizedValue) ? 'Por confirmar' : String(field.normalizedValue)}
                              </p>
                              <p className={`mt-2 font-semibold ${appTextStrongClass}`}>Texto fuente</p>
                              <div className={`mt-1 whitespace-pre-wrap ${appTextMutedClass}`}>
                                {field.sourceText || 'No source text captured for this field.'}
                              </div>
                              </div>
                            {field.reviewMessage ? (
                              <p className="mortgage-review-note mt-2 rounded-[16px] border border-amber-300/60 bg-amber-50/80 px-3 py-2 text-xs leading-5 text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300">
                                {field.reviewMessage}
                              </p>
                            ) : null}
                            </details>
                            {field.field === 'bonificationItems' && (getField('mandatoryProducts')?.status === 'needs_user_confirmation' || getField('optionalProducts')?.status === 'needs_user_confirmation') ? <div className="mortgage-review-question mortgage-review-question--attention mt-3">La FEIN no aclara si cada producto es obligatorio u opcional. Confirma la clasificación antes de usarla.</div> : null}
                          </div>
                          <label className={`inline-flex items-center gap-2 text-sm ${field.field === 'propertyId' ? 'mortgage-review-property-approval' : appTextMutedClass}`}>
                            <input
                              type="checkbox"
                              checked={isResolved(field)}
                              disabled={!canApproveField(field)}
                              onChange={(event) =>
                                updateField(field.id, {
                                  approved: event.target.checked,
                                  status: event.target.checked
                                    ? field.status === 'needs_user_confirmation' ? 'found_low_confidence' : field.status
                                    : 'needs_user_confirmation',
                                  reviewMessage: event.target.checked ? undefined : field.reviewMessage,
                                })
                              }
                            />
                            {field.field === 'bonificationItems' ? 'Confirmar dato detectado' : 'Usar valor'}
                          </label>
                        </div>
              {field.field === 'propertyId' ? (
                <p className="mortgage-review-property-help">Choose the property linked to this mortgage. This is required to create it.</p>
              ) : null}
              <div className="mt-3">{renderFieldInput(field)}</div>
                      </div>
                    ))}
                  </div>
                  </div>
                </details>
              ) : null
            )}
            </details>
          </section>

          <details className={`${appPanelClass} mt-5 rounded-[28px] p-5`}>
            <summary className={`cursor-pointer list-none text-lg font-semibold ${appTextStrongClass}`}>Otros detalles del documento</summary>
            <div className="mt-4 space-y-4 border-t border-slate-200 pt-4 dark:border-slate-700">
            <div className={`${appPanelClass} rounded-[28px] p-5`}>
              <p className={`text-xs font-semibold uppercase tracking-[0.18em] ${appTextSoftClass}`}>Import Summary</p>
              <h3 className={`mt-2 text-lg font-semibold ${appTextStrongClass}`}>{attachment.name}</h3>
              <div className="mt-3 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-300" />
                <p className={`text-sm ${appTextMutedClass}`}>Parser profile: {analysis.parserProfile}</p>
              </div>
              <p className={`mt-3 text-sm leading-6 ${appTextMutedClass}`}>{analysis.summary.summary}</p>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <div className={`${appPanelInsetClass} rounded-[18px] p-3`}>
                  <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${appTextSoftClass}`}>Fields</p>
                  <p className={`mt-2 text-xl font-semibold ${appTextStrongClass}`}>{fields.length}</p>
                </div>
                <div className={`${appPanelInsetClass} rounded-[18px] p-3`}>
                  <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${appTextSoftClass}`}>Missing</p>
                  <p className={`mt-2 text-xl font-semibold ${appTextStrongClass}`}>{fields.filter((field) => field.status === 'missing').length}</p>
                </div>
                <div className={`${appPanelInsetClass} rounded-[18px] p-3`}>
                  <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${appTextSoftClass}`}>Needs review</p>
                  <p className={`mt-2 text-xl font-semibold ${appTextStrongClass}`}>{fields.filter((field) => field.status === 'needs_user_confirmation').length}</p>
                </div>
                <div className={`${appPanelInsetClass} rounded-[18px] p-3`}>
                  <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${appTextSoftClass}`}>Low confidence</p>
                  <p className={`mt-2 text-xl font-semibold ${appTextStrongClass}`}>{fields.filter((field) => field.status === 'found_low_confidence').length}</p>
                </div>
              </div>
              <div className={`mt-4 rounded-[20px] border p-4 ${appBorderClass} ${appPanelInsetClass}`}>
                <p className={`text-xs font-semibold uppercase tracking-[0.16em] ${appTextSoftClass}`}>Compact summary before save</p>
                <div className="mt-3 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className={appTextMutedClass}>Lender</span>
                    <span className={`text-right font-medium ${appTextStrongClass}`}>{fields.find((field) => field.field === 'lenderName')?.value || 'Missing from document'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className={appTextMutedClass}>Principal</span>
                    <span className={`text-right font-medium ${appTextStrongClass}`}>{fields.find((field) => field.field === 'principalAmount')?.value || 'Missing from document'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className={appTextMutedClass}>Property</span>
                    <span className={`text-right font-medium ${appTextStrongClass}`}>{properties.find((property) => property.id === fields.find((field) => field.field === 'propertyId')?.normalizedValue)?.name || (isResolved(getField('propertyId')) ? getField('propertyId')?.value : 'Choose property')}</span>
                  </div>
                </div>
              </div>
            </div>

            <div className={`${appPanelClass} rounded-[28px] p-5`}>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-cyan-700 dark:text-cyan-300" />
                  <p className={`text-sm font-semibold ${appTextStrongClass}`}>Required before save</p>
                </div>
                <span className={canCreateMortgage ? 'mortgage-review-progress mortgage-review-progress--ready' : 'mortgage-review-progress mortgage-review-progress--pending'}>
                  {readyRequiredCount}/{requiredChecks.length} ready
                </span>
              </div>
              <div className="mt-3 space-y-2">
                {requiredChecks.map((item) => (
                  <div key={item.label} className={`mortgage-review-checklist-item ${item.resolved ? 'mortgage-review-checklist-item--ready' : 'mortgage-review-checklist-item--pending'}`}>
                    {item.resolved ? <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0" /> : <span aria-hidden="true" className="mortgage-review-pending-dot" />}
                    {item.label}
                  </div>
                ))}
              </div>
              <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-700">
                <p className={`text-sm font-semibold ${appTextStrongClass}`}>Questions to confirm</p>
                <div className="mt-3 space-y-2">
                  {computedMissing.map((item) => (
                    <div key={item} className="mortgage-review-question mortgage-review-question--required">{item}</div>
                  ))}
                  {attentionQuestions.map((item) => (
                    <div key={item.id} className="mortgage-review-question mortgage-review-question--attention">
                      <span className="font-semibold">{item.label}</span>
                      <span className="mt-1 block">{item.message}</span>
                    </div>
                  ))}
                  {computedMissing.length === 0 && attentionQuestions.length === 0 ? (
                    <div className="mortgage-review-question mortgage-review-question--clear">The required details are ready. You can still refine any value before creating the mortgage.</div>
                  ) : null}
                </div>
              </div>
            </div>

            <div className={`${appPanelClass} rounded-[28px] p-5`}>
              <p className={`text-sm font-semibold ${appTextStrongClass}`}>Low-confidence items</p>
              <div className="mt-3 space-y-2">
                {fields.filter((field) => field.status === 'found_low_confidence').length > 0 ? (
                  fields
                    .filter((field) => field.status === 'found_low_confidence')
                    .map((field) => (
                      <div key={field.id} className={`rounded-[18px] px-3 py-3 text-sm ${appPanelInsetClass} ${appTextMutedClass}`}>
                        {field.label}
                      </div>
                    ))
                ) : (
                  <div className={`rounded-[18px] border px-3 py-3 text-sm ${appBorderClass} ${appTextMutedClass}`}>
                    Nothing is currently flagged as low confidence.
                  </div>
                )}
              </div>
            </div>

            <details className={`${appPanelClass} mortgage-review-debug rounded-[28px] p-5`}>
              <summary className={`cursor-pointer list-none text-sm font-semibold ${appTextStrongClass}`}>Import debug and extraction details</summary>
              <div className="mt-3 space-y-3 text-sm">
                <div className={`rounded-[18px] border px-3 py-3 ${appBorderClass} ${appPanelInsetClass}`}>
                  <p className={`font-semibold ${appTextStrongClass}`}>Parser used</p>
                  <p className={`mt-1 ${appTextMutedClass}`}>{analysis.debug.parserUsed}</p>
                </div>
                <div className={`rounded-[18px] border px-3 py-3 ${appBorderClass} ${appPanelInsetClass}`}>
                  <p className={`font-semibold ${appTextStrongClass}`}>Matched FEIN sections</p>
                  <div className="mt-2 space-y-2">
                    {analysis.debug.matchedSections.map((section) => (
                      <div key={section.key} className={`rounded-[14px] px-3 py-2 ${section.matched ? 'bg-emerald-50/70 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300' : 'bg-slate-50/70 text-slate-600 dark:bg-slate-900/70 dark:text-slate-300'}`}>
                        <div className="font-medium">{section.title}</div>
                        <div className="mt-1 text-xs">{section.preview || 'No section match'}</div>
                      </div>
                    ))}
                  </div>
                </div>
                <details className={`rounded-[18px] border px-3 py-3 ${appBorderClass} ${appPanelInsetClass}`}>
                  <summary className={`cursor-pointer font-semibold ${appTextStrongClass}`}>Raw extracted fields</summary>
                  <div className="mt-3 space-y-2">
                    {analysis.debug.rawExtractedFields.map((item) => (
                      <div key={`${item.field}-${item.sourceSnippet}`} className={`rounded-[14px] px-3 py-2 ${appPanelInsetClass}`}>
                        <div className={`font-medium ${appTextStrongClass}`}>{item.field}</div>
                        <div className={`mt-1 text-xs ${appTextMutedClass}`}>{item.rawValue}</div>
                      </div>
                    ))}
                  </div>
                </details>
                <details className={`rounded-[18px] border px-3 py-3 ${appBorderClass} ${appPanelInsetClass}`}>
                  <summary className={`cursor-pointer font-semibold ${appTextStrongClass}`}>Mapped fields</summary>
                  <div className="mt-3 space-y-2">
                    {analysis.debug.mappedFields.map((item) => (
                      <div key={item.field} className={`rounded-[14px] px-3 py-2 ${appPanelInsetClass}`}>
                        <div className={`font-medium ${appTextStrongClass}`}>{item.field}</div>
                        <div className={`mt-1 text-xs ${appTextMutedClass}`}>Raw: {item.rawValue || 'none'}</div>
                        <div className={`mt-1 text-xs ${appTextMutedClass}`}>Mapped: {item.mappedValue || 'none'}</div>
                        <div className={`mt-1 text-xs ${appTextMutedClass}`}>Status: {item.status}</div>
                      </div>
                    ))}
                  </div>
                </details>
                {analysis.debug.mappingFailures.length > 0 ? (
                  <div className="rounded-[18px] border border-rose-300/60 bg-rose-50/80 px-3 py-3 text-sm text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300">
                    {analysis.debug.mappingFailures.map((item) => `${item.field}: ${item.reason}`).join(' | ')}
                  </div>
                ) : null}
              </div>
            </details>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
};

export const MortgagesPage: React.FC<MortgagesPageProps> = ({
  properties,
  mortgages,
  onAddMortgage,
  onEditMortgage,
  onDeleteMortgage,
}) => {
  const { t } = useSettings();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingMortgageId, setEditingMortgageId] = useState<string | null>(null);
  const [editingMortgage, setEditingMortgage] = useState<Mortgage | null>(null);
  const [editingMortgageSection, setEditingMortgageSection] = useState<string | null>(null);
  const [selectedMortgageId, setSelectedMortgageId] = useState<string | null>(
    mortgages[0]?.id ?? null
  );
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [importState, setImportState] = useState<{
    file: File;
    attachment: OpportunityAttachment;
    analysis: MortgageDocumentAnalysis;
  } | null>(null);

  const effectiveSelectedMortgageId = normalizeSelectedMortgageId(mortgages, selectedMortgageId);

  useEffect(() => {
    if (selectedMortgageId !== effectiveSelectedMortgageId) {
      setSelectedMortgageId(effectiveSelectedMortgageId);
    }
  }, [effectiveSelectedMortgageId, selectedMortgageId]);

  const getPropertyById = (propertyId: string) =>
    properties.find((property) => property.id === propertyId);

  const selectedMortgage = useMemo(
    () => mortgages.find((mortgage) => mortgage.id === effectiveSelectedMortgageId) ?? null,
    [effectiveSelectedMortgageId, mortgages]
  );

  const selectorItems = useMemo(
    () =>
      mortgages.map((mortgage) => {
        const property = getPropertyById(mortgage.propertyId);
        return {
          id: mortgage.id,
          label: getMortgageSelectorLabel(mortgage, property),
        };
      }),
    [mortgages, properties]
  );

  const handleOpenEditForm = (mortgage: Mortgage, section: string | null = null) => {
    setEditingMortgageId(mortgage.id);
    setEditingMortgage(mortgage);
    setEditingMortgageSection(section);
    setShowForm(true);
  };

  const handleCloseForm = () => {
    setShowForm(false);
    setEditingMortgageId(null);
    setEditingMortgage(null);
    setEditingMortgageSection(null);
  };

  const handleAddMortgageSubmit = (mortgage: Mortgage) => {
    onAddMortgage(mortgage);
    setSelectedMortgageId(mortgage.id);
    handleCloseForm();
  };

  const handleEditMortgageSubmit = (mortgage: Mortgage) => {
    onEditMortgage(mortgage);
    setSelectedMortgageId(mortgage.id);
    handleCloseForm();
  };

  const handleDeleteMortgage = (mortgageId: string) => {
    const remainingMortgages = mortgages.filter((mortgage) => mortgage.id !== mortgageId);
    setSelectedMortgageId(
      normalizeSelectedMortgageId(
        remainingMortgages,
        mortgageId === effectiveSelectedMortgageId ? null : effectiveSelectedMortgageId
      )
    );
    onDeleteMortgage(mortgageId);
  };

  const handleOpenManualFlow = () => {
    if (properties.length === 0) {
      return;
    }
    setShowForm(true);
  };

  const handleOpenImportFlow = () => {
    if (properties.length === 0) {
      return;
    }
    fileInputRef.current?.click();
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    setImportError(null);

    try {
      const attachment = await createAttachmentFromFile(file, detectOpportunityAttachmentType(file));
      const { extractTextFromMortgagePdf } = await import('../utils/pdfTextExtraction');
      const extractedText = await extractTextFromMortgagePdf(file);
      if (!extractedText.trim()) {
        setImportError(t('mortgagesUi.importOcrRequired'));
        return;
      }
      const analysis = await analyzeMortgageDocument(file, attachment, extractedText, properties);
      setImportState({ file, attachment, analysis });
    } catch {
      setImportError(t('mortgagesUi.importUnreadable'));
    } finally {
      setIsImporting(false);
      event.target.value = '';
    }
  };

  const handleCreateFromImport = (analysis: MortgageDocumentAnalysis) => {
    const mortgage = applyMortgageDocumentAnalysis(
      analysis,
      properties,
      createEmptyMortgage(properties, {
        id: `mort${Date.now()}`,
        mortgageStartDate: '',
      })
    );

    if (!properties.some(property => property.id === mortgage.propertyId) || findEquivalentImportedMortgage(mortgage, mortgages)) {
      setMutationError('Selecciona un inmueble válido y revisa la posible hipoteca duplicada antes de crear.');
      return;
    }
    try {
      onAddMortgage(mortgage);
      setMutationError(null);
      setSelectedMortgageId(mortgage.id);
      setImportState(null);
    } catch (error) {
      setMutationError(
        error instanceof Error ? error.message : 'Invalid mortgage values'
      );
      setImportState(null);
    }
  };

  const selectedProperty = selectedMortgage
    ? getPropertyById(selectedMortgage.propertyId)
    : undefined;

  const hasProperties = properties.length > 0;

  return (
    <>
      <div className="space-y-3 md:space-y-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className={`text-[1.55rem] font-bold md:text-[2rem] ${appTextStrongClass}`}>{t('mortgages.title')}</h1>
            <p className={`mt-1 text-sm md:text-[15px] ${appTextMutedClass}`}>
              {t(
                mortgages.length === 1
                  ? 'mortgages.mortgageCount_one'
                  : 'mortgages.mortgageCount_other',
                { count: mortgages.length }
              )}{' '}
              - {t('mortgages.subtitle')}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleOpenImportFlow}
              disabled={!hasProperties || isImporting}
              className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-2xl border border-cyan-200/70 bg-cyan-50/65 px-3.5 py-2.5 text-sm font-medium text-cyan-700 transition hover:border-cyan-300 hover:bg-cyan-50 dark:border-cyan-500/20 dark:bg-cyan-500/10 dark:text-cyan-300 dark:hover:border-cyan-500/35 dark:hover:bg-cyan-500/15 disabled:cursor-not-allowed disabled:opacity-70`}
            >
              <Sparkles className="h-4.5 w-4.5" />
              {isImporting ? t('mortgagesUi.importing') : t('mortgagesUi.importWithAi')}
            </button>
            <button
              type="button"
              onClick={handleOpenManualFlow}
              disabled={!hasProperties}
              data-tutorial-id="mortgages-add"
              className={`inline-flex min-h-[48px] items-center justify-center gap-2 px-6 py-3 ${appButtonPrimaryClass} disabled:border-slate-200 disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-700 dark:disabled:text-slate-400`}
            >
              <Plus className="w-5 h-5" />
              {t('mortgagesUi.addManually')}
            </button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf"
          className="hidden"
          onChange={(event) => void handleImportFile(event)}
        />

        {importError ? (
          <p role="alert" className="rounded-xl border border-rose-300/60 bg-rose-50/80 px-4 py-3 text-sm text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300">
            {importError}
          </p>
        ) : null}

        <PortfolioItemSelect
          ariaLabel={t('mortgages.selectMortgage')}
          options={selectorItems}
          selectedId={effectiveSelectedMortgageId}
          onSelect={setSelectedMortgageId}
        />

        {mutationError ? (
          <p className="rounded-xl border border-rose-300/60 bg-rose-50/80 px-4 py-3 text-sm text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300">
            {mutationError}
          </p>
        ) : null}

        {mortgages.length === 0 ? (
          <div className={`${appPanelClass} overflow-hidden p-6 sm:p-8`}>
            <div className="mx-auto max-w-3xl text-center">
              <p className={`text-xs font-semibold uppercase tracking-[0.22em] ${appTextSoftClass}`}>{t('mortgagesUi.emptyBadge')}</p>
              <h2 className={`mt-3 text-[1.8rem] font-semibold tracking-tight ${appTextStrongClass}`}>{t('mortgagesUi.emptyTitle')}</h2>
              <p className={`mx-auto mt-3 max-w-2xl text-sm leading-6 ${appTextMutedClass}`}>
                {t('mortgagesUi.emptyBody')}
              </p>
              {!hasProperties ? (
                <div className="mx-auto mt-5 max-w-2xl rounded-[20px] border border-amber-300/60 bg-amber-50/80 px-4 py-3 text-sm text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300">
                  {t('mortgagesUi.linkPropertyFirst')}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="min-w-0">
              {selectedMortgage ? (
                <MortgageCard
                  mortgage={selectedMortgage}
                  property={selectedProperty}
                  onEdit={handleOpenEditForm}
                  onDelete={handleDeleteMortgage}
                />
              ) : (
                <div className={`${appPanelClass} p-12 text-center`}>
                  <p className={`text-lg font-medium ${appTextStrongClass}`}>
                    {t('mortgages.selectMortgage')}
                  </p>
                  <p className={`mt-2 text-sm ${appTextMutedClass}`}>
                    {t('mortgages.selectMortgageHelp')}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {showForm && (
          <MortgageForm
            properties={properties}
            mortgages={mortgages}
            isEditing={editingMortgageId !== null}
            editingMortgage={editingMortgage}
            initialSection={editingMortgageSection}
            onAddMortgage={handleAddMortgageSubmit}
            onEditMortgage={handleEditMortgageSubmit}
            onClose={handleCloseForm}
          />
        )}
      </div>

      {importState ? (
        <MortgageImportReviewModal
          attachment={importState.attachment}
          analysis={importState.analysis}
          properties={properties}
          mortgages={mortgages}
          onBack={() => setImportState(null)}
          onCancel={() => setImportState(null)}
          onCreate={handleCreateFromImport}
        />
      ) : null}
    </>
  );
};
