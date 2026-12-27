import { sessionsDb } from '@/modules/database/index.js';

import { createUsageRouter } from './usage.routes.js';
import { createUsageService, parseAntigravityQuotaOutput } from './usage.service.js';

export type {
  AntigravityQuotaBucket,
  AntigravityQuotaGroup,
  AntigravityQuotaPayload,
  ProviderUsageSnapshot,
  UsageServiceDependencies,
  UsageSummaryReport,
  UsageWindowMetric,
} from './usage.service.js';
export { createUsageRouter, createUsageService, parseAntigravityQuotaOutput };

/**
 * Composes the default authenticated `/api/usage` router.
 * Used by `server/index.ts`.
 */
export function createDefaultUsageRoutes() {
  const service = createUsageService({
    listRecentSessions: () => {
      const sessions = sessionsDb.getAllSessions();
      return sessions.map((session) => ({
        provider: String(session.provider ?? ''),
        updatedAt: session.updated_at ?? null,
      }));
    },
  });
  service.warmup();
  return createUsageRouter(service);
}
