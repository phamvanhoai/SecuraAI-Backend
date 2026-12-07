import { Router } from 'express';
import { authenticate } from '../../common/middleware/authenticate.js';
import { authorizeRoles } from '../../common/middleware/authorize-roles.js';
import { validate } from '../../common/middleware/validate.js';
import { asyncHandler } from '../../common/utils/async-handler.js';
import { sendEmailNotificationSchema } from './dto/send-email-notification.dto.js';
import { sendInSystemNotificationSchema } from './dto/send-in-system-notification.dto.js';
import { updateNotificationPreferencesSchema } from './dto/update-notification-preferences.dto.js';
import {
  getNotificationPreferences,
  sendEmailNotification,
  sendInSystemNotification,
  updateNotificationPreferences,
  getNotificationInbox, markNotificationRead, markAllNotificationsRead,
  getNotificationHistory,
  getNotificationImage,
  getNotificationDetail,
} from './notifications.controller.js';

export const notificationsRouter = Router();
notificationsRouter.get('/:id/images/:index', authenticate, asyncHandler(getNotificationImage));
notificationsRouter.get('/inbox', authenticate, asyncHandler(getNotificationInbox));
notificationsRouter.get('/inbox/:id', authenticate, asyncHandler(getNotificationDetail));
notificationsRouter.patch('/inbox/read-all', authenticate, asyncHandler(markAllNotificationsRead));
notificationsRouter.patch('/inbox/:id/read', authenticate, asyncHandler(markNotificationRead));
notificationsRouter.get('/history', authenticate, asyncHandler(getNotificationHistory));
// Use case: Configure Personal Notification Channel -> read own IN_SYSTEM and EMAIL preferences.
notificationsRouter.get(
  '/preferences',
  authenticate,
  asyncHandler(getNotificationPreferences),
);
// Use case: Configure Personal Notification Channel -> update own channel preferences.
notificationsRouter.patch(
  '/preferences',
  authenticate,
  validate({ body: updateNotificationPreferencesSchema }),
  asyncHandler(updateNotificationPreferences),
);
// Use case: Send Email Notification -> Admin-only SMTP delivery to up to 20 active users.
notificationsRouter.post(
  '/email',
  authenticate,
  authorizeRoles('ADMIN'),
  validate({ body: sendEmailNotificationSchema }),
  asyncHandler(sendEmailNotification),
);
// Use case: Send In-System Notification -> Admin-only in-app delivery to up to 500 active recipients.
notificationsRouter.post(
  '/',
  authenticate,
  authorizeRoles('ADMIN'),
  validate({ body: sendInSystemNotificationSchema }),
  asyncHandler(sendInSystemNotification),
);
