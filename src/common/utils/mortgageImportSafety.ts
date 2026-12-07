import type { Mortgage, Property } from '../types';
import type { MortgageReviewedField } from './mortgageReviewState';

export const selectMortgageImportProperty = (field: MortgageReviewedField, id: string, properties: Property[]): MortgageReviewedField => {
  const property = properties.find(item => item.id === id);
  return { ...field, value: property?.name ?? '', normalizedValue: property?.id ?? null,
    approved: Boolean(property), confidence: property ? 'high' : field.confidence,
    status: property ? 'found_high_confidence' : 'missing' };
};

// Potential duplicates require manual review; never update an existing record here.
export const findEquivalentImportedMortgage = (candidate: Mortgage, mortgages: Mortgage[]) => {
  const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return mortgages.find(item => item.propertyId === candidate.propertyId && (
    Boolean(candidate.referenceNumber && item.referenceNumber && normalize(candidate.referenceNumber) === normalize(item.referenceNumber)) ||
    (normalize(item.lenderName) === normalize(candidate.lenderName) && item.currency === candidate.currency &&
      Number.isFinite(candidate.originalLoanAmount) && candidate.originalLoanAmount > 0 &&
      Math.abs(item.originalLoanAmount - candidate.originalLoanAmount) < 0.01)
  ));
};
