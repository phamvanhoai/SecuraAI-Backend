import { describe, expect, it } from 'vitest';
import { definePolicyApplicabilityBodySchema } from '../src/modules/policy-compliance-control/dto/define-policy-applicability.dto.js';

describe('define policy applicability DTO', () => {
  it.each([['IT', 'IT'], [' Remote staff ', 'REMOTE STAFF']])('rejects duplicate user groups %j without silently merging', (...userGroups) => {
    const parsed = definePolicyApplicabilityBodySchema.safeParse({ userGroups,
      rationale: 'Employees handle information covered by this policy.', referenceBasis: 'ISO 27001' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['userGroups'], message: expect.stringContaining('duplicate') }),
    ]));
  });
  it('normalizes duplicate targets', () => {
    const id = '773d8356-e68c-421b-9ce3-29ea4601970f';
    const result = definePolicyApplicabilityBodySchema.parse({
      departmentIds: [id, id],
      roleCodes: ['EMPLOYEE', 'EMPLOYEE'],
      rationale: 'Employees handle information covered by this policy.',
      referenceBasis: 'ISO/IEC 27001 control framework',
    });
    expect(result.departmentIds).toEqual([id]);
    expect(result.roleCodes).toEqual(['EMPLOYEE']);
  });

  it('requires at least one scope target and a meaningful rationale', () => {
    expect(
      definePolicyApplicabilityBodySchema.safeParse({ rationale: 'short', referenceBasis: 'ISO' })
        .success,
    ).toBe(false);
  });
});
