/**
 * Alert delivery with retry and preferred-platform failover for KuruthiThozhan.
 *
 * Responsibilities (design "Alert / Broadcast Service" — delivery; and
 * "Multi-Platform Support"):
 *  - Deliver a rendered {@link OutboundMessage} to a donor over their preferred
 *    messaging platform, retrying up to {@link MAX_ATTEMPTS} times within a
 *    {@link RETRY_WINDOW_MS} budget when the platform is unreachable, and — if
 *    still unsuccessful — failing over to the donor's *next* preferred platform
 *    (Req 7.7).
 *  - Choose the platform order using the same identity-routing rule the rest of
 *    the system uses: the platform the donor most recently designated as
 *    preferred, then the platform they most recently interacted on, then any
 *    other linked platform (Req 7.4, 7.5; consistent with
 *    {@link selectRoutingPlatform} in `identity.ts`).
 *
 * This module is impure only in that it awaits an injected adapter `send` and an
 * injected delay/clock; all sequencing logic is otherwise deterministic and
 * unit-testable. Dependencies are injected via {@link DeliveryDeps} so tests can
 * supply fake adapters and a virtual clock and therefore never wait real time.
 */

import type {
  DeliveryResult,
  OutboundMessage,
  PlatformAdapter,
} from '../adapters/port.js';
import type { DonorProfile, PlatformAccount } from '../domain/entities.js';
import type { Platform } from '../domain/types.js';

/**
 * Maximum number of delivery attempts on a single platform before failing over
 * to the donor's next preferred platform (Req 7.7).
 */
export const MAX_ATTEMPTS = 3;

/**
 * Time budget, in milliseconds, within which the {@link MAX_ATTEMPTS} attempts
 * on a single platform are made (Req 7.7 — "up to 3 times over 60 seconds").
 * Once this budget is exhausted no further retries are made on that platform
 * even if fewer than {@link MAX_ATTEMPTS} attempts have occurred.
 */
export const RETRY_WINDOW_MS = 60_000;

/**
 * Injectable side-effect dependencies for {@link deliverWithRetry}.
 *
 * Keeping these injectable lets tests substitute fake adapters and a virtual
 * clock/delay so retry and failover behaviour is verified without waiting the
 * real 60-second budget.
 */
export interface DeliveryDeps {
  /**
   * Lookup of the {@link PlatformAdapter} to use for each platform. A platform
   * with no adapter is treated as unreachable and triggers failover.
   */
  readonly adapters: ReadonlyMap<Platform, PlatformAdapter>;
  /**
   * Sleep helper used between retry attempts. Defaults to a real
   * `setTimeout`-based delay; tests inject a virtual one that advances
   * {@link DeliveryDeps.now}.
   */
  readonly delay?: (ms: number) => Promise<void>;
  /**
   * Monotonic millisecond clock used to enforce the {@link RETRY_WINDOW_MS}
   * budget. Defaults to {@link Date.now}.
   */
  readonly now?: () => number;
}

/**
 * Outcome of {@link deliverWithRetry}. Extends the platform-level
 * {@link DeliveryResult} with the cross-platform context the caller needs:
 * whether a failover to a non-primary platform occurred and the full ordered
 * list of platforms that were attempted (Req 7.7).
 */
export interface RetryDeliveryResult extends DeliveryResult {
  /**
   * `true` when delivery was attempted on more than the donor's primary
   * (first-choice) platform — i.e. at least one failover happened (Req 7.7).
   */
  readonly failedOver: boolean;
  /** The platforms attempted, in the order they were tried. */
  readonly platformsAttempted: readonly Platform[];
}

/** Default real-time delay used when none is injected. */
function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Builds the ordered list of platforms to attempt for a donor, following the
 * identity-routing rule and extending it for failover (Req 7.4, 7.5, 7.7):
 *  1. the donor's most recently designated preferred platform;
 *  2. then the platform they most recently interacted on;
 *  3. then every other platform the donor has a linked account on, in account
 *     order.
 *
 * Only platforms the donor actually has a {@link PlatformAccount} for are
 * included (we cannot deliver where there is no recipient id), and each
 * platform appears at most once.
 */
function routingOrder(
  donor: DonorProfile,
  accounts: readonly PlatformAccount[],
): Platform[] {
  const linked = new Set(accounts.map((a) => a.platform));
  const ordered: Platform[] = [];
  const consider = (platform: Platform | undefined): void => {
    if (platform !== undefined && linked.has(platform) && !ordered.includes(platform)) {
      ordered.push(platform);
    }
  };
  consider(donor.preferredPlatform);
  consider(donor.lastInteractedPlatform);
  for (const account of accounts) {
    consider(account.platform);
  }
  return ordered;
}

/**
 * Attempts delivery on a single platform, retrying up to {@link MAX_ATTEMPTS}
 * times within the {@link RETRY_WINDOW_MS} budget. Returns as soon as an attempt
 * succeeds, or after the attempt/time budget is exhausted. The returned
 * `attempts` count reflects the number of sends made on this platform.
 */
