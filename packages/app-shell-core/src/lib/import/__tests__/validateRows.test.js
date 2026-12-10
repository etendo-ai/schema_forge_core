import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateRow, validateRows } from '../validateRows.js';

describe('validateRow', () => {
  it('passes a row with all required fields present', () => {
    const result = validateRow({ name: 'Lucia' }, { requiredTargets: ['name'] });
    assert.equal(result.valid, true);
    assert.deepEqual(result.errors, []);
  });

  it('fails a row missing a required field', () => {
    const result = validateRow({ name: '' }, { requiredTargets: ['name'] });
    assert.equal(result.valid, false);
    assert.deepEqual(result.errors, [{ target: 'name', message: 'Required field is missing.' }]);
  });

  it('treats whitespace-only values as missing', () => {
    const result = validateRow({ name: '   ' }, { requiredTargets: ['name'] });
    assert.equal(result.valid, false);
  });

  it('validates email format on emailTargets', () => {
    const bad = validateRow({ email: 'not-an-email' }, { requiredTargets: [], emailTargets: ['email'] });
    assert.equal(bad.valid, false);
    assert.equal(bad.errors[0].target, 'email');

    const good = validateRow({ email: 'lucia@x.com' }, { requiredTargets: [], emailTargets: ['email'] });
    assert.equal(good.valid, true);
  });

  it('does not flag a blank, non-required email field as a format error', () => {
    const result = validateRow({ email: '' }, { requiredTargets: [], emailTargets: ['email'] });
    assert.equal(result.valid, true);
  });

  it('fails a row whose FK value is not yet resolved', () => {
    const fkResolutions = new Map([['uom', new Map([['Kg', { status: 'auto-resolved', id: 'U-1', name: 'Kilogramo' }]])]]);
    const result = validateRow(
      { uom: 'Widget' },
      { requiredTargets: [], fkTargets: ['uom'], fkResolutions },
    );
    assert.equal(result.valid, false);
    assert.equal(result.errors[0].target, 'uom');
  });

  it('fails a row whose FK value is still needs-review', () => {
    const fkResolutions = new Map([['uom', new Map([['Kg', { status: 'needs-review', candidates: [] }]])]]);
    const result = validateRow({ uom: 'Kg' }, { requiredTargets: [], fkTargets: ['uom'], fkResolutions });
    assert.equal(result.valid, false);
  });

  it('passes a row whose FK value is auto-resolved', () => {
    const fkResolutions = new Map([['uom', new Map([['Kg', { status: 'auto-resolved', id: 'U-1', name: 'Kilogramo' }]])]]);
    const result = validateRow({ uom: 'Kg' }, { requiredTargets: [], fkTargets: ['uom'], fkResolutions });
    assert.equal(result.valid, true);
  });

  it('skips FK validation for a blank, non-required FK field', () => {
    const result = validateRow({ uom: '' }, { requiredTargets: [], fkTargets: ['uom'], fkResolutions: new Map() });
    assert.equal(result.valid, true);
  });

  it('collects multiple errors across targets', () => {
    const result = validateRow(
      { name: '', email: 'bad' },
      { requiredTargets: ['name'], emailTargets: ['email'] },
    );
    assert.equal(result.errors.length, 2);
  });
});

describe('validateRows', () => {
  it('maps validateRow over every row', () => {
    const rows = [{ name: 'Lucia' }, { name: '' }];
    const results = validateRows(rows, { requiredTargets: ['name'] });
    assert.equal(results.length, 2);
    assert.equal(results[0].valid, true);
    assert.equal(results[1].valid, false);
    assert.equal(results[1].row, rows[1]);
  });
});

describe('validateRow — ETP-4996: numeric format, descriptor errors, i18n', () => {
  it('fails a row whose numeric cell is not a number', () => {
    // IP-06: before this, "abc" in a price column sat in the Correctas tab until the
    // user confirmed the import, and only then failed inside buildOperations.
    const { valid, errors } = validateRow({ salesPrice: 'abc' }, { numericTargets: ['salesPrice'] });
    assert.equal(valid, false);
    assert.deepEqual(errors.map((e) => e.target), ['salesPrice']);
  });

  it('accepts a blank numeric cell — an optional price is not an error', () => {
    assert.deepEqual(validateRow({ salesPrice: '' }, { numericTargets: ['salesPrice'] }).errors, []);
  });

  it('accepts the es-ES decimal comma and thousands separator', () => {
    assert.deepEqual(validateRow({ salesPrice: '1.234,56' }, { numericTargets: ['salesPrice'] }).errors, []);
  });

  it('appends descriptor-supplied errors after the generic ones', () => {
    const { valid, errors } = validateRow(
      { name: '', productType: 'Nope' },
      {
        requiredTargets: ['name'],
        extraErrors: [{ target: 'productType', message: 'not a valid type' }],
      },
    );
    assert.equal(valid, false);
    assert.deepEqual(errors.map((e) => e.target), ['name', 'productType']);
  });

  it('localizes every message through an injected translate', () => {
    const translate = (key) => ({
      importErrorRequiredGeneric: 'Falta un campo obligatorio.',
      importErrorInvalidEmail: 'Correo no válido.',
      importErrorNotANumber: 'No es un número.',
    }[key] ?? key);
    const { errors } = validateRow(
      { name: '', email: 'nope', price: 'abc' },
      { requiredTargets: ['name'], emailTargets: ['email'], numericTargets: ['price'], translate },
    );
    assert.deepEqual(errors.map((e) => e.message), [
      'Falta un campo obligatorio.', 'Correo no válido.', 'No es un número.',
    ]);
  });

  it('falls back to English when translate does not know the key', () => {
    const { errors } = validateRow({ name: '' }, { requiredTargets: ['name'], translate: (k) => k });
    assert.equal(errors[0].message, 'Required field is missing.');
  });
});

