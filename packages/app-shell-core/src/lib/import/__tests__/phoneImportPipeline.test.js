// ETP-4557 — a phone followed through the real import pipeline: parse, validate, build.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import writeXlsxFile from 'write-excel-file/universal';
import { parseDelimited } from '../parseDelimited.js';
import { parseXlsx } from '../parseXlsx.js';
import { validateRow } from '../validateRows.js';
import { buildOperations } from '../buildOperations.js';

const opts = { phoneTargets: ['phone'], fieldConstraints: { phone: { maxLength: 15 } } };
const config = { spec: 'contacts', entity: 'header', targets: ['phone'], phoneTargets: ['phone'] };

async function fromXlsx(cell) {
  const { toBlob } = await writeXlsxFile([[{ value: 'phone', type: String }], [cell]]);
  return (await parseXlsx(await toBlob())).rows[0];
}

async function run(row) {
  const { valid, errors } = validateRow(row, opts);
  const [op] = await buildOperations(row, config);
  return { valid, errors, sent: op.body.phone };
}

describe('phone through parse -> validate -> build (ETP-4557)', () => {
  for (const typed of ['600.000', '0034.600', '910.565.400', '600.00']) {
    it(`sends every digit of the text cell "${typed}"`, async () => {
      const xlsx = await run(await fromXlsx({ value: typed, type: String }));
      assert.equal(xlsx.valid, true);
      assert.equal(xlsx.sent, typed);
      const csv = await run(parseDelimited(`phone\r\n${typed}`).rows[0]);
      assert.equal(csv.sent, typed);
    });
  }

  it('checks maxLength on the typed text, not on a shortened number', async () => {
    const { valid, errors, sent } = await run(await fromXlsx({ value: '123456789012.000', type: String }));
    assert.equal(valid, false);
    assert.equal(errors[0].code, 'MAX_LENGTH');
    assert.equal(sent, '123456789012.000');
  });

  for (const [value, format] of [[653120012, undefined], [600000, '#,##0'], [600000, '#,##0.000']]) {
    it(`sends the integer digits of the numeric cell ${value} formatted "${format ?? 'General'}"`, async () => {
      const { valid, sent } = await run(await fromXlsx({ value, type: Number, format }));
      assert.equal(valid, true);
      assert.equal(sent, String(value));
    });
  }

  it('still reads the float and exponent text a spreadsheet export leaves behind', async () => {
    for (const cell of ['653120012.0', '6.53120012E+8']) {
      const { sent } = await run(parseDelimited(`phone\r\n${cell}`).rows[0]);
      assert.equal(sent, '653120012', cell);
    }
  });
});
