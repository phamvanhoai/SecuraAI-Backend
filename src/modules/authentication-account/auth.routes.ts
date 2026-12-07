import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { validate } from '../../common/middleware/validate.js';
import { authenticate } from '../../common/middleware/authenticate.js';
import { asyncHandler } from '../../common/utils/async-handler.js';
import { env } from '../../config/env.js';
import {
  changePassword,
  confirmPasswordReset,
  login,
  logout,
  refresh,
  requestPasswordReset,
  verifyPasswordResetCode,
} from './auth.controller.js';
import { loginBodySchema, refreshBodySchema } from './dto/auth.dto.js';
import {
  changePasswordBodySchema,
  confirmPasswordResetBodySchema,
  requestPasswordResetBodySchema,
  verifyPasswordResetBodySchema,
} from './dto/password.dto.js';

export const authRouter = Router();
const rateLimitMessage = {
  success: false,
  error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please try again later.' },
} as const;
const credentialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.AUTH_CREDENTIAL_RATE_LIMIT,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: rateLimitMessage,
});
const sessionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.AUTH_SESSION_RATE_LIMIT,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: rateLimitMessage,
});
const passwordWorkflowLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: rateLimitMessage,
});

// Use case: Login -> credentialLimiter prevents brute-force attempts,
// validate checks email/password format, then login controller issues tokens.
authRouter.post(
  '/login',
  credentialLimiter,
  validate({ body: loginBodySchema }),
  asyncHandler(login),
);
// Supporting route: rotate refresh token and issue a new JWT access token.
authRouter.post(
  '/refresh',
  sessionLimiter,
  validate({ body: refreshBodySchema }),
  asyncHandler(refresh),
);
// Use case: Logout -> validate refreshToken and revoke the active session.
authRouter.post('/logout', validate({ body: refreshBodySchema }), asyncHandler(logout));
// Use case: Reset Password (Step 1) -> generate a 6-digit OTP and send email.
authRouter.post(
  '/password-reset/request',
  passwordWorkflowLimiter,
  validate({ body: requestPasswordResetBodySchema }),
  asyncHandler(requestPasswordReset),
);
// Use case: Reset Password (Step 2) -> verify that the 6-digit OTP is valid and unused.
authRouter.post(
  '/password-reset/verify',
  passwordWorkflowLimiter,
  validate({ body: verifyPasswordResetBodySchema }),
  asyncHandler(verifyPasswordResetCode),
);
// Use case: Reset Password (Step 3) -> set new password and revoke all old sessions.
authRouter.post(
  '/password-reset/confirm',
  passwordWorkflowLimiter,
  validate({ body: confirmPasswordResetBodySchema }),
  asyncHandler(confirmPasswordReset),
);
// Use case: Change Password -> authenticate verifies active JWT, then updates password.
authRouter.post(
  '/change-password',
  passwordWorkflowLimiter,
  authenticate,
  validate({ body: changePasswordBodySchema }),
  asyncHandler(changePassword),
);
