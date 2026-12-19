import { z } from 'zod';

// Validate request data for policy applicability params.
export const policyApplicabilityParamsSchema = z.object({
  policyId: z.uuid(),
  versionId: z.uuid(),
});

// Validate request data for define policy applicability body.
export const definePolicyApplicabilityBodySchema = z
  .object({
    departmentIds: z
      .array(z.uuid())
      .max(200)
      .default([])
      .transform((values) => [...new Set(values)]),
    roleCodes: z
      .array(z.enum(['ADMIN', 'SECURITY_OFFICER', 'EXECUTIVE', 'EMPLOYEE']))
      .max(4)
      .default([])
      .transform((values) => [...new Set(values)]),
    // Trim spaces and reject duplicate names. IT and it count as the same name.
    userGroups: z
      .array(z.string().trim().min(1).max(100))
      .max(200)
      .default([])
      .refine(
        (names) => new Set(names.map((name) => name.toLowerCase())).size === names.length,
        'Remove duplicate group names before saving (names are case-insensitive).',
      ),
    organizationalScope: z.string().trim().max(2000).nullable().default(null),
    rationale: z.string().trim().min(20).max(2000),
    referenceBasis: z.string().trim().min(5).max(2000),
  })
  .refine(
    (value) =>
      value.departmentIds.length > 0 ||
      value.roleCodes.length > 0 ||
      value.userGroups.length > 0 ||
      Boolean(value.organizationalScope),
    {
      message: 'Select or describe at least one applicability scope',
      path: ['organizationalScope'],
    },
  );

export type DefinePolicyApplicabilityBody = z.infer<typeof definePolicyApplicabilityBodySchema>;
