import { AppError } from '../../common/errors/app-error.js';

// Require an assigned handler and allow only that officer to change response work.
export function requireIncidentHandler(handlerUserId: string | null, actorUserId: string): void {
  if (!handlerUserId) {
    throw new AppError(
      409,
      'INCIDENT_HANDLER_REQUIRED',
      'Assign a handler before processing this incident',
    );
  }
  if (handlerUserId !== actorUserId) {
    throw new AppError(
      403,
      'NOT_INCIDENT_HANDLER',
      'Only the assigned handler can process this incident',
    );
  }
}
