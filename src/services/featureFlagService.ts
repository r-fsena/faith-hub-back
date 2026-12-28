import { APIGatewayProxyEvent } from 'aws-lambda';
import { query } from '../db';
import { createHash } from 'crypto';
import { applyContractEntitlements, COMMERCIAL_PLAN_IDS, ENTITLEMENT_KEYS, LEGACY_PLAN_IDS, readPlanContract } from './planCatalog';
import { EVENT_FEATURES } from '../config/eventFeatures';
import { EVENT_RECIPIENT_FEATURES } from '../config/eventRecipientFeatures';
import { EVENT_SPLIT_FEATURES } from '../config/eventSplitFeatures';

export type EnvironmentScope = 'all' | 'development' | 'staging' | 'production';

export const CELL_GROUP_OFFERINGS_FLAG = 'cell_groups.offerings';
export const CELL_GROUP_OFFERINGS_DESCRIPTION = 'Registro de ofertas nas reuniões dos pequenos grupos';
export const STUDIO_TWO_LEVEL_FLAG = 'studio.two_level_navigation';
export const STUDIO_TWO_LEVEL_DESCRIPTION = 'Navegação do Studio em dois níveis com submenus laterais';

export interface FeatureFlagRecord {
  id: string;
  organization_id: string;
  campus_id?: string | null;
  environment: EnvironmentScope;
  feature_key: string;
  is_enabled: boolean | number;
  config_payload?: any;
  category?: string;
  description?: string;
  updated_by?: string;
}

export interface ResolvedFeatureFlags {
  organization_id: string;
  campus_id?: string | null;
  environment: string;
  plan: string;
  flags: Record<string, boolean>;
  configs: Record<string, any>;
  contract_version?: string;
  limits?: { active_members: number; campuses: number; enforcement: 'advisory' };
  catalog: Array<{
    key: string;
    category: string;
    description: string;
    enabled: boolean;
    hasOverride: boolean;
    contracted?: boolean;
    config?: any;
  }>;
}

export async function evaluateSaasCheckoutAccess(proposalId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(proposalId)) return false;
  const evaluated = await evaluateTenantFlags('org_default', null, 'production');
  if (evaluated.flags['system.saas_public_journey'] && evaluated.flags['system.saas_public_checkout']) {
    const { rows } = await query("SELECT id FROM saas_acquisitions WHERE proposal_id = ? AND status = 'CHECKOUT_PENDING' AND plan_id IN ('CONECTAR','CUIDAR','GESTAO') LIMIT 1", [proposalId]);
    if (rows.length) return true;
  }
  if (!evaluated.flags['system.saas_billing_checkout']) return false;
  const config = evaluated.configs['system.saas_billing_checkout'];
  if (config?.mode === 'all') return true;
  if (config?.mode !== 'allowlist' || !Array.isArray(config.allowedProposalIds)) return false;
  return config.allowedProposalIds.includes(proposalId);
}

// Plan-based default permissions
const PLAN_CONSTRAINTS: Record<string, { disabledPrefixes?: string[]; disabledKeys?: string[] }> = {
  STARTER: {
    disabledPrefixes: ['pdv.', 'kids.express_kiosk_checkin', 'kids.thermal_badge_printing', 'system.multicampus_enabled', 'system.custom_domain']
  },
  PRO: {
    disabledPrefixes: ['system.custom_domain']
  },
  ENTERPRISE: {}
};

/**
 * Resolves all feature flags for a given tenant, campus, and environment.
 * Applies 5-level inheritance:
 * 1. Global Defaults
 * 2. SaaS Plan constraints
 * 3. Environment matching
 * 4. Tenant overrides (organization_id)
 * 5. Campus overrides (campus_id)
 */
