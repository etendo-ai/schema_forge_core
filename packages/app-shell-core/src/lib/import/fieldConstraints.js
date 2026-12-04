import { inferFormatConstraints } from '../validation/index.js';

/**
 * ETP-4557 — the per-target validation inputs `validateRow` needs, derived from the import fields
 * of a window's contract. Pure, so the review queue and its tests build them the same way.
 */

/**
 * Declarative `validation` per import target (the `window.import.fields[].validation` emitted by
 * generate-contract, already limited to constraints that apply to the raw cell).
 * @param {Array<{target:string, validation?:object}>} fields import fields.
 * @returns {Object<string, object>} validation object per target.
 */
export function buildFieldConstraints(fields = []) {
  return Object.fromEntries(fields.filter((f) => f.validation).map((f) => [f.target, f.validation]));
}

/**
 * Field identity per import target, for the engine's name-based format inference.
 * @param {Array<{target:string, column?:string, type?:string}>} fields import fields.
 * @returns {Object<string, {column?:string, type?:string}>} identity per target.
 */
export function buildFieldIdentities(fields = []) {
  return Object.fromEntries(fields.map((f) => [f.target, { column: f.column, type: f.type }]));
}

/**
 * Targets whose resolved format is `phone`: the explicit `phoneTargets`, an explicit declared
 * `format: 'phone'`, or a phone inferred from the field name (same compat inference as the form
 * and grid). An explicit declared format always wins over the inference, so a target declared
 * `email` or `url` is never a phone. ETP-4557: every one of them is normalised and measured the
 * same way, whichever way it was recognised.
 * @param {{phoneTargets:string[], emailTargets:string[], fieldConstraints:Object<string,object>, fieldIdentities:Object<string,object>}} inputs
 *   `phoneTargets`: targets declared `isPhone`; `emailTargets`: targets declared `isEmail`;
 *   `fieldConstraints`: declared `validation` per target; `fieldIdentities`: `{ column, type }` per target.
 * @returns {string[]} every target whose resolved format is phone, without duplicates.
 */
export function resolvePhoneTargets({ phoneTargets, emailTargets, fieldConstraints, fieldIdentities }) {
  const phones = new Set(phoneTargets);
  const candidates = new Set([...Object.keys(fieldIdentities), ...Object.keys(fieldConstraints)]);
  for (const target of candidates) {
    if (phones.has(target)) continue;
    const declared = fieldConstraints[target]?.format;
    const fallback = emailTargets.includes(target)
      ? 'email'
      : inferFormatConstraints({ key: target, ...(fieldIdentities[target] ?? {}) })?.format;
    if ((declared ?? (target in fieldIdentities ? fallback : undefined)) === 'phone') phones.add(target);
  }
  return [...phones];
}
