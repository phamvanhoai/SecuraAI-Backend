import { z } from 'zod';

// Validate request data for create policy draft body.
export const createPolicyDraftBodySchema = z
  .object({
    // New policies use ISP-001 to ISP-999. Existing policy codes stay unchanged.
    policyCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^ISP-(?!000$)[0-9]{3}$/, 'Enter ISP- followed by exactly 3 digits, from ISP-001 to ISP-999.'),
    title: z.string().trim().min(3).max(255),
    description: z.string().trim().max(2_000).optional(),
    versionNumber: z.string().trim().min(1).max(30),
    content: z.string().trim().min(1).max(500_000),
  })
  .strict();

export type CreatePolicyDraftBody = z.infer<typeof createPolicyDraftBodySchema>;
