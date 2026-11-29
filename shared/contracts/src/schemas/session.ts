// Contract.md §4.2 User, Installation; §7 E04 GET /me.
import { z } from 'zod';

import {
  HttpsUrlSchema,
  InstallationIdSchema,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  UserIdSchema,
} from './common.js';

export const UserSchema = z
  .strictObject({
    id: UserIdSchema,
    githubLogin: NonEmptyStringSchema,
    name: z.string().nullable(),
    avatarUrl: HttpsUrlSchema,
  })
  .meta({ id: 'User' });
export type User = z.infer<typeof UserSchema>;

export const InstallationSchema = z
  .strictObject({
    id: InstallationIdSchema,
    accountLogin: NonEmptyStringSchema,
    accountType: z.enum(['organization', 'user']),
    repoCount: NonNegativeIntSchema,
  })
  .meta({ id: 'Installation' });
export type Installation = z.infer<typeof InstallationSchema>;

export const MeResponseSchema = z
  .strictObject({
    user: UserSchema,
    installations: z.array(InstallationSchema),
    csrfToken: z.string().min(16),
  })
  .meta({ id: 'MeResponse', description: 'E04 — current user, installations and CSRF token.' });
export type MeResponse = z.infer<typeof MeResponseSchema>;
