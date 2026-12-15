import { sessionsDb } from '@/modules/database/index.js';

import { createUsageRouter } from './usage.routes.js';
import { createUsageService } from './usage.service.js';

export type {
  ProviderUsageSnapshot,
  UsageServiceDependencies,
  UsageSummaryReport,
  UsageWindowMetric,
} from './usage.service.js';
export { createUsageRouter, createUsageService };

/** Composes the default authenticated `/api/usage` router. */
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
  return createUsageRouter(service);
}