describe('validateRow phoneTargets (ETP-6225)', () => {
  it('gives the phone error the engine code (MAX_LENGTH over 15, INVALID_FORMAT for charset)', () => {
    const long = validateRow({ phone: '1234567890123456' }, { phoneTargets: ['phone'] }).errors[0];
    assert.equal(long.code, 'MAX_LENGTH');
    assert.equal(long.max, 15);
    const chars = validateRow({ phone: '91abc' }, { phoneTargets: ['phone'] }).errors[0];
    assert.equal(chars.code, 'INVALID_FORMAT');
    assert.equal(chars.format, 'phone');
  });
  it('marks the phone column for an invalid phone', () => {
    const result = validateRow({ phone: "'+34 910" }, { phoneTargets: ['phone'] });
    assert.equal(result.valid, false);
    assert.equal(result.errors[0].target, 'phone');
  });
  it('adds no error for a spaced, valid or empty phone', () => {
    for (const phone of ['+34 910 565 400', '653120012', '']) {
      assert.equal(validateRow({ phone }, { phoneTargets: ['phone'] }).valid, true, phone);
    }
  });
});

describe('validateRow — declarative field constraints (ETP-4557)', () => {
  it('flags maxLength with the engine code and a localizable message', () => {
    const r = validateRow({ name: 'abcdef' }, { fieldConstraints: { name: { maxLength: 5 } } });
    assert.equal(r.valid, false);
    assert.equal(r.errors[0].target, 'name');
    assert.equal(r.errors[0].code, 'MAX_LENGTH');
    assert.equal(r.errors[0].message, 'Maximum length is 5 characters');
  });
  it('keeps optional empty values valid and reports several simultaneous errors', () => {
    assert.equal(validateRow({ name: '' }, { fieldConstraints: { name: { maxLength: 5 } } }).valid, true);
    const r = validateRow({ name: 'abcdef', qty: 0 }, { fieldConstraints: { name: { maxLength: 5 }, qty: { minimum: 1 } } });
    assert.deepEqual(r.errors.map((e) => e.code), ['MAX_LENGTH', 'MINIMUM']);
  });
  it('uses the same email code as the engine', () => {
    const r = validateRow({ e: 'bad' }, { emailTargets: ['e'] });
    assert.equal(r.errors[0].code, 'INVALID_FORMAT');
  });
  it('re-validation after a correction clears the error', () => {
    const opts = { fieldConstraints: { name: { maxLength: 5 } } };
    assert.equal(validateRow({ name: 'abcdef' }, opts).valid, false);
    assert.equal(validateRow({ name: 'abc' }, opts).valid, true);
  });
});

describe('validateRow — shared format inference (ETP-4557)', () => {
  const ids = { website: { type: 'text' }, phone: { type: 'text' }, etgoEmail: { type: 'text' } };
  it('infers website, phone and email from the field identity with the engine codes', () => {
    const r = validateRow({ website: 'asda', phone: 'abc', etgoEmail: 'bad' }, { fieldIdentities: ids });
    assert.deepEqual([...new Set(r.errors.map((e) => `${e.target}:${e.code}`))].sort(), [
      'etgoEmail:INVALID_FORMAT', 'phone:INVALID_FORMAT', 'website:INVALID_FORMAT',
    ]);
    // A bare host is a valid website CELL: the scheme is prepended like the form's inputPrefix.
    assert.equal(validateRow({ website: 'acme.com' }, { fieldIdentities: ids }).valid, true);
    assert.equal(validateRow({ website: 'http://acme.com' }, { fieldIdentities: ids }).valid, false);
  });
  it('accepts valid website/phone and lets a declared format win', () => {
    assert.equal(validateRow({ website: 'https://acme.com', phone: '+34 910 565 400' }, { fieldIdentities: ids }).valid, true);
    const r = validateRow({ website: 'https://acme.com' }, { fieldIdentities: ids, fieldConstraints: { website: { maxLength: 5 } } });
    assert.deepEqual(r.errors.map((e) => e.code), ['MAX_LENGTH']);
  });
  it('without identities nothing is inferred (legacy callers unchanged)', () => {
    assert.equal(validateRow({ website: 'asda' }, {}).valid, true);
  });
});

