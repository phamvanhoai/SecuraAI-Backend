import { AppError } from '../../common/errors/app-error.js';
import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { CreateUserBody } from './dto/create-user.dto.js';
import type { ListUsersQuery } from './dto/list-users-query.dto.js';
import { usersEmailService } from './users.email.service.js';
import { usersRepository } from './users.repository.js';
import { capabilitiesForRole } from './role-capabilities.js';
import { userAccessScopeCatalog } from './user-access-scope-catalog.js';
import { isRiskAcceptanceApprover } from './business-responsibilities.js';
import type { UpdateUserBody } from './dto/update-user.dto.js';
import type { AssignUserAccessBody } from './dto/assign-user-access.dto.js';
import { createUserBodySchema } from './dto/create-user.dto.js';
import { parseUserWorkbook } from './user-import.parser.js';

const roleNames = {
  ADMIN: 'Administrator',
  SECURITY_OFFICER: 'Security Officer',
  EMPLOYEE: 'Employee',
  EXECUTIVE: 'Executive',
} as const;

function mapUserDetail(user: {
  id: string;
  email: string;
  username: string;
  full_name: string;
  phone: string | null;
  employee_code: string | null;
  department_id: string | null;
  departments: { id: string; code: string; name: string } | null;
  role: 'ADMIN' | 'SECURITY_OFFICER' | 'EMPLOYEE' | 'EXECUTIVE';
  status: 'ACTIVE' | 'INACTIVE' | 'LOCKED';
  google_subject: string | null;
  last_login_at: Date | null;
  password_changed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}) {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    fullName: user.full_name,
    phone: user.phone,
    employeeCode: user.employee_code,
    department: user.departments,
    role: { code: user.role, name: user.role },
    status: user.status,
    googleConnected: user.google_subject !== null,
    lastLoginAt: user.last_login_at,
    passwordChangedAt: user.password_changed_at,
    createdAt: user.created_at,
    updatedAt: user.updated_at,
  };
}

function requireAdminResult(
  result: { kind: 'unauthorized' | 'forbidden' | 'not_found' | 'invalid_department' },
  action: string,
): never {
  if (result.kind === 'unauthorized') {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
  }
  if (result.kind === 'forbidden') {
    throw new AppError(403, 'ADMIN_REQUIRED', `Only administrators can ${action}`);
  }
  if (result.kind === 'invalid_department') {
    throw new AppError(422, 'INVALID_DEPARTMENT', 'The selected department is not active');
  }
  throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
}

