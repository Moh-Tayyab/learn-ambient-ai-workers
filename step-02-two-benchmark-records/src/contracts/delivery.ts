import { z } from 'zod';

/**
 * Outbound delivery configuration for one tenant. Sandbox is the default: notifications stay
 * in the inbox and consequential actions write sandbox receipts. Live mode requires tenant
 * configured HTTPS webhook URLs; payloads are signed with an HMAC secret resolved from the vault.
 */
export const DeliveryConfigSchema = z.object({
  mode: z.enum(['sandbox', 'live']).default('sandbox'),
  notificationWebhookUrl: z.string().url().optional(),
  actionWebhookUrl: z.string().url().optional(),
  secretRef: z.string().min(1).default('OUTBOUND_WEBHOOK_SECRET'),
});
export type DeliveryConfig = z.infer<typeof DeliveryConfigSchema>;

export const DeliveryAttemptSchema = z.object({
  id: z.string().min(1),
  orgId: z.string().min(1),
  kind: z.enum(['notification', 'action']),
  kindDetail: z.enum(['message', 'run_change', 'payment']).optional(),
  dedupeKey: z.string().min(1),
  status: z.enum(['pending', 'delivered', 'failed', 'unknown']),
  attempts: z.number().int().positive(),
  url: z.string().url(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  statusCode: z.number().int().optional(),
  lastError: z.string().optional(),
  notification: z.unknown().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
});
export type DeliveryAttempt = z.infer<typeof DeliveryAttemptSchema>;
