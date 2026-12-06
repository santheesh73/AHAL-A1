// Redelivery of failed webhook deliveries (B6, ADR 0016). GitHub does not redeliver a failed delivery by itself; S01
// answers 503 when the queue is down, so without this sweep that event would be lost (an `installation.created` lost
// this way leaves the tenant unregistered). The sweep lists the App's recent deliveries and asks GitHub to redeliver
// each event whose every attempt failed with a server-side error. A redelivery keeps its delivery GUID, so S01's
// dedupe treats a redelivery that was already processed as a duplicate.
import type { GitHubAppClient } from './client.js';

/** One entry of `GET /app/hook/deliveries`. */
export interface HookDelivery {
  id: number;
  guid: string;
  delivered_at: string;
  redelivery: boolean;
  /** HTTP status AHAL answered; 0 when GitHub got no answer (timeout, connection refused). */
  status_code: number;
  event: string;
}

export interface RedeliveryPolicy {
  /** Epoch ms. */
  now: number;
  /** Only events whose first attempt is this recent (GitHub keeps deliveries for 3 days). */
  lookbackMs: number;
  /** An event is not redelivered again after this many attempts. */
  maxAttempts: number;
}

export const DEFAULT_REDELIVERY: Omit<RedeliveryPolicy, 'now'> = {
  lookbackMs: 6 * 3600_000,
  maxAttempts: 5,
};

/** Answers worth redelivering: no answer, or a server-side failure. A 4xx (bad signature or payload) is final. */
const retryable = (status: number) => status === 0 || status >= 500;

/**
 * The delivery IDs to redeliver, one per event (GUID): every attempt failed, the latest failure is retryable, fewer
 * than `maxAttempts` attempts were made, and the event is within the lookback. Pure; `deliveries` in any order.
 */
export function pickRedeliveries(
  deliveries: readonly HookDelivery[],
  policy: RedeliveryPolicy,
): number[] {
  const byGuid = new Map<string, HookDelivery[]>();
  for (const d of deliveries) {
    const list = byGuid.get(d.guid) ?? [];
    list.push(d);
    byGuid.set(d.guid, list);
  }
  const picked: number[] = [];
  for (const attempts of byGuid.values()) {
    attempts.sort((a, b) => Date.parse(a.delivered_at) - Date.parse(b.delivered_at) || a.id - b.id);
    const first = attempts[0]!;
    const last = attempts.at(-1)!;
    if (policy.now - Date.parse(first.delivered_at) > policy.lookbackMs) continue;
    if (attempts.some((a) => a.status_code >= 200 && a.status_code < 300)) continue;
    if (!retryable(last.status_code) || attempts.length >= policy.maxAttempts) continue;
    picked.push(last.id);
  }
  return picked.sort((a, b) => a - b);
}

/** Deliveries listed per sweep at most (pages of 100, newest first). */
const MAX_PAGES = 20;

/**
 * Lists the App's deliveries back to the lookback (plus one lookback more, so earlier attempts of an event are seen)
 * and redelivers the failed ones. Returns the delivery IDs it asked GitHub to redeliver.
 */
export async function redeliverFailed(
  client: Pick<GitHubAppClient, 'appPage' | 'appRequest'>,
  policy: RedeliveryPolicy,
): Promise<number[]> {
  const seen: HookDelivery[] = [];
  let path: string | null = '/app/hook/deliveries?per_page=100';
  for (let page = 0; path && page < MAX_PAGES; page++) {
    const r: { body: HookDelivery[]; next: string | null } =
      await client.appPage<HookDelivery[]>(path);
    seen.push(...r.body);
    const oldest = r.body.at(-1);
    if (!oldest || policy.now - Date.parse(oldest.delivered_at) > 2 * policy.lookbackMs) break;
    path = r.next;
  }
  const ids = pickRedeliveries(seen, policy);
  for (const id of ids) await client.appRequest('POST', `/app/hook/deliveries/${id}/attempts`);
  return ids;
}
