import { BUILT_FIXTURES } from './fixture-data.generated.ts';

/** Maps a tenant's orgId to its bundled synthetic scenario. No other tenant's data is reachable. */
export function scenarioIdForOrg(orgId: string): string | null {
  for (const [scenarioId, fixture] of Object.entries(BUILT_FIXTURES.scenarios)) {
    if (fixture.customer.orgId === orgId) return scenarioId;
  }
  return null;
}

export function orgIdForScenario(scenarioId: string): string | null {
  return BUILT_FIXTURES.scenarios[scenarioId]?.customer.orgId ?? null;
}
