import { createHash, randomBytes, randomInt } from 'node:crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { user_role } from '@prisma/client';
import { AppError } from '../../common/errors/app-error.js';
import { env } from '../../config/env.js';
import { authRepository } from './auth.repository.js';
import { authEmailService } from './auth.email.service.js';
import { loginHistoryRepository } from '../audit-security-reporting/login-history.repository.js';
import type { LoginBody } from './dto/auth.dto.js';
import type {
  ChangePasswordBody,
  ConfirmPasswordResetBody,
  RequestPasswordResetBody,
  VerifyPasswordResetBody,
} from './dto/password.dto.js';

const dummyHash = argon2.hash('invalid-account-password', { type: argon2.argon2id });

// Hash opaque tokens with SHA-256 before storing or querying in the database.
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// Generate a cryptographically random refresh token.
function createRefreshToken(): string {
  return randomBytes(48).toString('base64url');
}

function refreshExpiresAt(): Date {
  return new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
}

// Sign a short-lived HS256 JWT access token with passwordVersion for instant invalidation.
function tokenPair(user: { id: string; role: user_role; passwordChangedAt: number }, refreshToken: string) {
  const accessToken = jwt.sign({ type: 'access', role: user.role, passwordVersion: user.passwordChangedAt }, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    issuer: 'securaai-api',
    audience: 'securaai-client',
    subject: user.id,
    expiresIn: env.JWT_ACCESS_TTL_SECONDS,
  });
  return {
    accessToken,
    refreshToken,
    expiresIn: `${env.JWT_ACCESS_TTL_SECONDS}s`,
  };
}

export const authService = {
  // Login: verify email/password with Argon2id, record login history, and create a session.
  async login(input: LoginBody, context: { ipAddress?: string; userAgent?: string } = {}) {
    // Read user account by email from the database.
    const user = await authRepository.findByEmail(input.email);
    let validPassword = false;
    try {
      // Always run Argon2id verify (with dummyHash if missing) to prevent timing attacks.
      validPassword = await argon2.verify(user?.password_hash ?? (await dummyHash), input.password);
    } catch {
      validPassword = false;
    }
    if (!user || !validPassword || user.status !== 'ACTIVE') {
      // Save failed login attempt to authentication_history table.
      await Promise.resolve(loginHistoryRepository.record({ email: input.email, ...(user?.id ? { userId: user.id } : {}), status: 'FAILED', failureReason: !user || !validPassword ? 'INVALID_CREDENTIALS' : user.status === 'LOCKED' ? 'ACCOUNT_LOCKED' : 'ACCOUNT_INACTIVE', ...context })).catch(() => undefined);
    }
    if (!user) {
      throw new AppError(401, 'ACCOUNT_NOT_FOUND', 'Account does not exist');
    }
    if (!validPassword) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    if (user.status === 'LOCKED') {
      throw new AppError(401, 'ACCOUNT_LOCKED', 'Account is LOCKED');
    }
    if (user.status === 'INACTIVE') {
      throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is INACTIVE');
    }
    if (user.status !== 'ACTIVE') {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }

    // Generate a new refresh token and save the session in auth_sessions.
    const refreshToken = createRefreshToken();
    const sessionUser = await authRepository.createSession(
      user.id,
      user.password_hash,
      hashToken(refreshToken),
      refreshExpiresAt(),
    );
    if (!sessionUser) {
      await Promise.resolve(loginHistoryRepository.record({ email: input.email, userId: user.id, status: 'FAILED', failureReason: 'SESSION_CREATION_FAILED', ...context })).catch(() => undefined);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    // Save successful login attempt to authentication_history and return JWT + refresh token.
    await Promise.resolve(loginHistoryRepository.record({ email: input.email, userId: sessionUser.id, status: 'SUCCESS', ...context })).catch(() => undefined);
    return tokenPair(sessionUser, refreshToken);
  },

  // Rotate refresh token: revoke the old token and issue a new token pair.
  async refresh(refreshToken: string) {
    const nextToken = createRefreshToken();
    const user = await authRepository.rotateSession(
      hashToken(refreshToken),
      hashToken(nextToken),
      refreshExpiresAt(),
    );
    if (!user) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
    }
    return tokenPair(user, nextToken);
  },

  // Logout: hash the refresh token and mark its database session as revoked.
  async logout(refreshToken: string): Promise<void> {
    await authRepository.revokeSession(hashToken(refreshToken));
  },

  // Reset Password (Step 1): create a 6-digit OTP (60-min TTL) and email it to active users.
  async requestPasswordReset(input: RequestPasswordResetBody): Promise<void> {
    // Read active user by email; return silently if not found to avoid email enumeration.
    const user = await authRepository.findActiveUserByEmail(input.email);
    if (!user) return;

    // Generate 6-digit OTP and store only its SHA-256 hash in password_reset_tokens.
    const token = String(randomInt(100_000, 1_000_000));
    const tokenHash = hashToken(token);
    await authRepository.createPasswordResetToken({
      userId: user.id,
      tokenHash,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    try {
      // Send OTP email; delete the saved token if SMTP delivery fails.
      await authEmailService.sendPasswordResetEmail({ to: user.email, token });
    } catch (error: unknown) {
      await authRepository.deletePasswordResetToken(tokenHash);
      throw error;
    }
  },

  // Reset Password (Step 3): hash new password, consume OTP, and revoke all active sessions.
  async confirmPasswordReset(input: ConfirmPasswordResetBody): Promise<void> {
    const passwordHash = await argon2.hash(input.newPassword, { type: argon2.argon2id });
    const consumed = await authRepository.consumePasswordResetToken(
      hashToken(input.token),
      passwordHash,
    );
    if (!consumed) {
      throw new AppError(
        400,
        'INVALID_PASSWORD_RESET_TOKEN',
        'Password reset token is invalid or expired',
      );
    }
  },

  // Reset Password (Step 2): verify that the 6-digit OTP is valid, unused, and not expired.
  async verifyPasswordResetCode(input: VerifyPasswordResetBody): Promise<void> {
    const valid = await authRepository.isPasswordResetTokenValid(hashToken(input.token));
    if (!valid) {
      throw new AppError(
        400,
        'INVALID_PASSWORD_RESET_TOKEN',
        'Password reset token is invalid or expired',
      );
    }
  },

  // Change Password: verify current password, prevent reuse, update hash, and revoke all sessions.
  async changePassword(userId: string, input: ChangePasswordBody): Promise<void> {
    // Read active user and current password hash from database.
    const user = await authRepository.findUserForPasswordChange(userId);
    if (!user || user.status !== 'ACTIVE') {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    // Verify that the current password matches.
    let currentPasswordMatches = false;
    try {
      currentPasswordMatches = await argon2.verify(user.password_hash, input.currentPassword);
    } catch {
      currentPasswordMatches = false;
    }
    if (!currentPasswordMatches) {
      throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
    }
    // Reject if the new password is the same as the current password.
    if (await argon2.verify(user.password_hash, input.newPassword)) {
      throw new AppError(
        400,
        'PASSWORD_UNCHANGED',
        'New password must be different from the current password',
      );
    }

    // Hash new password with Argon2id and save it to the database (revoking old sessions).
    const passwordHash = await argon2.hash(input.newPassword, { type: argon2.argon2id });
    const changed = await authRepository.changePassword(userId, user.password_hash, passwordHash);
    if (!changed)
      throw new AppError(409, 'PASSWORD_CHANGE_CONFLICT', 'Password changed concurrently');
  },
};
