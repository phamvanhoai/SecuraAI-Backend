import { Router } from 'express';
import { authenticate } from '../../common/middleware/authenticate.js';
import { asyncHandler } from '../../common/utils/async-handler.js';
import { validate } from '../../common/middleware/validate.js';
import { createUserBodySchema } from './dto/create-user.dto.js';
import { listUsersQuerySchema } from './dto/list-users-query.dto.js';
import {
  createUser,
  getCurrentUser,
  importUsers,
  listDepartments,
  listUsers,
} from './users.controller.js';
import { uploadUserWorkbook } from './user-import.upload.js';
import { getUser, updateUser } from './users.controller.js';
import { userParamsSchema } from './dto/user-params.dto.js';
import { updateUserBodySchema } from './dto/update-user.dto.js';
import { assignUserAccessBodySchema } from './dto/assign-user-access.dto.js';
import {
  assignUserAccess,
  getUserAccessAssignment,
  getUserAccessAssignmentOptions,
} from './users.controller.js';

export const usersRouter = Router();
// Use cases: View User List and View Users by Department -> listUsers.
usersRouter.get(
  '/',
  authenticate,
  validate({ query: listUsersQuerySchema }),
  asyncHandler(listUsers),
);
// Use case: Add User -> validate input and provision new user account.
usersRouter.post(
  '/',
  authenticate,
  validate({ body: createUserBodySchema }),
  asyncHandler(createUser),
);
// Use case: Import Users from Excel -> parse .xlsx file via Multer and batch create users.
usersRouter.post('/import', authenticate, uploadUserWorkbook, asyncHandler(importUsers));
// Supporting route: return authenticated user profile, roles, and computed capabilities.
usersRouter.get('/me', authenticate, asyncHandler(getCurrentUser));
// Use case: View Users by Department -> list active departments for filtering.
usersRouter.get('/departments', authenticate, asyncHandler(listDepartments));
usersRouter.get('/create-options', authenticate, asyncHandler(listDepartments));
// Use case: Assign Role, Scope & Ownership -> load assignable roles, scopes, and targets.
usersRouter.get(
  '/access-assignment-options',
  authenticate,
  asyncHandler(getUserAccessAssignmentOptions),
);
// Use case: Assign Role, Scope & Ownership -> read current user role, scopes, and ownership counts.
usersRouter.get(
  '/:userId/access-assignment',
  authenticate,
  validate({ params: userParamsSchema }),
  asyncHandler(getUserAccessAssignment),
);
// Use case: Assign Role, Scope & Ownership -> update user role and Employee business responsibility.
usersRouter.put(
  '/:userId/access-assignment',
  authenticate,
  validate({ params: userParamsSchema, body: assignUserAccessBodySchema }),
  asyncHandler(assignUserAccess),
);
// Use case: View User Details -> getUser.
usersRouter.get(
  '/:userId',
  authenticate,
  validate({ params: userParamsSchema }),
  asyncHandler(getUser),
);
// Use case: Edit User -> update profile fields and account status.
usersRouter.patch(
  '/:userId',
  authenticate,
  validate({ params: userParamsSchema, body: updateUserBodySchema }),
  asyncHandler(updateUser),
);
