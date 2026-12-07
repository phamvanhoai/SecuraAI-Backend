import { Router } from 'express';
import { authenticate } from '../../common/middleware/authenticate.js';
import { authorizeRoles } from '../../common/middleware/authorize-roles.js';
import { validate } from '../../common/middleware/validate.js';
import { asyncHandler } from '../../common/utils/async-handler.js';
import { listUserActivityAuditQuerySchema } from './dto/list-user-activity-audit.dto.js';
import { listUserActivityAudit } from './user-activity-audit.controller.js';

export const auditRouter = Router();
// Use case: View User Activity Audit Log -> Admin-only user-actor activity log.
auditRouter.get(
  '/user-activities',
  authenticate,
  authorizeRoles('ADMIN'),
  validate({ query: listUserActivityAuditQuerySchema }),
  asyncHandler(listUserActivityAudit),
);
