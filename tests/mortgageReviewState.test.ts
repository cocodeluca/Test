import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { getNextMortgageReviewFieldId } from '../src/common/utils/mortgageReviewState';

test('clicking Revisar detalle opens its own field and switching clicks opens the newly selected field', () => {
  let openFieldId: string | null = null;
  openFieldId = getNextMortgageReviewFieldId(openFieldId, 'initialRateMonths');
  assert.equal(openFieldId, 'initialRateMonths');
  openFieldId = getNextMortgageReviewFieldId(openFieldId, 'baseRate');
  assert.equal(openFieldId, 'baseRate');
  openFieldId = getNextMortgageReviewFieldId(openFieldId, 'baseRate');
  assert.equal(openFieldId, null);

  const source = readFileSync('src/platforms/web/pages/MortgagesPage.tsx', 'utf8');
  assert.match(source, /onClick=\{\(\) => \{[\s\S]*getNextMortgageReviewFieldId\(openReviewFieldId, field\.id\)/);
  assert.match(source, /\{isOpen \? <div[\s\S]*renderFieldInput\(field\)/);
  assert.match(source, /onClick=\{\(\) => saveFieldReview\(field\)\}/);
  assert.match(source, /onClick=\{cancelFieldReview\}/);
});
