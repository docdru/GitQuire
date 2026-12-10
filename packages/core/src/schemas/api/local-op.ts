import type { StandardSchemaV1 } from '@standard-schema/spec';
import { z } from 'zod';

export const LocalOpAuthHostRequestSchema = z
  .object({
    host: z.string().min(1).optional(),
  })
  .loose() satisfies StandardSchemaV1;
export type LocalOpAuthHostRequest = z.infer<typeof LocalOpAuthHostRequestSchema>;

export const LocalOpEmbeddingsSetKeyRequestSchema = z
  .object({
    key: z.string().min(1),
  })
  .loose() satisfies StandardSchemaV1;
export type LocalOpEmbeddingsSetKeyRequest = z.infer<typeof LocalOpEmbeddingsSetKeyRequestSchema>;

export const LocalOpEmbeddingsMutationSuccessSchema = z
  .object({
    keyPresent: z.boolean(),
  })
  .loose() satisfies StandardSchemaV1;
export type LocalOpEmbeddingsMutationSuccess = z.infer<
  typeof LocalOpEmbeddingsMutationSuccessSchema
>;

export const EmbeddingsKeyStoreErrorSchema = z.enum(['lock_timeout', 'file_access', 'timeout']);

export const EmbeddingsTestFailureReasonSchema = z.enum([
  'no_key',
  'credential_store',
  'invalid_endpoint',
  'rate_limit',
  'timeout',
  'http_error',
  'network',
  'dims_mismatch',
  'malformed_response',
]) satisfies StandardSchemaV1;
export type EmbeddingsTestFailureReason = z.infer<typeof EmbeddingsTestFailureReasonSchema>;

export const LocalOpEmbeddingsTestResponseSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      endpoint: z.string().min(1),
      model: z.string().min(1),
      dimensions: z.number().int().positive(),
    })
    .loose(),
  z
    .object({
      ok: z.literal(false),
      endpoint: z.string().min(1),
      model: z.string().min(1),
      reason: EmbeddingsTestFailureReasonSchema,
      keyStoreError: EmbeddingsKeyStoreErrorSchema.optional().catch(undefined),
      status: z.number().int().optional(),
    })
    .loose(),
]) satisfies StandardSchemaV1;
export type LocalOpEmbeddingsTestResponse = z.infer<typeof LocalOpEmbeddingsTestResponseSchema>;

export const LocalOpAuthSetIdentityRequestSchema = z
  .object({
    name: z.string().refine((s) => s.trim().length > 0, { message: 'name must be non-empty' }),
    email: z.string().refine((s) => s.trim().length > 0, { message: 'email must be non-empty' }),
  })
  .loose() satisfies StandardSchemaV1;
export type LocalOpAuthSetIdentityRequest = z.infer<typeof LocalOpAuthSetIdentityRequestSchema>;

export const LocalOpAuthStatusSuccessSchema = z
  .object({
    authenticated: z.boolean(),
  })
  .loose() satisfies StandardSchemaV1;
export type LocalOpAuthStatusSuccess = z.infer<typeof LocalOpAuthStatusSuccessSchema>;

export const LocalOpAuthCancelRequestSchema = z
  .object({
    channel: z.enum(['login', 'gh-login']).default('login'),
  })
  .loose() satisfies StandardSchemaV1;
export type LocalOpAuthCancelRequest = z.infer<typeof LocalOpAuthCancelRequestSchema>;

export const LocalOpAuthEmptySuccessSchema = z.object({}).loose() satisfies StandardSchemaV1;
export type LocalOpAuthEmptySuccess = z.infer<typeof LocalOpAuthEmptySuccessSchema>;
