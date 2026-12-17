import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CSV_BOM, csvField, csvNumber, csvSeparator, neutralizeSpreadsheetCell } from '../csvSerializer.js';
import { CSV_NEUTRALIZATION_FIXTURES, CSV_NUMBER_CELL_FIXTURES } from '../csvNeutralizationFixtures.js';

/** Applies RFC 4180 quoting the way csvField does, so a fixture's expected cell can be
 * turned into the expected FIELD without restating the quoting rule per case. */
function quoted(cell) {
  return /[",;\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

describe('neutralizeSpreadsheetCell — the canonical fixture contract (ADR-0004 D2/D3)', () => {
  for (const { description, input, expected } of CSV_NEUTRALIZATION_FIXTURES) {
    it(`${description}`, () => {
      assert.equal(neutralizeSpreadsheetCell(input), expected);
    });
  }

  // The table's own invariants — that every trigger has a fixture, that no row encodes an
  // impossible outcome — are asserted in csvNeutralizationFixtures.test.js. This file only
  // checks the IMPLEMENTATION against the table.
  it('is idempotent — neutralizing twice adds only one apostrophe', () => {
    assert.equal(neutralizeSpreadsheetCell(neutralizeSpreadsheetCell('=1+1')), "'=1+1");
  });

  it('never neutralizes a trigger that is not in the first significant position', () => {
    assert.equal(neutralizeSpreadsheetCell('Total = 1+1'), 'Total = 1+1');
  });
});

describe('csvField — neutralization then RFC 4180 quoting', () => {
  for (const { description, input, expected } of CSV_NEUTRALIZATION_FIXTURES) {
    it(`${description}`, () => {
      assert.equal(csvField(input), quoted(expected));
    });
  }

  it('puts the apostrophe INSIDE the quotes when the value also needs quoting', () => {
    assert.equal(csvField('=1+1,extra'), '"\'=1+1,extra"');
  });

  it('quotes a leading line feed, which is both a trigger and a quote-forcing character', () => {
    assert.equal(csvField('\n=1+1'), '"\'\n=1+1"');
  });

  it('quotes a leading carriage return (RFC 4180 — a lone CR needs quoting too)', () => {
    assert.equal(csvField('\r=1+1'), '"\'\r=1+1"');
  });

  it('escapes an embedded quote that arrives together with a trigger', () => {
    assert.equal(csvField('=HYPERLINK("http://x","y")'), '"\'=HYPERLINK(""http://x"",""y"")"');
  });

  it('leaves zero untouched', () => {
    assert.equal(csvField(0), '0');
  });

  it('quotes a value containing a comma', () => {
    assert.equal(csvField('texto, con coma'), '"texto, con coma"');
  });

  it('escapes embedded double quotes and quotes the field', () => {
    assert.equal(csvField('con "comillas" internas'), '"con ""comillas"" internas"');
  });

  it('preserves an embedded (non-leading) line feed and quotes the field', () => {
    assert.equal(csvField('line one\nline two'), '"line one\nline two"');
  });

  it('preserves an embedded (non-leading) CRLF and quotes the field', () => {
    assert.equal(csvField('line one\r\nline two'), '"line one\r\nline two"');
  });

  it('preserves Unicode characters', () => {
    assert.equal(csvField('José Ñáñez'), 'José Ñáñez');
  });

  it('leaves a safe header untouched', () => {
    assert.equal(csvField('Commercial Name'), 'Commercial Name');
  });

  it('is deterministic across repeated calls', () => {
    assert.equal(csvField('=1+1'), csvField('=1+1'));
  });
});

describe('csvField — the semicolon separator (ETP-6719)', () => {
  it('quotes a value containing ";" so it is safe with either separator', () => {
    assert.equal(csvField('a;b'), '"a;b"');
  });

  it('neutralizes before quoting when the value also holds ";"', () => {
    assert.equal(csvField('=1;2'), '"\'=1;2"');
  });

  it('leaves a value without a separator character unquoted', () => {
    assert.equal(csvField('plain'), 'plain');
  });
});

describe('CSV_BOM / csvSeparator (ETP-6719)', () => {
  it('CSV_BOM is the single U+FEFF character', () => {
    assert.equal(CSV_BOM, '\uFEFF');
    assert.equal(CSV_BOM.length, 1);
  });

  it('is ";" whatever the locale: Spanish, English, French, empty, missing or a non-string', () => {
    for (const locale of ['es_ES', 'es_AR', 'en_US', 'fr_FR', '', undefined, null, 5]) assert.equal(csvSeparator(locale), ';', String(locale));
  });
});

describe('csvNumber — the number-cell exception (ETP-6719)', () => {
  // The CSV does not depend on the UI language (QA 16/12): every locale gets the `es` (decimal comma) cell.
  for (const { description, input, es } of CSV_NUMBER_CELL_FIXTURES) {
    it(`${description}`, () => {
      for (const locale of ['es_ES', 'es_AR', 'en_US', 'fr_FR', '', undefined, null]) {
        assert.equal(csvNumber(input, locale), es, String(locale));
      }
    });
  }

  it('without a locale writes the decimal comma', () => {
    assert.equal(csvNumber(-57.27), '-57,27');
  });

  it('never groups thousands and never rounds', () => {
    assert.equal(csvNumber('1234567.891234', 'es_ES'), '1234567,891234');
  });

  it('a negative number is not neutralized, while the same text with a trailing letter still is', () => {
    assert.equal(csvNumber('-57.27', 'en_US'), '-57,27');
    assert.equal(csvNumber('-57.27x', 'en_US'), "'-57.27x");
  });
});
