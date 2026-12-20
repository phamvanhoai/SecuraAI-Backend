import { describe, expect, it } from 'vitest';
import { createUserBodySchema } from '../src/modules/user-management-authorization/dto/create-user.dto.js';
import { updateUserBodySchema } from '../src/modules/user-management-authorization/dto/update-user.dto.js';
import { USER_FULL_NAME_MAX_LENGTH } from '../src/modules/user-management-authorization/dto/user-profile.constants.js';

describe('V2 user profile validation', () => {
  it('rejects invalid phone and employee-code characters when creating', () => {
    expect(
      createUserBodySchema.safeParse({
        email: 'user@example.com',
        fullName: 'Test User',
        phone: 'phone-number',
        employeeCode: 'EMP 001',
        role: 'EMPLOYEE',
      }).success,
    ).toBe(false);
  });

  it('rejects names containing numbers or special characters', () => {
    expect(
      createUserBodySchema.safeParse({
        email: 'user@example.com',
        fullName: 'User 01!',
        phone: '0901234567',
        role: 'EMPLOYEE',
      }).success,
    ).toBe(false);
  });

  it('accepts supported profile values and statuses when editing', () => {
    expect(
      updateUserBodySchema.safeParse({
        fullName: 'Test User',
        phone: '0901234567',
        employeeCode: 'EMP-001',
        departmentId: null,
        status: 'INACTIVE',
      }).success,
    ).toBe(true);
  });

  it('rejects unsupported statuses', () => {
    expect(
      updateUserBodySchema.safeParse({
        fullName: 'Test User',
        phone: null,
        employeeCode: null,
        departmentId: null,
        status: 'DISABLED',
      }).success,
    ).toBe(false);
  });

  it.each([createUserBodySchema, updateUserBodySchema])(
    'rejects full names longer than 80 characters',
    (schema) => {
      expect(
        schema.safeParse({
          email: 'user@example.com',
          fullName: 'A'.repeat(USER_FULL_NAME_MAX_LENGTH + 1),
          phone: null,
          employeeCode: null,
          departmentId: null,
          role: 'EMPLOYEE',
          status: 'ACTIVE',
        }).success,
      ).toBe(false);
    },
  );

  it.each(['SEV-123456', 'DEV123456', 'EMP-01'])(
    'accepts employee codes with up to 3 letters and 6 digits (%s)',
    (employeeCode) => {
      expect(
        createUserBodySchema.safeParse({
          email: 'user@example.com',
          fullName: 'Test User',
          employeeCode,
          role: 'EMPLOYEE',
        }).success,
      ).toBe(true);
    },
  );

  it.each(['ABCD-123', 'SEV-1234567', 'SEV-0021111111111111111112', '123456'])(
    'rejects employee codes exceeding 3 letters or 6 digits (%s)',
    (employeeCode) => {
      expect(
        updateUserBodySchema.safeParse({
          fullName: 'Test User',
          phone: null,
          employeeCode,
          departmentId: null,
          status: 'ACTIVE',
        }).success,
      ).toBe(false);
    },
  );
});
