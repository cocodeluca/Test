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
