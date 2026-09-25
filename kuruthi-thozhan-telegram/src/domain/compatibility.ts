/**
 * Blood-type compatibility logic for KuruthiThozhan (pure domain core).
 *
 * Implements the standard ABO/Rh red-blood-cell donor→recipient compatibility
 * matrix (Req 10.1). These functions are deterministic and side-effect free.
 *
 * The matrix is the canonical source defined in the design document. Rather
 * than encoding all 64 cells by hand, it is derived from the equivalent
 * decomposition: a donor is compatible with a recipient iff
 *
 *   (donor.ABO antigens ⊆ recipient.ABO antigens) AND
 *   (donor.Rh = negative OR recipient.Rh = positive)
 *
 * That is, O is the universal ABO donor, AB is the universal ABO recipient,
 * Rh- donates to both polarities, and Rh+ donates only to Rh+.
 *
 * - {@link isCompatible} tests a single donor→recipient pair.
 * - {@link compatibleDonorTypes} returns every donor type that can donate to a
 *   given recipient type.
 */

import { BLOOD_TYPES, type BloodType } from './types.js';

/** ABO group component of a blood type. */
type ABO = 'O' | 'A' | 'B' | 'AB';

/** Rh component of a blood type. */
type Rh = 'POS' | 'NEG';

/** Decompose a canonical {@link BloodType} into its ABO and Rh components. */
function decompose(type: BloodType): { abo: ABO; rh: Rh } {
  const lastUnderscore = type.lastIndexOf('_');
  const abo = type.slice(0, lastUnderscore) as ABO;
  const rh = type.slice(lastUnderscore + 1) as Rh;
  return { abo, rh };
}

/**
 * The A/B antigens carried by an ABO group. ABO compatibility holds when the
 * donor's antigens are a subset of the recipient's antigens.
 */
const ANTIGENS: Record<ABO, ReadonlySet<'A' | 'B'>> = {
  O: new Set(),
  A: new Set(['A']),
  B: new Set(['B']),
  AB: new Set(['A', 'B']),
};

/** Whether `donorAntigens` is a subset of `recipientAntigens`. */
function isSubset(
  donorAntigens: ReadonlySet<'A' | 'B'>,
  recipientAntigens: ReadonlySet<'A' | 'B'>,
): boolean {
  for (const antigen of donorAntigens) {
    if (!recipientAntigens.has(antigen)) {
      return false;
    }
  }
  return true;
}

/**
 * Whether a donor of `donorType` can donate red cells to a recipient of
 * `recipientType` under the standard ABO/Rh matrix (Req 10.1).
 *
 * @param donorType - the donor's canonical blood type
 * @param recipientType - the requested (recipient) canonical blood type
 * @returns `true` iff the donation is compatible
 */
export function isCompatible(
  donorType: BloodType,
  recipientType: BloodType,
): boolean {
  const donor = decompose(donorType);
  const recipient = decompose(recipientType);

  const aboOk = isSubset(ANTIGENS[donor.abo], ANTIGENS[recipient.abo]);
  const rhOk = donor.rh === 'NEG' || recipient.rh === 'POS';

  return aboOk && rhOk;
}

/**
 * Every donor blood type that can donate to a recipient of `requested`
 * (Req 10.1). For example, the set for an `O_NEG` recipient contains only
 * `O_NEG`, while the set for an `AB_POS` recipient contains all eight types.
 *
 * @param requested - the requested (recipient) canonical blood type
 * @returns the set of compatible donor blood types
 */
export function compatibleDonorTypes(requested: BloodType): Set<BloodType> {
  return new Set(
    BLOOD_TYPES.filter((donorType) => isCompatible(donorType, requested)),
  );
}