export async function evaluateTenantFlags(
  organizationId: string = 'org_default',
  campusId?: string | null,
  environment: EnvironmentScope = 'production'
): Promise<ResolvedFeatureFlags> {
  // 1. Fetch organization details (e.g. Plan)
  let orgPlan = '';
  let contract = null;
  let trialExpired = false;
  {
    const { rows: orgRows } = await query(
      `SELECT * FROM organizations WHERE id = ? OR slug = ? ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END LIMIT 1`,
      [organizationId, organizationId, organizationId]
    );
    if (!orgRows.length) throw new Error('ORGANIZATION_NOT_FOUND');
    const organization = orgRows[0];
    organizationId = organization.id || organizationId;
    trialExpired = !!Number(organization.trial_pending_start) || (!!organization.trial_expires_at && new Date(organization.trial_expires_at).getTime() <= Date.now());
    orgPlan = String(organization.plan || '').toUpperCase();
    contract = readPlanContract(organization.plan_contract, orgPlan);
    if (!contract && (COMMERCIAL_PLAN_IDS.has(orgPlan) || !LEGACY_PLAN_IDS.has(orgPlan))) {
      throw new Error('PLAN_CONTRACT_REQUIRED');
    }
  }

  // 2. Fetch all applicable flags from DB in a single optimized query
  const { rows } = await query(
    `SELECT * FROM tenant_feature_flags
     WHERE (organization_id = 'global' OR organization_id = ?)
       AND (environment = 'all' OR environment = ?)
       AND (campus_id IS NULL OR campus_id = ?)
     ORDER BY 
       CASE 
         WHEN organization_id = 'global' THEN 1
         ELSE 2
       END ASC,
       CASE 
         WHEN campus_id IS NULL THEN 1
         ELSE 2
       END ASC,
       CASE WHEN environment = 'all' THEN 1 ELSE 2 END ASC,
       updated_at ASC, id ASC`,
    [organizationId, environment, campusId || '']
  );

  let flagsMap: Record<string, boolean> = {
    ...Object.fromEntries(Object.keys(EVENT_FEATURES).map(key => [key, false])),
    ...Object.fromEntries(Object.keys(EVENT_RECIPIENT_FEATURES).map(key => [key, false])),
    ...Object.fromEntries(Object.keys(EVENT_SPLIT_FEATURES).map(key => [key, false])),
    [STUDIO_TWO_LEVEL_FLAG]: false,
    [CELL_GROUP_OFFERINGS_FLAG]: false,
    'system.saas_public_journey': false,
    'system.saas_pwa_customization': false,
    'system.saas_public_checkout': false,
    'system.saas_public_onboarding': false,
    'members.digital_card': false,
    'system.saas_member_import_invitations': false,
    'financial.advanced_reports': false,
    'secretariat.module_enabled': false,
    'secretariat.member_registry': false,
    'secretariat.transfers': false,
    'secretariat.documents': false,
    'secretariat.baptisms': false,
    'secretariat.template_editor': false,
    'secretariat.document_pdf': false,
    'secretariat.public_verification': false,
    'studio.guided_onboarding': false,
    'studio.global_search': false,
    'studio.personalized_navigation': false,
    'studio.context_navigation_v2': false,
    'content.analytics_dashboard': false,
    'intelligence.overview': false,
    'intelligence.usage_collection': false,
    'intelligence.activation': false,
    'intelligence.member_journey': false,
    'intelligence.actions': false,
    'intelligence.goals': false,
    'intelligence.finance': false,
    'intelligence.operations': false,
    'intelligence.multicampus': false,
    'intelligence.history': false,
    'intelligence.history_corrections': false,
    'pdv.historical_costs': false,
    'intelligence.report_schedules': false,
    'financial.accounts_ledger': false,
    'financial.transfers_reversals': false,
    'intelligence.reports': false,
    'intelligence.calendar': false,
    'intelligence.capacities': false,
    'intelligence.alerts_advanced': false,
    'intelligence.alerts': false
  };
  if (contract) {
    for (const key of ENTITLEMENT_KEYS) flagsMap[key] = contract.entitlements[key];
  } else {
    // Preserve the former shared-cell access for existing contracts only.
    for (const key of ['visitors.module_enabled', 'pastoral.module_enabled', 'ministries.module_enabled', 'volunteers.module_enabled']) {
      flagsMap[key] = true;
    }
    flagsMap['system.plan_entitlements'] = false;
  }
  const configsMap: Record<string, any> = {};
  const catalogMap: Map<string, { category: string; description: string; hasOverride: boolean }> = new Map();
  for (const [key, description] of Object.entries(EVENT_FEATURES)) catalogMap.set(key, { category: 'Eventos', description, hasOverride: false });
  for (const [key, description] of Object.entries(EVENT_RECIPIENT_FEATURES)) catalogMap.set(key, { category: 'Eventos', description, hasOverride: false });
  for (const [key, description] of Object.entries(EVENT_SPLIT_FEATURES)) catalogMap.set(key, { category: 'Eventos', description, hasOverride: false });
  catalogMap.set(STUDIO_TWO_LEVEL_FLAG, { category: 'Studio', description: STUDIO_TWO_LEVEL_DESCRIPTION, hasOverride: false });
  catalogMap.set(CELL_GROUP_OFFERINGS_FLAG, {
    category: 'Pequenos grupos', description: CELL_GROUP_OFFERINGS_DESCRIPTION, hasOverride: false
  });

  // Process rows with cascading overrides
  for (const r of rows) {
    const key = r.feature_key;
    const isGlobal = r.organization_id === 'global';
    const isEnabled = Boolean(Number(r.is_enabled));

    flagsMap[key] = isEnabled;

    if (r.config_payload) {
      try {
        configsMap[key] = typeof r.config_payload === 'string' ? JSON.parse(r.config_payload) : r.config_payload;
      } catch {
        configsMap[key] = r.config_payload;
      }
    }

    if (!catalogMap.has(key) || !isGlobal) {
      catalogMap.set(key, {
        category: key === STUDIO_TWO_LEVEL_FLAG ? 'Studio' : key === CELL_GROUP_OFFERINGS_FLAG ? 'Pequenos grupos' : r.category || 'Geral',
        description: key === STUDIO_TWO_LEVEL_FLAG ? STUDIO_TWO_LEVEL_DESCRIPTION : key === CELL_GROUP_OFFERINGS_FLAG ? CELL_GROUP_OFFERINGS_DESCRIPTION : r.description || '',
        hasOverride: !isGlobal
      });
    }
  }

  // 3. Apply SaaS Plan constraints (if flag not explicitly overridden by tenant)
  const planRules = PLAN_CONSTRAINTS[orgPlan] || {};
  if (planRules.disabledPrefixes) {
    for (const prefix of planRules.disabledPrefixes) {
      for (const key of Object.keys(flagsMap)) {
        if (key.startsWith(prefix) && !catalogMap.get(key)?.hasOverride) {
          flagsMap[key] = false;
        }
      }
    }
  }
  if (planRules.disabledKeys) {
    for (const key of planRules.disabledKeys) {
      if (!catalogMap.get(key)?.hasOverride) {
        flagsMap[key] = false;
      }
    }
  }
  if (contract) {
    // Offerings is an optional switch within the existing cell-group module, without changing contracts.
    const offeringsEnabled = flagsMap[CELL_GROUP_OFFERINGS_FLAG];
    const twoLevelEnabled = flagsMap[STUDIO_TWO_LEVEL_FLAG];
    const eventRollout = Object.fromEntries([...Object.keys(EVENT_FEATURES), ...Object.keys(EVENT_RECIPIENT_FEATURES), ...Object.keys(EVENT_SPLIT_FEATURES)].map(key => [key, flagsMap[key]]));
    flagsMap = applyContractEntitlements(flagsMap, contract);
    // Presentation-only rollout switch: does not buy or enable any business module.
    flagsMap[STUDIO_TWO_LEVEL_FLAG] = twoLevelEnabled;
    flagsMap[CELL_GROUP_OFFERINGS_FLAG] = offeringsEnabled && !!contract.entitlements['cell_groups.module_enabled'];
    for (const key of [...Object.keys(EVENT_FEATURES), ...Object.keys(EVENT_RECIPIENT_FEATURES), ...Object.keys(EVENT_SPLIT_FEATURES)]) flagsMap[key] = !!eventRollout[key] && !!flagsMap['events.module_enabled'];
    for (const key of ENTITLEMENT_KEYS) {
      if (!catalogMap.has(key)) catalogMap.set(key, { category: 'Plano contratado', description: key, hasOverride: false });
    }
  }

  if (trialExpired) {
    for (const key of ENTITLEMENT_KEYS) if (key !== 'system.saas_subscription_portal' && key !== 'system.plan_entitlements') flagsMap[key] = false;
  }
  if (trialExpired || flagsMap['cell_groups.module_enabled'] === false) flagsMap[CELL_GROUP_OFFERINGS_FLAG] = false;
  if (trialExpired || flagsMap['events.module_enabled'] === false) for (const key of [...Object.keys(EVENT_FEATURES), ...Object.keys(EVENT_RECIPIENT_FEATURES), ...Object.keys(EVENT_SPLIT_FEATURES)]) flagsMap[key] = false;
  if (!flagsMap['events.commerce_v2']) for (const key of ['events.lot_auto_transition', 'events.public_checkout', 'events.caravan_sales', 'events.caravan_individual_signup']) flagsMap[key] = false;
  if (!flagsMap['events.public_pages']) for (const key of ['events.public_checkout', 'events.page_builder', 'events.hero_carousel']) flagsMap[key] = false;
  if (!flagsMap['events.caravan_sales']) flagsMap['events.caravan_individual_signup'] = false;

  // Build catalog array for admin UI
  const catalog = Array.from(catalogMap.entries()).map(([key, meta]) => ({
    key,
    category: meta.category,
    description: meta.description,
    enabled: Boolean(flagsMap[key]),
    hasOverride: meta.hasOverride,
    contracted: contract ? (key === STUDIO_TWO_LEVEL_FLAG || Boolean(contract.entitlements[key === CELL_GROUP_OFFERINGS_FLAG ? 'cell_groups.module_enabled' : key in EVENT_FEATURES || key in EVENT_RECIPIENT_FEATURES || key in EVENT_SPLIT_FEATURES ? 'events.module_enabled' : key])) : undefined,
    config: configsMap[key] || null
  }));

  return {
    organization_id: organizationId,
    campus_id: campusId || null,
    environment,
    plan: orgPlan,
    flags: flagsMap,
    configs: configsMap,
    contract_version: contract?.version,
    limits: contract ? { active_members: contract.max_members, campuses: contract.max_campuses, enforcement: 'advisory' } : undefined,
    catalog
  };
}