async function attemptOnPlatform(
  platform: Platform,
  recipient: string,
  message: OutboundMessage,
  deps: Required<Pick<DeliveryDeps, 'delay' | 'now'>> & Pick<DeliveryDeps, 'adapters'>,
): Promise<DeliveryResult> {
  const adapter = deps.adapters.get(platform);
  if (adapter === undefined) {
    return {
      ok: false,
      platform,
      recipient,
      error: `no adapter registered for platform ${platform}`,
      attempts: 0,
    };
  }

  const payload = adapter.render(message);
  const start = deps.now();
  let attempts = 0;
  let last: DeliveryResult = {
    ok: false,
    platform,
    recipient,
    error: 'no delivery attempt made',
    attempts: 0,
  };

  while (attempts < MAX_ATTEMPTS) {
    attempts += 1;
    const result = await adapter.send(recipient, payload);
    last = { ...result, attempts };
    if (result.ok) {
      return last;
    }
    if (result.permanent === true) {
      break;
    }
    if (attempts >= MAX_ATTEMPTS) {
      break;
    }
    const elapsed = deps.now() - start;
    if (elapsed >= RETRY_WINDOW_MS) {
      break;
    }
    const remaining = RETRY_WINDOW_MS - elapsed;
    const waitMs =
      typeof result.retryAfterSec === 'number' &&
      Number.isFinite(result.retryAfterSec) &&
      result.retryAfterSec > 0
        ? Math.min(result.retryAfterSec * 1000, remaining)
        : Math.min(RETRY_WINDOW_MS / MAX_ATTEMPTS, remaining);
    await deps.delay(waitMs);
  }

  return last;
}

/**
 * Delivers `message` to `donor`, retrying and failing over across the donor's
 * platforms per Req 7.7.
 *
 * For each platform in the donor's routing order (preferred → last-interacted →
 * other linked platforms), up to {@link MAX_ATTEMPTS} delivery attempts are made
 * within the {@link RETRY_WINDOW_MS} budget. On the first successful attempt the
 * function returns immediately. If every attempt on a platform fails, delivery
 * fails over to the next platform in the order. If all platforms are exhausted,
 * the last failing {@link DeliveryResult} is returned.
 *
 * @param message  The platform-agnostic message to deliver (rendered per
 *   platform by that platform's adapter).
 * @param donor    The unified donor profile, used for preferred/last-interacted
 *   routing (Req 7.4, 7.5).
 * @param accounts The donor's linked platform accounts; provides both the
 *   candidate platforms for failover and the recipient id on each platform.
 *   Must be non-empty — a matched donor always has at least one linked account.
 * @param deps     Injected adapters, delay, and clock.
 * @returns A {@link RetryDeliveryResult} capturing success, the platform used,
 *   the attempt count, and whether a failover occurred.
 * @throws if `accounts` is empty (there is no platform to deliver to).
 */
export async function deliverWithRetry(
  message: OutboundMessage,
  donor: DonorProfile,
  accounts: readonly PlatformAccount[],
  deps: DeliveryDeps,
): Promise<RetryDeliveryResult> {
  const order = routingOrder(donor, accounts);
  if (order.length === 0) {
    throw new Error('donor has no linked platform accounts to deliver to');
  }

  const recipientByPlatform = new Map<Platform, string>(
    accounts.map((a) => [a.platform, a.platformId]),
  );
  const resolvedDeps = {
    adapters: deps.adapters,
    delay: deps.delay ?? defaultDelay,
    now: deps.now ?? Date.now,
  };

  const attempted: Platform[] = [];
  let last: DeliveryResult | undefined;

  for (const platform of order) {
    const recipient = recipientByPlatform.get(platform);
    if (recipient === undefined) {
      continue;
    }
    if (!resolvedDeps.adapters.has(platform)) {
      last = {
        ok: false,
        platform,
        recipient,
        error: `no adapter registered for platform ${platform}`,
        attempts: 0,
      };
      continue;
    }
    attempted.push(platform);
    const result = await attemptOnPlatform(platform, recipient, message, resolvedDeps);
    last = result;
    if (result.ok) {
      return {
        ...result,
        failedOver: attempted.length > 1,
        platformsAttempted: [...attempted],
      };
    }
  }

  // Exhausted every platform without success; surface the last failure.
  // `last` is always defined here because `order` is non-empty and every
  // platform in it has a recipient (it was built from `accounts`).
  const finalResult: DeliveryResult = last ?? {
    ok: false,
    platform: order[0] as Platform,
    recipient: recipientByPlatform.get(order[0] as Platform) ?? '',
    error: 'delivery failed',
    attempts: 0,
  };

  return {
    ...finalResult,
    failedOver: attempted.length > 1,
    platformsAttempted: [...attempted],
  };
}
