/**
 * Blood-type parsing and canonicalization for KuruthiThozhan (pure domain core).
 *
 * Donors enter their blood type as free text during registration (Req 1.3),
 * so the system must tolerantly map human input onto one of the eight canonical
 * {@link BloodType} values while rejecting anything that does not denote a real
 * type. These functions are deterministic and side-effect free.
 *
 * Parsing is:
 * - case-insensitive — `"a+"`, `"A+"`, and `"A_POS"` all parse to `A_POS`;
 * - whitespace/underscore tolerant — surrounding and internal spaces and the
 *   canonical `_` separator are ignored (`" a + "`, `"ab POS"`, `"A_POS"`);
 * - Rh-notation tolerant — the Rh factor may be written as `+`/`-`,
 *   `POS`/`NEG`, or `POSITIVE`/`NEGATIVE`.
 *
 * {@link renderBloodType} produces the canonical human display form (e.g.
 * `A_POS` → `"A+"`). The pair satisfies the round-trip identity
 * `parseBloodType(renderBloodType(x)) === x` for every {@link BloodType}
 * (Property 1).
 */

import { BLOOD_TYPES, type BloodType } from './types.js';

/** ABO group prefixes, ordered longest-first so `AB` is matched before `A`. */
const ABO_GROUPS = ['AB', 'A', 'B', 'O'] as const;

/** Accepted spellings of the Rh-positive factor (after normalization). */
const RH_POSITIVE = new Set(['+', 'POS', 'POSITIVE']);

/** Accepted spellings of the Rh-negative factor (after normalization). */
const RH_NEGATIVE = new Set(['-', 'NEG', 'NEGATIVE']);

/**
 * Parse free-text donor input into a canonical {@link BloodType} (Req 1.3).
 *
 * Accepts the eight standard types written in arbitrary letter casing, with
 * surrounding or internal whitespace, with the canonical `_` separator, and
 * with the Rh factor expressed as `+`/`-`, `POS`/`NEG`, or
 * `POSITIVE`/`NEGATIVE`. Any string that does not denote one of the eight
 * standard types is rejected.
 *
 * @param raw - the donor-supplied blood-type text
 * @returns the canonical {@link BloodType}, or `null` if the input is not a
 *   valid blood type
 */
export function parseBloodType(raw: string): BloodType | null {
  if (typeof raw !== 'string') {
    return null;
  }

  // Normalize: uppercase and strip all whitespace and underscores so that
  // "a+", " A + ", "ab POS", and "A_POS" collapse to comparable tokens.
  const normalized = raw.toUpperCase().replace(/[\s_]+/g, '');
  if (normalized.length === 0) {
    return null;
  }

  // Identify the ABO group from the start of the token (longest match first).
  const abo = ABO_GROUPS.find((group) => normalized.startsWith(group));
  if (abo === undefined) {
    return null;
  }

  // The remainder must denote the Rh factor.
  const rhPart = normalized.slice(abo.length);
  let rh: 'POS' | 'NEG';
  if (RH_POSITIVE.has(rhPart)) {
    rh = 'POS';
  } else if (RH_NEGATIVE.has(rhPart)) {
    rh = 'NEG';
  } else {
    return null;
  }

  const candidate = `${abo}_${rh}` as BloodType;
  return BLOOD_TYPES.includes(candidate) ? candidate : null;
}

/**
 * Render a canonical {@link BloodType} as its standard human display form
 * (e.g. `A_POS` → `"A+"`, `O_NEG` → `"O-"`).
 *
 * @param bt - the canonical blood type
 * @returns the standard display string
 */
export function renderBloodType(bt: BloodType): string {
  const lastUnderscore = bt.lastIndexOf('_');
  const abo = bt.slice(0, lastUnderscore);
  const rh = bt.slice(lastUnderscore + 1) === 'POS' ? '+' : '-';
  return `${abo}${rh}`;
}