/**
 * Checks if a specific feature flag is active for a Lambda event request.
 * Automatically extracts org_id, campus_id, env from headers or query parameters.
 */
export async function requireFeature(
  event: APIGatewayProxyEvent,
  featureKey: string
): Promise<boolean> {
  try {
    const orgId =
      event.headers?.['x-organization-id'] ||
      event.headers?.['X-Organization-Id'] ||
      event.queryStringParameters?.organization_id ||
      'org_default';

    const campusId =
      event.headers?.['x-campus-id'] ||
      event.headers?.['X-Campus-Id'] ||
      event.queryStringParameters?.campus_id ||
      null;

    const env =
      (event.headers?.['x-environment'] as EnvironmentScope) ||
      (event.queryStringParameters?.env as EnvironmentScope) ||
      'production';

    const evaluated = await evaluateTenantFlags(orgId, campusId, env);
    return Boolean(evaluated.flags[featureKey]);
  } catch (error) {
    console.error(`Error evaluating feature flag [${featureKey}]:`, error);
    return false; // Fail closed: indisponibilidade não pode liberar funcionalidade nova.
  }
}

/**
 * Saves or updates a tenant-specific feature flag override.
 */
export async function setFeatureFlagOverride(params: {
  organizationId: string;
  campusId?: string | null;
  environment?: EnvironmentScope;
  featureKey: string;
  isEnabled: boolean;
  configPayload?: any;
  category?: string;
  description?: string;
  updatedBy?: string;
}): Promise<void> {
  const {
    organizationId,
    campusId = null,
    environment = 'all',
    featureKey,
    isEnabled,
    configPayload = null,
    category = 'Geral',
    description = '',
    updatedBy = 'Admin'
  } = params;

  // The production schema limits IDs to 36 characters; tenant, scope and key still identify the override.
  const flagId = createHash('sha256').update(JSON.stringify([organizationId, campusId, environment, featureKey])).digest('hex').slice(0, 36);
  const configJson = configPayload ? JSON.stringify(configPayload) : null;

  const sql = `
    INSERT INTO tenant_feature_flags (
      id, organization_id, campus_id, environment, feature_key, is_enabled, config_payload, category, description, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      is_enabled = VALUES(is_enabled),
      config_payload = VALUES(config_payload),
      category = VALUES(category),
      description = VALUES(description),
      updated_by = VALUES(updated_by),
      updated_at = NOW()
  `;

  await query(sql, [
    flagId,
    organizationId,
    campusId,
    environment,
    featureKey,
    isEnabled ? 1 : 0,
    configJson,
    category,
    description,
    updatedBy
  ]);
}
