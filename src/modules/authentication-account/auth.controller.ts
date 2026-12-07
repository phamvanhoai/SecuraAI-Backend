import type { RequestHandler } from 'express';
import { authService } from './auth.service.js';
import { AppError } from '../../common/errors/app-error.js';
import { loginBodySchema, refreshBodySchema } from './dto/auth.dto.js';
import {
  changePasswordBodySchema,
  confirmPasswordResetBodySchema,
  requestPasswordResetBodySchema,
  verifyPasswordResetBodySchema,
} from './dto/password.dto.js';

// Authenticate user credentials with IP/User-Agent context and return token pair.
export const login: RequestHandler = async (req, res) => {
  const data = await authService.login(loginBodySchema.parse(req.body), { ...(req.ip ? { ipAddress: req.ip } : {}), ...(req.get('user-agent') ? { userAgent: req.get('user-agent') as string } : {}) });
  res.status(200).json({ success: true, data });
};

// Rotate refresh token and return a new access/refresh token pair.
export const refresh: RequestHandler = async (req, res) => {
  const { refreshToken } = refreshBodySchema.parse(req.body);
  const data = await authService.refresh(refreshToken);
  res.status(200).json({ success: true, data });
};

// Revoke the current refresh token session and return 204 No Content.
export const logout: RequestHandler = async (req, res) => {
  const { refreshToken } = refreshBodySchema.parse(req.body);
  await authService.logout(refreshToken);
  res.status(204).send();
};

// Start password reset flow; always return 202 to avoid leaking account existence.
export const requestPasswordReset: RequestHandler = async (req, res) => {
  await authService.requestPasswordReset(requestPasswordResetBodySchema.parse(req.body));
  res.status(202).json({
    success: true,
    data: { message: 'If the account exists, password reset instructions will be sent.' },
  });
};

// Complete password reset using the 6-digit token and new password.
export const confirmPasswordReset: RequestHandler = async (req, res) => {
  await authService.confirmPasswordReset(confirmPasswordResetBodySchema.parse(req.body));
  res.status(200).json({
    success: true,
    data: { message: 'Password reset successfully. Please log in with your new password.' },
  });
};

// Check whether the submitted 6-digit password reset code is valid.
export const verifyPasswordResetCode: RequestHandler = async (req, res) => {
  await authService.verifyPasswordResetCode(verifyPasswordResetBodySchema.parse(req.body));
  res.status(200).json({
    success: true,
    data: { message: 'Password reset code is valid.' },
  });
};

// Change password for the authenticated user and invalidate existing sessions.
export const changePassword: RequestHandler = async (req, res) => {
  const userId: unknown = res.locals.authenticatedUserId;
  if (typeof userId !== 'string') {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
  }
  await authService.changePassword(userId, changePasswordBodySchema.parse(req.body));
  res.status(200).json({
    success: true,
    data: { message: 'Password changed successfully. Please log in again.' },
  });
};
