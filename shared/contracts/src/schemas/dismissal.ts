// Contract.md §11 E12/E13 dismissals.
import { z } from 'zod';

import {
  DismissalIdSchema,
  issue,
  ItemIdSchema,
  PredictionIdSchema,
  TimestampSchema,
} from './common.js';
import { DismissalReasonSchema } from './enums.js';

export const DISMISSAL_UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

export const DismissalNoteSchema = z.string().min(1).max(500);

export const CreateDismissalRequestSchema = z
  .strictObject({
    reason: DismissalReasonSchema,
    /** Required only if reason = other; 1–500 chars. */
    note: DismissalNoteSchema.optional(),
  })
  .superRefine((r, ctx) => {
    if (r.reason === 'other' && r.note === undefined)
      issue(ctx, 'note is required when reason is other', ['note']);
  })
  .meta({ id: 'CreateDismissalRequest' });
export type CreateDismissalRequest = z.infer<typeof CreateDismissalRequestSchema>;

export const DismissalSchema = z
  .strictObject({
    id: DismissalIdSchema,
    predictionId: PredictionIdSchema,
    itemId: ItemIdSchema,
    reason: DismissalReasonSchema,
    note: DismissalNoteSchema.nullable(),
    createdAt: TimestampSchema,
    undoableUntil: TimestampSchema,
  })
  .superRefine((d, ctx) => {
    if (Date.parse(d.undoableUntil) - Date.parse(d.createdAt) !== DISMISSAL_UNDO_WINDOW_MS)
      issue(ctx, 'undoableUntil must be createdAt + 24 h', ['undoableUntil']);
    if (d.reason === 'other' && d.note === null)
      issue(ctx, 'note is required when reason is other', ['note']);
  })
  .meta({ id: 'Dismissal' });
export type Dismissal = z.infer<typeof DismissalSchema>;