export const usersService = {
  // Import Users from Excel: validate .xlsx file, block Excel formulas, map departments,
  // and create each valid user while collecting per-row errors.
  async importUsers(
    actorUserId: string,
    file: { originalName: string; mimeType: string; buffer: Buffer },
  ) {
    const allowedMimeTypes = new Set([
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/octet-stream',
    ]);
    // Validate file size (<= 5 MB) and .xlsx extension/MIME type.
    if (file.buffer.length > 5 * 1024 * 1024) {
      throw new AppError(413, 'IMPORT_FILE_TOO_LARGE', 'Excel files may not exceed 5 MB');
    }
    if (
      !file.originalName.toLowerCase().endsWith('.xlsx') ||
      !allowedMimeTypes.has(file.mimeType)
    ) {
      throw new AppError(422, 'INVALID_IMPORT_FILE', 'Only .xlsx files are supported');
    }
    // Read active departments and build a code-to-id lookup map.
    const departmentResult = await usersRepository.listDepartments(actorUserId);
    if (departmentResult.kind === 'unauthorized') {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }
    if (departmentResult.kind === 'forbidden') {
      throw new AppError(403, 'ADMIN_REQUIRED', 'Only administrators can import users');
    }
    const departments = new Map(
      departmentResult.departments.map((department) => [
        department.code.toUpperCase(),
        department.id,
      ]),
    );
    // Parse rows from the uploaded Excel workbook.
    const rows = await parseUserWorkbook(file.buffer);
    const errors: Array<{ row: number; code: string; message: string }> = [];
    let imported = 0;
    for (const row of rows) {
      // Reject row if any cell contains an Excel formula (prevent formula injection).
      if (row.formulaFields.length > 0) {
        errors.push({
          row: row.rowNumber,
          code: 'FORMULA_NOT_ALLOWED',
          message: 'Excel formulas are not allowed',
        });
        continue;
      }
      const departmentId = row.values.departmentCode
        ? departments.get(row.values.departmentCode.toUpperCase())
        : undefined;
      if (row.values.departmentCode && !departmentId) {
        errors.push({
          row: row.rowNumber,
          code: 'INVALID_DEPARTMENT',
          message: 'Department code is not active or does not exist',
        });
        continue;
      }
      // Validate row fields with createUserBodySchema and create user account.
      const parsed = createUserBodySchema.safeParse({
        email: row.values.email,
        fullName: row.values.fullName,
        role: row.values.role.toUpperCase(),
        ...(row.values.phone ? { phone: row.values.phone } : {}),
        ...(row.values.employeeCode ? { employeeCode: row.values.employeeCode } : {}),
        ...(departmentId ? { departmentId } : {}),
      });
      if (!parsed.success) {
        errors.push({
          row: row.rowNumber,
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues.map((issue) => issue.message).join('; '),
        });
        continue;
      }
      try {
        await this.createUser(actorUserId, parsed.data);
        imported += 1;
      } catch (error: unknown) {
        if (error instanceof AppError) {
          errors.push({ row: row.rowNumber, code: error.code, message: error.message });
          continue;
        }
        throw error;
      }
    }
    return { totalRows: rows.length, imported, failed: errors.length, errors };
  },
  async getUserAccessAssignmentOptions(actorUserId: string) {
    const result = await usersRepository.getUserAccessAssignmentOptions(actorUserId);
    if (result.kind !== 'found') return requireAdminResult(result, 'manage user access');
    return {
      roles: Object.entries(roleNames).map(([code, name]) => ({ code, name })),
      scopeCodes: userAccessScopeCatalog,
      targetTypes: ['GLOBAL'] as const,
      businessServices: result.businessServices,
      assets: result.assets,
    };
  },
  // Assign Role, Scope & Ownership: return assigned scopes and inferred ownership counts.
  async getUserAccessAssignment(actorUserId: string, userId: string) {
    const result = await usersRepository.getUserAccessAssignment(actorUserId, userId);
    if (result.kind !== 'found') return requireAdminResult(result, 'view user access');
    return {
      user: {
        id: result.user.id,
        fullName: result.user.full_name,
        email: result.user.email,
        status: result.user.status,
      },
      role: result.user.role,
      scopes: [
        ...result.scopes.map((scope) => ({
          id: scope.id,
          scopeCode: scope.scope_code,
          targetType: scope.business_service_id
            ? ('BUSINESS_SERVICE' as const)
            : scope.asset_id
              ? ('ASSET' as const)
              : ('GLOBAL' as const),
          targetId: scope.business_service_id ?? scope.asset_id,
          assignedAt: scope.assigned_at,
          expiresAt: scope.expires_at,
        })),
        ...(result.user.role === 'EMPLOYEE'
          ? userAccessScopeCatalog
              .filter(({ code }) => {
                const count =
                  code === 'RISK_OWNER'
                    ? result.ownershipSummary.risks
                    : code === 'CONTROL_OWNER'
                      ? result.ownershipSummary.securityControls
                      : code === 'ASSET_OWNER'
                        ? result.ownershipSummary.assets
                        : 0;
                return count > 0 && !result.scopes.some((scope) => scope.scope_code === code);
              })
              .map(({ code }) => ({
                id: result.user.id,
                scopeCode: code,
                targetType: 'GLOBAL' as const,
                targetId: null,
                assignedAt: null,
                expiresAt: null,
              }))
          : []),
      ],
      ownershipSummary: result.ownershipSummary,
    };
  },
  // Assign Role, Scope & Ownership: update role/scopes and enforce ownership-transfer,
  // self-role-change, and last-admin safety rules.
  async assignUserAccess(actorUserId: string, userId: string, input: AssignUserAccessBody) {
    const result = await usersRepository.assignUserAccess(actorUserId, userId, input);
    if (result.kind !== 'updated') {
      // Reject if user still owns Risk, Control, or Asset records.
      if (result.kind === 'ownership_transfer_required') {
        throw new AppError(
          409,
          'OWNERSHIP_TRANSFER_REQUIRED',
          'Transfer owned Risk, Control or Asset records before removing their business responsibility or changing the Employee role',
        );
      }
      if (result.kind === 'invalid_scope_target') {
        throw new AppError(422, 'INVALID_SCOPE_TARGET', 'One or more scope targets are invalid');
      }
      if (result.kind === 'self_role_change') {
        throw new AppError(
          409,
          'SELF_ROLE_CHANGE_FORBIDDEN',
          'Administrators cannot change their own role',
        );
      }
      if (result.kind === 'last_admin') {
        throw new AppError(
          409,
          'LAST_ADMIN_REQUIRED',
          'The last active administrator cannot be demoted',
        );
      }
      return requireAdminResult(result, 'manage user access');
    }
    return {
      changed: result.changed,
      role: result.user.role,
      scopeCount: result.scopeCount,
    };
  },
  // View Users by Department: return active departments for Admin filter options.
  async listDepartments(actorUserId: string) {
    const result = await usersRepository.listDepartments(actorUserId);
    if (result.kind === 'unauthorized') {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }
    if (result.kind === 'forbidden') {
      throw new AppError(403, 'ADMIN_REQUIRED', 'Only administrators can view departments');
    }
    return { departments: result.departments };
  },
  // View User Details: load user profile, department, and metadata for Admin.
  async getUser(actorUserId: string, userId: string) {
    const result = await usersRepository.getUserById(actorUserId, userId);
    if (result.kind !== 'found') return requireAdminResult(result, 'view user details');
    return mapUserDetail(result.user);
  },
  // Edit User: update profile and status in database; map duplicate employeeCode to 409.
  async updateUser(actorUserId: string, userId: string, input: UpdateUserBody) {
    try {
      const result = await usersRepository.updateUser(actorUserId, userId, input);
      if (result.kind !== 'updated') return requireAdminResult(result, 'edit users');
      return mapUserDetail(result.user);
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError(
          409,
          'EMPLOYEE_CODE_ALREADY_EXISTS',
          'This employee code is already in use',
        );
      }
      throw error;
    }
  },
  // View User List / View Users by Department: return paginated users and status summary counts.
  async listUsers(actorUserId: string, query: ListUsersQuery) {
    // Read paginated user list and status counts from database.
    const result = await usersRepository.listUsers(actorUserId, query);
    if (result.kind === 'unauthorized') {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }
    if (result.kind === 'forbidden') {
      throw new AppError(403, 'ADMIN_REQUIRED', 'Only administrators can view users');
    }
    // Build status summary counts (active, inactive, locked).
    const countByStatus = new Map(
      result.statusCounts.map((entry) => [entry.status, entry._count._all]),
    );
    return {
      items: result.items.map((user) => ({
        id: user.id,
        email: user.email,
        username: user.username,
        fullName: user.full_name,
        employeeCode: user.employee_code,
        department: user.departments,
        roles: [{ code: user.role, name: user.role }],
        status: user.status,
        createdAt: user.created_at,
      })),
      pagination: {
        page: query.page,
        limit: query.limit,
        total: result.total,
        totalPages: Math.ceil(result.total / query.limit),
      },
      summary: {
        active: countByStatus.get('ACTIVE') ?? 0,
        inactive: countByStatus.get('INACTIVE') ?? 0,
        locked: countByStatus.get('LOCKED') ?? 0,
        disabled: 0,
      },
    };
  },
  // Add User: create INACTIVE account, send onboarding email, activate on success,
  // or delete the INACTIVE record (compensating rollback) if email delivery fails.
  async createUser(actorUserId: string, input: CreateUserBody) {
    // Generate a random temporary password and hash it with Argon2id.
    const temporaryPassword = `${randomBytes(18).toString('base64url')}A!`;
    const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });
    const localPart = input.email.split('@')[0]?.replace(/[^a-z0-9._-]/g, '') || 'user';
    const username = `${localPart.slice(0, 91)}-${randomBytes(4).toString('hex')}`;
    try {
      // Save new user in database with INACTIVE status before sending onboarding email.
      const result = await usersRepository.createUser({
        ...input,
        actorUserId,
        username,
        passwordHash,
      });
      if (result.kind === 'unauthorized') {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }
      if (result.kind === 'forbidden') {
        throw new AppError(403, 'ADMIN_REQUIRED', 'Only administrators can create users');
      }
      if (result.kind === 'invalid_department') {
        throw new AppError(422, 'INVALID_DEPARTMENT', 'The selected department is not active');
      }
      let activeUser;
      let emailAccepted = false;
      try {
        // Send onboarding email with temporary password.
        await usersEmailService.sendAccountCreated({
          email: result.user.email,
          fullName: result.user.full_name,
          temporaryPassword,
        });
        emailAccepted = true;
        // Activate user (set status to ACTIVE) only after email is accepted.
        activeUser = await usersRepository.activateProvisionedUser(
          result.user.id,
          passwordHash,
          actorUserId,
        );
        if (!activeUser)
          throw new AppError(503, 'USER_ACTIVATION_FAILED', 'Could not complete account setup');
      } catch (error: unknown) {
        const failure =
          error instanceof AppError
            ? error
            : new AppError(
                503,
                emailAccepted ? 'USER_ACTIVATION_FAILED' : 'EMAIL_DELIVERY_FAILED',
                emailAccepted
                  ? 'The account email was accepted, but account setup could not be completed.'
                  : 'Could not send the account email. No active account was created.',
              );
        try {
          // Rollback: delete the INACTIVE user if email sending or activation failed.
          const removed = await usersRepository.deleteProvisionedUser(
            result.user.id,
            passwordHash,
            actorUserId,
            failure.code,
          );
          if (!removed) throw new Error('Provisioning state changed');
        } catch {
          throw new AppError(
            503,
            'USER_PROVISIONING_CLEANUP_FAILED',
            'Account setup failed. An administrator must review the account before retrying.',
          );
        }
        throw failure;
      }
      return {
        id: activeUser.id,
        email: activeUser.email,
        username: activeUser.username,
        fullName: activeUser.full_name,
        role: activeUser.role,
        status: activeUser.status,
        message: 'User account created. A temporary password was sent by email.',
      };
    } catch (error: unknown) {
      if (error instanceof AppError) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError(
          409,
          'USER_ALREADY_EXISTS',
          'A user with this email or employee code already exists',
        );
      }
      throw error;
    }
  },
  // Compute runtime navigation capabilities from fixed role and Employee ownership/responsibilities.
  async getCurrentUser(userId: string) {
    const user = await usersRepository.findCurrentUser(userId);
    if (!user || user.status !== 'ACTIVE') {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }
    // Load base capabilities for the user's fixed role.
    const permissions = [...capabilitiesForRole(user.role)];
    // Grant contextual permissions if Employee has assigned responsibility or owned records.
    const responsibilities =
      user.role === 'EMPLOYEE'
        ? new Set(
            (await usersRepository.findEmployeeResponsibilities(userId)).map(
              (item) => item.scope_code,
            ),
          )
        : new Set<string>();
    if (
      user.role === 'EMPLOYEE' &&
      (responsibilities.has('ASSET_OWNER') || (await usersRepository.hasOwnedAssets(userId)))
    ) {
      permissions.push('assets.read');
    }
    if (
      user.role === 'EMPLOYEE' &&
      (responsibilities.has('CONTROL_OWNER') ||
        user._count.security_controls_security_controls_owner_user_idTousers > 0)
    ) {
      permissions.push('compliance.assess-controls');
    }
    if (
      user.role === 'EMPLOYEE' &&
      (responsibilities.has('RISK_OWNER') || user._count.risks_risks_owner_user_idTousers > 0)
    ) {
      permissions.push('risks.read', 'risks.review-reassessment', 'risks.update-treatment-plan');
    }
    if (user.role === 'EMPLOYEE' && isRiskAcceptanceApprover(user)) {
      if (!permissions.includes('risks.read')) permissions.push('risks.read');
      permissions.push('risks.approve-acceptance');
    }
    return {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      status: user.status,
      mustChangePassword: false,
      roles: [{ code: user.role, name: user.role }],
      permissions,
    };
  },
};
