import { CustomerSchema } from '../contracts/fixtures.ts';
import { DeliveryConfigSchema, type DeliveryConfig } from '../contracts/delivery.ts';
import type { RecordStore } from './store.ts';

/**
 * Persisted tenant configuration for provisioned companies, including real (non-fixture)
 * tenants. The customer profile carries timezone, payroll and notification settings; it is
 * read from the tenant-scoped record, never from a bundled scenario fixture.
 */
export interface TenantConfig {
  customer: CustomerSchema;
  delivery?: DeliveryConfig;
  createdAt: string;
  updatedAt: string;
}

const CONFIG_ID = 'customer';

export async function saveTenantConfig(
  store: RecordStore,
  customer: CustomerSchema,
  nowIso: string,
  delivery?: DeliveryConfig,
): Promise<TenantConfig> {
  const parsed = CustomerSchema.parse(customer);
  const existing = await store.get<TenantConfig>('tenant_configs', parsed.orgId, CONFIG_ID);
  const parsedDelivery = delivery
    ? DeliveryConfigSchema.parse(delivery)
    : existing?.delivery
      ? DeliveryConfigSchema.parse(existing.delivery)
      : undefined;
  const config: TenantConfig = {
    customer: parsed,
    ...(parsedDelivery ? { delivery: parsedDelivery } : {}),
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };
  await store.put('tenant_configs', parsed.orgId, CONFIG_ID, config);
  return config;
}

export async function loadTenantConfig(store: RecordStore, orgId: string): Promise<TenantConfig | null> {
  const raw = await store.get<Partial<TenantConfig>>('tenant_configs', orgId, CONFIG_ID);
  if (!raw?.customer) return null;
  const customer = CustomerSchema.parse(raw.customer);
  const delivery = raw.delivery ? DeliveryConfigSchema.parse(raw.delivery) : undefined;
  // Profiles written before a timestamp was stored stay readable; callers never use this
  // fallback for decision logic, only as a passive configuration timestamp.
  const fallback = new Date(0).toISOString();
  return {
    customer,
    ...(delivery ? { delivery } : {}),
    createdAt: raw.createdAt ?? fallback,
    updatedAt: raw.updatedAt ?? raw.createdAt ?? fallback,
  };
}
