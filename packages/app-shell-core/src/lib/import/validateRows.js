import { isInvalidImportNumber } from './parseImportNumber.js';
import { normalizePhone, PHONE_MAX_LENGTH } from './normalizePhone.js';

import { validateRecord, inferFormatConstraints, describeValidationError, ERROR_CODES } from '../validation/index.js';
import { resolvePhoneTargets } from './fieldConstraints.js';

function isBlank(value) {
  return value == null || String(value).trim() === '';
}

/**
 * English fallbacks for the row-level validation messages. Used verbatim only when the
 * caller injects no `translate` — the same posture `importEngine.js` takes for backend
 * errors. Keys match the genericLabels keys the functional app defines, so an injected
 * `translate` (useUI's `ui`) resolves them to the session language.
 *
 * These messages reach the user directly in the review queue, so leaving them hardcoded
 * in English was a real i18n hole in a product used primarily in Spanish.
 */
const VALIDATION_FALLBACKS = {
  importErrorRequiredGeneric: () => 'Required field is missing.',
  importErrorInvalidEmail: () => 'Not a valid email address.',
  importErrorInvalidPhone: () => 'The phone number can only contain digits and the + ( ) - . characters, up to 15 characters.',
  importErrorNotANumber: (p) => `"${p.value}" is not a valid number. Use 1234.56 or 1,234.56.`,
  // ETP-4557 — same keys the forms and inline grids use for the same engine codes, so a value
  // reads identically in every flow.
  fieldMaxLengthError: (p) => `Maximum length is ${p.maxLength} characters`,
  fieldMinLengthError: (p) => `Minimum length is ${p.minLength} characters`,
  fieldMinValueError: (p) => `Value must be at least ${p.min}`,
  fieldMaxValueError: (p) => `Value must be at most ${p.max}`,
  fieldInvalidValue: () => 'The value is not valid.',
  websiteInsecureUrl: () => 'Enter a valid secure URL.',
  importErrorFkUnmatched: (p) => `"${p.value}" could not be matched to an existing record.`,
};

function message(key, params, translate) {
  const fallback = VALIDATION_FALLBACKS[key](params ?? {});
  if (typeof translate !== 'function') return fallback;
  const translated = translate(key, params);
  return translated && translated !== key ? translated : fallback;
}

const IMPORT_KEY_OVERRIDES = {
  sendModalInvalidEmail: 'importErrorInvalidEmail',
  phoneInvalidChars: 'importErrorInvalidPhone',
};

// Engine error → localized message through the shared mapper (same keys as form and grid).
function constraintMessage(error, translate) {
  const described = describeValidationError(error);
  // Same code, same decision as the form; only the wording of two keys stays import-specific
  // (already translated in every locale and referenced by the review queue's tests).
  const key = IMPORT_KEY_OVERRIDES[described.key] ?? described.key;
  return message(key, described.params, translate);
}

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

// `{ name, validation }` for one import target: inferred base (email target, or the compat
// name inference from `fieldIdentities`) overridden by the declared constraint. A phone's
// length and format are decided by `phoneErrorFor`; its other declared rules still apply.
function importFieldDescriptor(target, { emailTargets, phoneTargets, fieldConstraints, fieldIdentities }) {
  const { required: _required, ...declared } = fieldConstraints[target] ?? {};
  const inferred = target in fieldIdentities
    ? inferFormatConstraints({ key: target, ...fieldIdentities[target] })
    : null;
  const base = emailTargets.includes(target) ? { format: 'email' } : (inferred ?? {});
  const validation = { ...base, ...declared };
  if (phoneTargets.includes(target)) {
    delete validation.maxLength;
    delete validation.format;
  }
  return { name: target, validation };
}

