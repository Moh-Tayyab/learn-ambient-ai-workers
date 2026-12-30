import { ProviderPolicySchema, RouteSchema, type ProviderId, type ProviderPolicy, type Route } from '../contracts/models.ts';
import type { RecordStore } from '../records/store.ts';

export function defaultPolicy(orgId: string, nowIso: string): ProviderPolicy {
  return ProviderPolicySchema.parse({
    orgId,
    prohibitedProviders: [],
    allowedProviders: null,
    allowedModels: null,
    updatedAt: nowIso,
    updatedBy: 'system',
  });
}

export async function getProviderPolicy(store: RecordStore, orgId: string, nowIso: string): Promise<ProviderPolicy> {
  const stored = await store.get<ProviderPolicy>('provider_policies', orgId, orgId);
  return stored ? ProviderPolicySchema.parse(stored) : defaultPolicy(orgId, nowIso);
}

export async function setProviderPolicy(
  store: RecordStore,
  orgId: string,
  input: {
    prohibitedProviders?: ProviderId[];
    allowedProviders?: ProviderId[] | null;
    allowedModels?: string[] | null;
  },
  actorId: string,
  nowIso: string,
): Promise<ProviderPolicy> {
  const existing = await getProviderPolicy(store, orgId, nowIso);
  const policy = ProviderPolicySchema.parse({
    ...existing,
    prohibitedProviders: input.prohibitedProviders ?? existing.prohibitedProviders,
    allowedProviders: input.allowedProviders === undefined ? existing.allowedProviders : input.allowedProviders,
    allowedModels: input.allowedModels === undefined ? existing.allowedModels : input.allowedModels,
    updatedAt: nowIso,
    updatedBy: actorId,
  });
  await store.put('provider_policies', orgId, orgId, policy);
  return policy;
}

export async function getRoute(store: RecordStore, orgId: string, dutyId: string): Promise<Route | null> {
  const route = await store.get<Route>('routes', orgId, dutyId);
  return route ? RouteSchema.parse(route) : null;
}

export async function setRoute(
  store: RecordStore,
  orgId: string,
  input: { dutyId: string; provider: ProviderId; modelId: string; reason: string },
  actorId: string,
  nowIso: string,
): Promise<Route> {
  const route = RouteSchema.parse({
    dutyId: input.dutyId,
    provider: input.provider,
    modelId: input.modelId,
    updatedAt: nowIso,
    updatedBy: actorId,
    reason: input.reason,
  });
  await store.put('routes', orgId, input.dutyId, route);
  return route;
}

/** True when the customer's policy forbids reaching this provider or model. */
export function policyAllows(policy: ProviderPolicy, provider: ProviderId, modelId: string): boolean {
  if (policy.prohibitedProviders.includes(provider)) return false;
  if (policy.allowedProviders !== null && !policy.allowedProviders.includes(provider)) return false;
  if (policy.allowedModels !== null && !policy.allowedModels.includes(modelId)) return false;
  return true;
}
