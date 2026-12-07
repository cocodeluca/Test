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
