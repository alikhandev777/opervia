import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { amount, csv, presetRange, validRange } from '../src/lib/format.ts';

test('calendar periods handle Monday, Sunday, year and leap boundaries', () => {
  assert.deepEqual(presetRange('2026-12-14', 'weekly'), {
    fromDate: '2026-12-14',
    toDate: '2026-12-14',
  });
  assert.deepEqual(presetRange('2027-01-03', 'weekly'), {
    fromDate: '2026-12-28',
    toDate: '2027-01-03',
  });
  assert.deepEqual(presetRange('2028-02-29', 'monthly'), {
    fromDate: '2028-02-01',
    toDate: '2028-02-29',
  });
  assert.equal(validRange({ fromDate: '2027-02-29', toDate: '2027-03-01' }), false);
  assert.equal(validRange({ fromDate: '2026-12-20', toDate: '2026-12-01' }), false);
  assert.equal(validRange({ fromDate: '', toDate: '' }), false);
});
test('money display preserves all digits and CSV neutralizes spreadsheet formulas', () => {
  assert.equal(amount('99999999999999.123456'), '99,999,999,999,999.123456');
  assert.equal(amount('-0.000001'), '-0.000001');
  assert.equal(
    csv([['=cmd()', '"quoted"', '-123.45', null]]),
    '"\'=cmd()","""quoted""","-123.45",""',
  );
});