describe('validateRow — one error per problem (ETP-4557)', () => {
  it('a bad phone on an isPhone target yields exactly one error', () => {
    const r = validateRow({ phone: 'abc' }, { phoneTargets: ['phone'], fieldIdentities: { phone: { type: 'text' } } });
    assert.equal(r.errors.length, 1);
    assert.equal(r.errors[0].target, 'phone');
  });

  it('a spaced phone longer than its declared maxLength raw but valid once normalised passes', () => {
    const opts = { phoneTargets: ['phone'], fieldConstraints: { phone: { maxLength: 15 } } };
    assert.deepEqual(validateRow({ phone: '+34 910 56 54 00' }, opts).errors, []);
    assert.equal(validateRow({ phone: '1234567890123456' }, opts).errors.length, 1);
  });
});

describe('validateRow — import matches form and grid (ETP-4557 item 14)', () => {
  const urlOpts = { fieldIdentities: { site: { type: 'text', column: 'website' } }, fieldConstraints: { site: { maxLength: 60 } } };
  it('measures a url length on the stored value, without the scheme the import prepends', () => {
    // 58-char host: 58 as stored (valid), 66 once "https://" is added (the old, wrong measure).
    const host = `${'a'.repeat(54)}.com`;
    assert.equal(host.length, 58);
    assert.deepEqual(validateRow({ site: host }, urlOpts).errors, []);
    const tooLong = `${'a'.repeat(57)}.com`;
    const r = validateRow({ site: tooLong }, urlOpts);
    assert.deepEqual(r.errors.map((e) => e.code), ['MAX_LENGTH']);
  });
  it('still decides the url format on the prefixed value', () => {
    assert.deepEqual(validateRow({ site: 'asda' }, urlOpts).errors.map((e) => e.code), ['INVALID_FORMAT']);
  });

  const phoneOpts = { fieldIdentities: { 'contact.phone': { type: 'text', column: 'phone' } } };
  it('normalises a phone inferred by name that is not in phoneTargets', () => {
    assert.deepEqual(validateRow({ 'contact.phone': '+34 910 56 54 00' }, phoneOpts).errors, []);
    const r = validateRow({ 'contact.phone': '1234 5678 9012 3456' }, phoneOpts);
    assert.deepEqual(r.errors.map((e) => `${e.code}:${e.max}`), ['MAX_LENGTH:15']);
    assert.equal(validateRow({ 'contact.phone': 'abc' }, phoneOpts).errors.length, 1);
  });
  it('treats an explicit format phone like a phone target', () => {
    const opts = { fieldConstraints: { tel: { format: 'phone' } } };
    assert.deepEqual(validateRow({ tel: '+34 910 56 54 00' }, opts).errors, []);
  });
  it('lets an explicit non-phone format win over the name inference', () => {
    const opts = { ...phoneOpts, fieldConstraints: { 'contact.phone': { format: 'email' } } };
    assert.deepEqual(validateRow({ 'contact.phone': '+34910565400' }, opts).errors.map((e) => e.code), ['INVALID_FORMAT']);
  });
  it('uses the declared maxLength of a phone target, PHONE_MAX_LENGTH only as fallback', () => {
    const opts = { phoneTargets: ['phone'], fieldConstraints: { phone: { maxLength: 12 } } };
    assert.deepEqual(validateRow({ phone: '+34 910 56 54 00' }, opts).errors, []);
    const r = validateRow({ phone: '1234567890123' }, opts);
    assert.deepEqual(r.errors.map((e) => `${e.code}:${e.max}`), ['MAX_LENGTH:12']);
    assert.equal(validateRow({ phone: '1234567890123' }, { phoneTargets: ['phone'] }).errors.length, 0);
  });
  it('reports one error for a phone that is too long and has bad characters', () => {
    assert.equal(validateRow({ phone: 'abcdefghijklmnopq' }, { phoneTargets: ['phone'] }).errors.length, 1);
  });
  it('measures a url cell that carries a scheme on the stored host (the descriptor strips the scheme)', () => {
    const host = `${'a'.repeat(54)}.com`;
    assert.deepEqual(validateRow({ site: `https://${host}` }, urlOpts).errors, []);
    const r = validateRow({ site: `HTTPS://${'a'.repeat(57)}.com` }, urlOpts);
    assert.deepEqual(r.errors.map((e) => e.code), ['MAX_LENGTH']);
  });
  it('words a phone length error with the declared limit, like the form and grid', () => {
    const opts = { phoneTargets: ['phone'], fieldConstraints: { phone: { maxLength: 12 } } };
    const [error] = validateRow({ phone: '1234567890123' }, opts).errors;
    assert.equal(error.message, 'Maximum length is 12 characters');
    const [bad] = validateRow({ phone: 'abc' }, { phoneTargets: ['phone'] }).errors;
    assert.match(bad.message, /digits and the/);
  });
  it('keeps the other declared rules of a phone target (minLength) in import', () => {
    const opts = { phoneTargets: ['phone'], fieldConstraints: { phone: { minLength: 9 } } };
    assert.deepEqual(validateRow({ phone: '12345' }, opts).errors.map((e) => e.code), ['MIN_LENGTH']);
    assert.deepEqual(validateRow({ phone: '+34 910 56 54 00' }, opts).errors, []);
  });
});
