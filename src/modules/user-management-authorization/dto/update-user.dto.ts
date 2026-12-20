import { z } from 'zod';
import {
  EMPLOYEE_CODE_ERROR_MESSAGE,
  EMPLOYEE_CODE_REGEX,
  USER_FULL_NAME_MAX_LENGTH,
} from './user-profile.constants.js';

export const updateUserBodySchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2)
      .max(USER_FULL_NAME_MAX_LENGTH, `Full name cannot exceed ${USER_FULL_NAME_MAX_LENGTH} characters`)
      .regex(/^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u),
    phone: z.string().regex(/^\d{10}$/).nullable(),
    employeeCode: z
      .string()
      .trim()
      .regex(EMPLOYEE_CODE_REGEX, EMPLOYEE_CODE_ERROR_MESSAGE)
      .nullable(),
    departmentId: z.uuid().nullable(),
    status: z.enum(['ACTIVE', 'INACTIVE', 'LOCKED']),
  })
  .strict();

export type UpdateUserBody = z.infer<typeof updateUserBodySchema>;
