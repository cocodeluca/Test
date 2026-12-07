import type { MortgageDocumentExtractedField } from './mortgageDocuments';

export type MortgageReviewedField = MortgageDocumentExtractedField & { approved: boolean };

export const isMortgageReviewFieldResolved = (field?: MortgageReviewedField) => Boolean(
  field &&
  field.approved &&
  field.status !== 'missing' &&
  field.status !== 'needs_user_confirmation' &&
  field.normalizedValue !== null &&
  field.value !== 'Missing from document' &&
  field.value !== 'Needs confirmation'
);

export const initializeMortgageReviewFields = (fields: MortgageDocumentExtractedField[]): MortgageReviewedField[] =>
  fields.map((field) => ({
    ...field,
    approved: field.status === 'found_high_confidence',
  }));

export const getMortgageImportRequiredChecks = (fields: MortgageReviewedField[]) => {
  const getField = (key: MortgageDocumentExtractedField['field']) => fields.find((field) => field.field === key);
  const hasResolvedTerm = isMortgageReviewFieldResolved(getField('termYears')) ||
    isMortgageReviewFieldResolved(getField('termMonths')) ||
    isMortgageReviewFieldResolved(getField('totalPayments'));
  const hasResolvedPayment = isMortgageReviewFieldResolved(getField('initialMonthlyPayment')) ||
    isMortgageReviewFieldResolved(getField('regularMonthlyPayment'));
  return [
    { label: 'Linked property', resolved: isMortgageReviewFieldResolved(getField('propertyId')) },
    { label: 'Lender name', resolved: isMortgageReviewFieldResolved(getField('lenderName')) },
    { label: 'Principal amount and currency', resolved: isMortgageReviewFieldResolved(getField('principalAmount')) && isMortgageReviewFieldResolved(getField('currency')) },
    { label: 'Mortgage type and initial rate', resolved: isMortgageReviewFieldResolved(getField('interestType')) && isMortgageReviewFieldResolved(getField('initialRate')) },
    { label: 'Term or total payments', resolved: hasResolvedTerm },
    { label: 'Monthly payment or payment schedule', resolved: hasResolvedPayment },
  ];
};

export const getConfirmedMortgageImportFields = (fields: MortgageReviewedField[]): MortgageDocumentExtractedField[] =>
  fields
    .filter((field) => isMortgageReviewFieldResolved(field))
    .map(({ approved: _approved, ...field }) => field);

export const getMortgageImportConfirmationFields = (fields: MortgageReviewedField[]): string[] =>
  fields
    .filter((field) => field.status === 'needs_user_confirmation' || (field.status === 'found_low_confidence' && !isMortgageReviewFieldResolved(field)))
    .map((field) => field.label);

export const updateOpenMortgageReviewGroups = (
  currentGroupIds: string[],
  groupId: string,
  isOpen: boolean
): string[] => {
  if (isOpen) {
    return currentGroupIds.includes(groupId) ? currentGroupIds : [...currentGroupIds, groupId];
  }
  return currentGroupIds.filter((id) => id !== groupId);
};

export const getNextMortgageReviewFieldId = (currentFieldId: string | null, clickedFieldId: string): string | null =>
  currentFieldId === clickedFieldId ? null : clickedFieldId;

export const updateMortgageReviewDraft = <T extends object>(draft: T, updates: Partial<T>): T => ({
  ...draft,
  ...updates,
});

export const saveMortgageReviewDraft = <T extends { id: string }>(fields: T[], draft: T): T[] =>
  fields.map((field) => field.id === draft.id ? draft : field);

export const startMortgageReviewDraft = <T extends { id: string }>(fields: T[], fieldId: string): T | null =>
  fields.find((field) => field.id === fieldId) ?? null;