// A website cell is stored WITHOUT its scheme (the Contacts descriptor strips `http(s)://`, like
// the form's `inputPrefix` chip), so length is measured on that bare host, with or without a
// scheme in the cell. The engine `url` rule decides the FORMAT on a value with a scheme, so a
// bare cell gets one prepended for that check only. Returns the format-only field, the value to
// check it on and the stored-length entry (null when there is no length rule).
function splitUrlRules(field, cell) {
  const { maxLength, minLength, ...formatRules } = field.validation;
  const { allowedSchemes } = formatRules;
  const typed = String(cell).trim();
  const lengthRules = Object.fromEntries(Object.entries({ maxLength, minLength }).filter(([, v]) => v !== undefined));
  return {
    formatField: { name: field.name, validation: formatRules },
    formatValue: SCHEME_RE.test(typed) ? cell : `${allowedSchemes?.[0] ?? 'https'}://${typed}`,
    lengthField: Object.keys(lengthRules).length ? { name: field.name, validation: lengthRules } : null,
    stored: typed.replace(/^https?:\/\//i, ''),
  };
}

/**
 * Email format and any declared per-target `validation` (maxLength, minimum, ...) decided by the
 * shared declarative engine (never a flow-local regex), with the compat name inference from
 * `fieldIdentities` like the form and grid adapter. Phone-format targets get their length and
 * format from `phoneErrorFor` (one error on the normalised value); empty values are valid.
 */
function collectConstraintErrors(row, { emailTargets, phoneTargets, fieldConstraints, fieldIdentities, translate }) {
  const targets = new Set([...emailTargets, ...Object.keys(fieldConstraints), ...Object.keys(fieldIdentities)]);
  const inputs = { emailTargets, phoneTargets, fieldConstraints, fieldIdentities };
  const formatFields = [];
  const lengthFields = [];
  const values = { ...row };
  const storedValues = {};
  for (const target of targets) {
    const field = importFieldDescriptor(target, inputs);
    if (phoneTargets.includes(target) && !isBlank(row[target])) values[target] = normalizePhone(row[target]);
    if (field.validation.format !== 'url' || isBlank(row[target])) {
      formatFields.push(field);
      continue;
    }
    const split = splitUrlRules(field, row[target]);
    formatFields.push(split.formatField);
    values[target] = split.formatValue;
    storedValues[target] = split.stored;
    if (split.lengthField) lengthFields.push(split.lengthField);
  }
  const formatErrors = validateRecord({ fields: formatFields, values, operation: 'update' }).errors;
  const lengthErrors = lengthFields.length
    ? validateRecord({ fields: lengthFields, values: storedValues, operation: 'update' }).errors
    : {};
  return [...targets].flatMap((target) => [...(formatErrors[target] ?? []), ...(lengthErrors[target] ?? [])]
    .map((error) => ({ target, code: error.code, message: constraintMessage(error, translate) })));
}

/**
 * Phone cell error carrying the same engine code the form and grid report, decided on the
 * normalised (= stored) value: longer than the target's declared `maxLength` (`PHONE_MAX_LENGTH`
 * only when none is declared) -> MAX_LENGTH, otherwise the engine `phone` format failing ->
 * INVALID_FORMAT/phone. Null when valid or empty.
 */
function phoneErrorFor(target, value, declaredMaxLength, translate) {
  const stored = normalizePhone(value);
  if (stored == null || String(stored) === '') return null;
  const max = Number.isFinite(declaredMaxLength) ? declaredMaxLength : PHONE_MAX_LENGTH;
  let detail = null;
  if (String(stored).length > max) {
    detail = { code: ERROR_CODES.MAX_LENGTH, max };
  } else {
    const { errors } = validateRecord({
      fields: [{ name: target, validation: { format: 'phone' } }],
      values: { [target]: String(stored) },
      operation: 'update',
    });
    if ((errors[target] ?? []).length) detail = { code: ERROR_CODES.INVALID_FORMAT, format: 'phone' };
  }
  if (!detail) return null;
  // Same wording per code as the form and grid: a length error names the target's own limit.
  const text = detail.code === ERROR_CODES.MAX_LENGTH
    ? constraintMessage(detail, translate)
    : message('importErrorInvalidPhone', {}, translate);
  return { target, ...detail, message: text };
}

/**
 * Validate a single row against a window's required fields, email-format
 * fields, numeric fields, and already-resolved foreign-key columns. Pure and
 * single-row so the same function powers both the bulk pre-send pass and the
 * review queue's inline "re-validate after edit" action.
 *
 * `numericTargets` exists so a malformed amount is caught HERE, in the review queue,
 * instead of at operation-build time: a price cell reading "abc" used to sit in the
 * Correctas tab until the user confirmed the import, and only then failed the row.
 * A blank numeric cell is valid — see `parseImportNumber`.
 */
export function validateRow(row, {
  requiredTargets = [],
  emailTargets = [],
  numericTargets = [],
  phoneTargets = [],
  fieldConstraints = {},
  fieldIdentities = {},
  fkTargets = [],
  fkResolutions = new Map(),
  extraErrors = [],
  translate,
} = {}) {
  const errors = [];

  for (const target of requiredTargets) {
    if (isBlank(row[target])) {
      errors.push({ target, message: message('importErrorRequiredGeneric', {}, translate) });
    }
  }

  const allPhoneTargets = resolvePhoneTargets({ phoneTargets, emailTargets, fieldConstraints, fieldIdentities });
  errors.push(...collectConstraintErrors(row, { emailTargets, phoneTargets: allPhoneTargets, fieldConstraints, fieldIdentities, translate }));

  for (const target of allPhoneTargets) {
    const phoneError = phoneErrorFor(target, row[target], fieldConstraints[target]?.maxLength, translate);
    if (phoneError) errors.push(phoneError);
  }

  for (const target of numericTargets) {
    const value = row[target];
    if (isInvalidImportNumber(value)) {
      errors.push({ target, message: message('importErrorNotANumber', { value }, translate) });
    }
  }

  for (const target of fkTargets) {
    const value = row[target];
    if (isBlank(value)) continue;
    const resolution = fkResolutions.get(target)?.get(String(value).trim());
    if (!resolution || resolution.status !== 'auto-resolved') {
      // `candidates` (present, possibly empty) is what lets the review queue offer a
      // pick-a-value selector instead of a bare retype-and-hope text field.
      errors.push({
        target,
        message: message('importErrorFkUnmatched', { value }, translate),
        candidates: resolution?.candidates ?? [],
      });
    }
  }

  // Descriptor-supplied errors (AD-coded columns, cross-field rules) come last, so the
  // generic problems a user can fix without domain knowledge are listed first.
  errors.push(...extraErrors);

  return { valid: errors.length === 0, errors };
}

export function validateRows(rows, opts) {
  return rows.map((row) => ({ row, ...validateRow(row, opts) }));
}
