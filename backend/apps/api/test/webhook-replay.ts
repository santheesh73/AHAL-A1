// Shared by the S01 replay tests: load a constructed fixture, sign and deliver it.
import { readFileSync } from 'node:fs';

import { sign } from '@octokit/webhooks-methods';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

import { WEBHOOK_SECRET } from './helpers.js';

export const HEAD_1 = 'a'.repeat(40);
export const HEAD_2 = 'b'.repeat(40);
export const BASE = 'c'.repeat(40);
export const REPO_ID = 'repo_0000017HWD'; // repoIdOf(1296269)

type Json = Record<string, unknown>;

export function fixture(name: string): Json {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/webhooks/${name}.json`, import.meta.url), 'utf8'),
  ) as Json;
}

/** A `pull_request.synchronize` for `head` sent at `updatedAt` (the field the supersede compare-and-set reads). */
export function synchronize(head: string, updatedAt: string): Json {
  const p = fixture('pull_request.synchronize');
  const pr = p.pull_request as Json;
  return {
    ...p,
    after: head,
    pull_request: { ...pr, updated_at: updatedAt, head: { ...(pr.head as Json), sha: head } },
  };
}

let seq = 0;
export const newDeliveryId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

export async function deliver(
  app: FastifyInstance,
  event: string,
  payload: object,
  deliveryId = newDeliveryId(),
): Promise<LightMyRequestResponse> {
  const body = JSON.stringify(payload);
  return app.inject({
    method: 'POST',
    url: '/webhooks/github',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': await sign(WEBHOOK_SECRET, body),
    },
    payload: body,
  });
}
