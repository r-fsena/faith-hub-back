import { EnvironmentScope, evaluateTenantFlags } from './featureFlagService';

/** Runtime configuration only. Legacy dev/prod stages both address production. */
export function eventEnvironment(): EnvironmentScope {
  const configured = process.env.EVENT_COMMERCE_ENVIRONMENT || process.env.FEATURE_FLAG_ENVIRONMENT;
  if (configured && ['development', 'staging', 'production'].includes(configured)) return configured as EnvironmentScope;
  return process.env.IS_OFFLINE === 'true' ? 'development' : 'production';
}

export async function resolveEventFeatures(organizationId: string, campusId?: string | null) {
  return evaluateTenantFlags(organizationId, campusId, eventEnvironment());
}
