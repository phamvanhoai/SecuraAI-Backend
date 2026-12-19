import { describe, expect, it } from 'vitest';
import { createPolicyDraftBodySchema } from '../src/modules/policy-compliance-control/dto/create-policy-draft.dto.js';

describe('create policy draft DTO', () => {
  it.each(['', 'ABC-001', 'ISP-password', 'ISP-', 'ISP-000', 'ISP-01', 'ISP-0001', 'ISP-1.0', 'ISP- 001', 'ISP-１２３', 'ISP-001-extra'])(
    'rejects invalid new code %s', (policyCode) => {
      expect(createPolicyDraftBodySchema.safeParse({ policyCode, title: 'Security policy', versionNumber: '1.0', content: 'Content' }).success).toBe(false);
    },
  );
  it.each(['ISP-001', 'ISP-999', ' isp-025 '])('accepts permitted code %s', (policyCode) => {
    expect(createPolicyDraftBodySchema.parse({ policyCode, title: 'Security policy', versionNumber: '1.0', content: 'Content' }).policyCode).toBe(policyCode.trim().toUpperCase());
  });
  it('normalizes a valid request', () => {
    expect(
      createPolicyDraftBodySchema.parse({
        policyCode: ' isp-001 ',
        title: ' Information security policy ',
        description: ' Initial policy ',
        versionNumber: ' 1.0 ',
        content: ' Policy content ',
      }),
    ).toEqual({
      policyCode: 'ISP-001',
      title: 'Information security policy',
      description: 'Initial policy',
      versionNumber: '1.0',
      content: 'Policy content',
    });
  });

  it('rejects unknown fields and invalid policy codes', () => {
    expect(
      createPolicyDraftBodySchema.safeParse({
        policyCode: 'invalid code',
        title: 'Information security policy',
        versionNumber: '1.0',
        content: 'Policy content',
        status: 'PUBLISHED',
      }).success,
    ).toBe(false);
  });
});
