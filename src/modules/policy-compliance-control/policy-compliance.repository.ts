import type { Prisma, policy_decision_action, policy_version_status } from '@prisma/client';
import { auditWriter } from '../audit-security-reporting/audit-writer.js';
import { prisma } from '../../database/prisma.js';
import { AppError } from '../../common/errors/app-error.js';
import type { CreatePolicyVersionBody } from './dto/create-policy-version.dto.js';
import type { ReviewablePolicyDraftQuery } from './dto/view-policy-draft.dto.js';
import type { ListPolicyDraftsQuery } from './dto/list-policy-drafts.dto.js';
import type { EditPolicyDraftBody } from './dto/edit-policy-draft.dto.js';
import type { RequestPolicyRevisionBody } from './dto/request-policy-revision.dto.js';
import type { RejectPolicyBody, RejectedPolicyQuery } from './dto/reject-policy.dto.js';
import type { PublishedPolicyListQuery } from './dto/view-published-policy.dto.js';
import type { CreatePolicyDraftBody } from './dto/create-policy-draft.dto.js';
import type { PolicyVersionHistoryQuery } from './dto/policy-version-history.dto.js';
import type { DefinePolicyApplicabilityBody } from './dto/define-policy-applicability.dto.js';

const currentPublishedVersionSelect = {
  id: true,
  version_number: true,
  content: true,
  change_summary: true,
  status: true,
  author_user_id: true,
  created_at: true,
  published_at: true,
} satisfies Prisma.policy_versionsSelect;

export const submittedPolicyVersionStatuses: policy_version_status[] = [
  'IN_REVIEW',
  'WAITING_APPROVAL',
  'APPROVED',
];

const reviewablePolicySelect = {
  id: true,
  policy_code: true,
  title: true,
  description: true,
  owner_user_id: true,
  status: true,
  updated_at: true,
  policy_versions_policy_versions_policy_idTopolicies: {
    where: { status: { in: submittedPolicyVersionStatuses } },
    orderBy: { created_at: 'desc' as const },
    take: 1,
    select: {
      id: true,
      version_number: true,
      status: true,
      author_user_id: true,
      created_at: true,
    },
  },
} as const;

const policyReviewSelect = {
  id: true,
  policy_id: true,
  version_number: true,
  content: true,
  change_summary: true,
  status: true,
  author_user_id: true,
  created_at: true,
  policies_policy_versions_policy_idTopolicies: {
    select: {
      policy_code: true,
      title: true,
      description: true,
      owner_user_id: true,
      status: true,
      updated_at: true,
    },
  },
} as const;

const ownedPolicyDraftSelect = {
  policy_decisions: {
    where: { action: 'REVISION_REQUESTED' },
    orderBy: [{ decided_at: 'desc' }, { id: 'desc' }],
    take: 1,
    select: {
      id: true,
      comment: true,
      decided_at: true,
      actor_user_id: true,
      users: { select: { full_name: true } },
    },
  },
  id: true,
  policy_id: true,
  version_number: true,
  content: true,
  change_summary: true,
  status: true,
  author_user_id: true,
  created_at: true,
  policies_policy_versions_policy_idTopolicies: {
    select: {
      policy_code: true,
      title: true,
      description: true,
      owner_user_id: true,
      status: true,
      created_at: true,
      updated_at: true,
    },
  },
} satisfies Prisma.policy_versionsSelect;

const draftForSubmissionSelect = {
  id: true,
  policy_id: true,
  version_number: true,
  status: true,
  author_user_id: true,
  created_at: true,
  policy_applicabilities: { select: { id: true } },
  policies_policy_versions_policy_idTopolicies: {
    select: {
      id: true,
      policy_code: true,
      title: true,
      owner_user_id: true,
      status: true,
      updated_at: true,
    },
  },
} satisfies Prisma.policy_versionsSelect;

export type ReviewablePolicyRecord = Prisma.policiesGetPayload<{
  select: typeof reviewablePolicySelect;
}>;
export type PolicyReviewRecord = Prisma.policy_versionsGetPayload<{
  select: typeof policyReviewSelect;
}>;
export type OwnedPolicyDraftRecord = Prisma.policy_versionsGetPayload<{
  select: typeof ownedPolicyDraftSelect;
}>;
export type PolicyDraftForSubmission = Prisma.policy_versionsGetPayload<{
  select: typeof draftForSubmissionSelect;
}>;

const rejectedPolicyDecisionSelect = {
  id: true,
  comment: true,
  decided_at: true,
  actor_user_id: true,
  users: { select: { full_name: true } },
  policy_versions: {
    select: {
      id: true,
      version_number: true,
      status: true,
      policy_id: true,
      policies_policy_versions_policy_idTopolicies: {
        select: { policy_code: true, title: true, owner_user_id: true },
      },
    },
  },
} satisfies Prisma.policy_decisionsSelect;

export type RejectedPolicyDecisionRecord = Prisma.policy_decisionsGetPayload<{
  select: typeof rejectedPolicyDecisionSelect;
}>;

const policyVersionHistorySelect = {
  id: true,
  policy_id: true,
  version_number: true,
  content: true,
  change_summary: true,
  status: true,
  created_at: true,
  published_at: true,
  users: { select: { id: true, full_name: true } },
  policies_policy_versions_policy_idTopolicies: {
    select: { policy_code: true, title: true, description: true },
  },
} satisfies Prisma.policy_versionsSelect;

export type PolicyVersionHistoryRecord = Prisma.policy_versionsGetPayload<{
  select: typeof policyVersionHistorySelect;
}>;

// Lock the version before capturing the state used by decision auditing.
async function lockPolicyDecisionSnapshot(
  transaction: Prisma.TransactionClient,
  policyId: string,
  versionId: string,
) {
  // Capture the actual prior status under the same lock as the conditional transition.
  await transaction.$queryRaw`SELECT id FROM policy_versions WHERE id = ${versionId}::uuid AND policy_id = ${policyId}::uuid FOR UPDATE`;
  return transaction.policy_versions.findFirst({
    where: { id: versionId, policy_id: policyId },
    select: { status: true, version_number: true },
  });
}

// Append decision metadata and before/after status in the same transaction.
async function auditPolicyDecision(
  transaction: Prisma.TransactionClient,
  version: PolicyReviewRecord,
  before: { status: policy_version_status; version_number: string },
  decision: {
    id: string;
    action: policy_decision_action;
    actor_user_id: string;
    comment: string | null;
    decided_at: Date;
  },
): Promise<void> {
  const beforeData = {
    policyId: version.policy_id, versionId: version.id,
    versionNumber: before.version_number, status: before.status,
  };
  const afterData = {
    policyId: version.policy_id, versionId: version.id,
    versionNumber: version.version_number, status: version.status,
    decisionId: decision.id, reason: decision.comment,
  };
  await auditWriter.record({
    actorType: 'USER', actorUserId: decision.actor_user_id,
    action: `POLICY_${decision.action}`, resourceType: 'POLICY_VERSION', resourceId: version.id,
    occurredAt: decision.decided_at, source: 'API', beforeData, afterData,
  }, transaction);
}

export const policyComplianceRepository = {
  // Load saved scope in one batch. The service checks access before calling this.
  async findPublicationApplicabilities(versionIds: string[]) {
    const records = await prisma.policy_applicabilities.findMany({
      where: { policy_version_id: { in: versionIds } },
      select: { policy_version_id: true, department_ids: true, role_codes: true,
        user_groups: true, organizational_scope: true, rationale: true, reference_basis: true },
    });
    const ids = [...new Set(records.flatMap((record) => record.department_ids))];
    // Retain inactive departments in historical scope; never substitute current user scope.
    const departments = ids.length ? await prisma.departments.findMany({
      where: { id: { in: ids } }, select: { id: true, code: true, name: true },
    }) : [];
    return { records, departments };
  },
  // Create the next draft while preserving the current published version.
  createPolicyVersion(userId: string, policyId: string, input: CreatePolicyVersionBody) {
    return prisma.$transaction(async (transaction) => {
      // Serialize competing drafts for the same policy, including requests using different numbers.
      await transaction.$queryRaw`SELECT id FROM policies WHERE id = ${policyId}::uuid FOR UPDATE`;
      const actor = await transaction.users.findUnique({
        where: { id: userId },
        select: { role: true, status: true },
      });
      if (!actor || actor.status !== 'ACTIVE')
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      if (actor.role !== 'SECURITY_OFFICER')
        throw new AppError(403, 'FORBIDDEN', 'Security Officer role required');
      const policy = await transaction.policies.findUnique({ where: { id: policyId } });
      if (!policy) throw new AppError(404, 'POLICY_NOT_FOUND', 'Policy not found');
      if (policy.owner_user_id !== userId)
        throw new AppError(403, 'FORBIDDEN', 'Only the policy owner can create a version');
      if (policy.status !== 'ACTIVE' || !policy.current_published_version_id) {
        throw new AppError(
          409,
          'POLICY_NOT_PUBLISHED',
          'A new version requires an active published policy',
        );
      }
      const published = await transaction.policy_versions.findFirst({
        where: {
          id: policy.current_published_version_id,
          policy_id: policyId,
          status: 'PUBLISHED',
        },
        select: { id: true },
      });
      if (!published)
        throw new AppError(
          409,
          'POLICY_NOT_PUBLISHED',
          'The current policy version is not published',
        );
      const unfinished = await transaction.policy_versions.findFirst({
        where: {
          policy_id: policyId,
          status: { in: ['DRAFT', 'IN_REVIEW', 'WAITING_APPROVAL', 'APPROVED'] },
        },
        select: { id: true },
      });
      if (unfinished)
        throw new AppError(
          409,
          'POLICY_VERSION_IN_PROGRESS',
          'This policy already has a version in progress',
        );
      const duplicate = await transaction.policy_versions.findUnique({
        where: {
          policy_id_version_number: { policy_id: policyId, version_number: input.versionNumber },
        },
        select: { id: true },
      });
      if (duplicate)
        throw new AppError(
          409,
          'POLICY_VERSION_EXISTS',
          'This policy already has the requested version number',
        );
      const version = await transaction.policy_versions.create({
        data: {
          policy_id: policyId,
          version_number: input.versionNumber,
          content: input.content,
          change_summary: input.changeSummary,
          author_user_id: userId,
          status: 'DRAFT',
        },
      });
      const updatedPolicy = await transaction.policies.update({
        where: { id: policyId },
        data: {
          ...(input.title !== undefined && { title: input.title }),
          ...(input.description !== undefined && { description: input.description }),
          updated_at: new Date(),
        },
      });
      const after = {
        policyId,
        versionId: version.id,
        versionNumber: version.version_number,
        changeSummary: version.change_summary,
      };
      await auditWriter.record({
          actorType: 'USER',
          actorUserId: userId,
          action: 'POLICY_VERSION_CREATED',
          resourceType: 'POLICY_VERSION',
          resourceId: version.id,
          source: 'API',
          afterData: after,
      }, transaction);
      return { policy: updatedPolicy, version };
    });
  },
  // Read only the actor fields needed for authorization.
  findActor(userId: string) {
    return prisma.users.findUnique({
      where: { id: userId },
      select: { id: true, role: true, status: true },
    });
  },

  // Create the policy and its first draft version for the authenticated Security Officer.
  createPolicyDraft(userId: string, input: CreatePolicyDraftBody) {
    return prisma.$transaction(async (transaction) => {
      const policy = await transaction.policies.create({
        data: {
          policy_code: input.policyCode,
          title: input.title,
          ...(input.description !== undefined ? { description: input.description } : {}),
          owner_user_id: userId,
          status: 'DRAFT',
        },
        select: {
          id: true,
          policy_code: true,
          title: true,
          description: true,
          owner_user_id: true,
          status: true,
          created_at: true,
          updated_at: true,
        },
      });
      const version = await transaction.policy_versions.create({
        data: {
          policy_id: policy.id,
          version_number: input.versionNumber,
          content: input.content,
          status: 'DRAFT',
          author_user_id: userId,
        },
        select: {
          id: true,
          version_number: true,
          content: true,
          status: true,
          created_at: true,
        },
      });
      return { policy, version };
    });
  },

  // List submitted policies eligible for the Admin review workspace.
  listReviewableDrafts(query: ReviewablePolicyDraftQuery) {
    const where: Prisma.policiesWhereInput = {
      status: { in: ['DRAFT', 'ACTIVE'] },
      policy_versions_policy_versions_policy_idTopolicies: {
        some: { status: { in: [...submittedPolicyVersionStatuses] } },
      },
      ...(query.q
        ? {
            OR: [
              { policy_code: { contains: query.q, mode: 'insensitive' as const } },
              { title: { contains: query.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const orderBy: Prisma.policiesOrderByWithRelationInput =
      query.sortBy === 'policyCode'
        ? { policy_code: query.sortOrder }
        : query.sortBy === 'title'
          ? { title: query.sortOrder }
          : { updated_at: query.sortOrder };
    return prisma.$transaction([
      prisma.policies.count({ where }),
      prisma.policies.findMany({
        where,
        select: reviewablePolicySelect,
        orderBy: [orderBy, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
  },

  // Read the selected ReviewableDraft fields for this workflow.
  findReviewableDraft(policyId: string, versionId: string) {
    return prisma.policy_versions.findFirst({
      where: {
        id: versionId,
        policy_id: policyId,
        status: { in: [...submittedPolicyVersionStatuses] },
        policies_policy_versions_policy_idTopolicies: { status: { in: ['DRAFT', 'ACTIVE'] } },
      },
      select: policyReviewSelect,
    });
  },

  // Read applicability and ownership fields for the service authorization checks.
  findOwnedDraftApplicability(policyId: string, versionId: string) {
    return prisma.policy_versions.findFirst({
      where: { id: versionId, policy_id: policyId },
      select: {
        id: true,
        policy_id: true,
        status: true,
        author_user_id: true,
        policies_policy_versions_policy_idTopolicies: {
          select: { owner_user_id: true, policy_code: true, title: true },
        },
        policy_applicabilities: true,
      },
    });
  },

  // Return bounded active department options in deterministic order.
  listActiveDepartments() {
    return prisma.departments.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, code: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 200,
    });
  },

  // Count selected departments that still exist and are active.
  countActiveDepartments(ids: string[]) {
    return prisma.departments.count({ where: { id: { in: ids }, status: 'ACTIVE' } });
  },

  // Create or replace applicability for this version and record the defining user.
  upsertApplicability(versionId: string, userId: string, input: DefinePolicyApplicabilityBody) {
    const data = {
      department_ids: input.departmentIds,
      role_codes: input.roleCodes,
      user_groups: input.userGroups,
      organizational_scope: input.organizationalScope,
      rationale: input.rationale,
      reference_basis: input.referenceBasis,
      defined_by: userId,
      updated_at: new Date(),
    };
    return prisma.policy_applicabilities.upsert({
      where: { policy_version_id: versionId },
      create: { policy_version_id: versionId, ...data },
      update: data,
      include: { users: { select: { id: true, full_name: true } } },
    });
  },

  // List published and superseded versions for authorized history viewers.
  listPolicyVersionHistory(query: PolicyVersionHistoryQuery) {
    const statuses: policy_version_status[] =
      query.status === 'published'
        ? ['PUBLISHED']
        : query.status === 'archived'
          ? ['SUPERSEDED']
          : ['PUBLISHED', 'SUPERSEDED'];
    const where: Prisma.policy_versionsWhereInput = {
      status: { in: statuses },
      ...(query.q
        ? {
            policies_policy_versions_policy_idTopolicies: {
              OR: [
                { policy_code: { contains: query.q, mode: 'insensitive' as const } },
                { title: { contains: query.q, mode: 'insensitive' as const } },
              ],
            },
          }
        : {}),
    };
    return prisma.$transaction([
      prisma.policy_versions.count({ where }),
      prisma.policy_versions.findMany({
        where,
        select: policyVersionHistorySelect,
        orderBy: [{ published_at: 'desc' }, { created_at: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
  },

  // Find a published or superseded version belonging to the requested policy.
  findPolicyVersionHistory(policyId: string, versionId: string) {
    return prisma.policy_versions.findFirst({
      where: {
        id: versionId,
        policy_id: policyId,
        status: { in: ['PUBLISHED', 'SUPERSEDED'] },
      },
      select: policyVersionHistorySelect,
    });
  },

  // Move IN_REVIEW to WAITING_APPROVAL with a decision and audit in one transaction.
  reviewDraft(policyId: string, versionId: string, actorUserId: string) {
    return prisma.$transaction(async (transaction) => {
      const before = await lockPolicyDecisionSnapshot(transaction, policyId, versionId);
      if (!before) return null;
      const updated = await transaction.policy_versions.updateMany({
        where: {
          id: versionId,
          policy_id: policyId,
          status: 'IN_REVIEW',
          policies_policy_versions_policy_idTopolicies: { status: { in: ['DRAFT', 'ACTIVE'] } },
        },
        data: { status: 'WAITING_APPROVAL' },
      });
      if (updated.count !== 1) return null;

      const decision = await transaction.policy_decisions.create({
        data: {
          policy_version_id: versionId,
          action: 'REVIEWED',
          actor_user_id: actorUserId,
        },
        select: {
          id: true,
          action: true,
          actor_user_id: true,
          comment: true,
          decided_at: true,
        },
      });
      await transaction.policies.update({
        where: { id: policyId },
        data: { updated_at: new Date() },
      });
      const version = await transaction.policy_versions.findUniqueOrThrow({
        where: { id: versionId },
        select: policyReviewSelect,
      });
      await auditPolicyDecision(transaction, version, before, decision);
      return { version, decision };
    });
  },

  // Return the version to DRAFT and record the revision comment and audit atomically.
  requestDraftRevision(
    policyId: string,
    versionId: string,
    actorUserId: string,
    input: RequestPolicyRevisionBody,
  ) {
    return prisma.$transaction(async (transaction) => {
      const before = await lockPolicyDecisionSnapshot(transaction, policyId, versionId);
      if (!before) return null;
      const updated = await transaction.policy_versions.updateMany({
        where: {
          id: versionId,
          policy_id: policyId,
          status: { in: [...submittedPolicyVersionStatuses] },
          policies_policy_versions_policy_idTopolicies: { status: { in: ['DRAFT', 'ACTIVE'] } },
        },
        data: { status: 'DRAFT' },
      });
      if (updated.count !== 1) return null;

      const decision = await transaction.policy_decisions.create({
        data: {
          policy_version_id: versionId,
          action: 'REVISION_REQUESTED',
          actor_user_id: actorUserId,
          comment: input.comment,
        },
        select: {
          id: true,
          action: true,
          actor_user_id: true,
          comment: true,
          decided_at: true,
        },
      });
      await transaction.policies.update({
        where: { id: policyId },
        data: { updated_at: new Date() },
      });
      const version = await transaction.policy_versions.findUniqueOrThrow({
        where: { id: versionId },
        select: policyReviewSelect,
      });
      await auditPolicyDecision(transaction, version, before, decision);
      return { version, decision };
    });
  },

  // Move WAITING_APPROVAL to APPROVED with its decision and audit.
  approveDraftForPublication(policyId: string, versionId: string, actorUserId: string) {
    return prisma.$transaction(async (transaction) => {
      const before = await lockPolicyDecisionSnapshot(transaction, policyId, versionId);
      if (!before) return null;
      const updated = await transaction.policy_versions.updateMany({
        where: {
          id: versionId,
          policy_id: policyId,
          status: 'WAITING_APPROVAL',
          policies_policy_versions_policy_idTopolicies: { status: { in: ['DRAFT', 'ACTIVE'] } },
        },
        data: { status: 'APPROVED' },
      });
      if (updated.count !== 1) return null;
      const decision = await transaction.policy_decisions.create({
        data: { policy_version_id: versionId, action: 'APPROVED', actor_user_id: actorUserId },
        select: { id: true, action: true, actor_user_id: true, comment: true, decided_at: true },
      });
      await transaction.policies.update({
        where: { id: policyId },
        data: { updated_at: new Date() },
      });
      const version = await transaction.policy_versions.findUniqueOrThrow({
        where: { id: versionId },
        select: policyReviewSelect,
      });
      await auditPolicyDecision(transaction, version, before, decision);
      return { version, decision };
    });
  },

  // Read the selected PolicyVersionForPublication fields for this workflow.
  findPolicyVersionForPublication(policyId: string, versionId: string) {
    return prisma.policy_versions.findFirst({
      where: {
        id: versionId,
        policy_id: policyId,
        status: 'APPROVED',
        policies_policy_versions_policy_idTopolicies: { status: { in: ['DRAFT', 'ACTIVE'] } },
      },
      select: policyReviewSelect,
    });
  },

  // Publish the approved version, supersede the old one and switch the current-version pointer.
  publishApprovedVersion(policyId: string, versionId: string) {
    return prisma.$transaction(async (transaction) => {
      // Publication and reading confirmation share this lock; the current version cannot change mid-confirmation.
      await transaction.$queryRaw`SELECT id FROM policies WHERE id = ${policyId}::uuid FOR UPDATE`;
      const policy = await transaction.policies.findFirst({
        where: { id: policyId, status: { in: ['DRAFT', 'ACTIVE'] } },
        select: { current_published_version_id: true },
      });
      if (!policy) return null;

      const publishedAt = new Date();
      const published = await transaction.policy_versions.updateMany({
        where: { id: versionId, policy_id: policyId, status: 'APPROVED' },
        data: { status: 'PUBLISHED', published_at: publishedAt },
      });
      if (published.count !== 1) return null;

      if (
        policy.current_published_version_id &&
        policy.current_published_version_id !== versionId
      ) {
        await transaction.policy_versions.updateMany({
          where: {
            id: policy.current_published_version_id,
            policy_id: policyId,
            status: 'PUBLISHED',
          },
          data: { status: 'SUPERSEDED' },
        });
      }

      await transaction.policies.update({
        where: { id: policyId },
        data: {
          status: 'ACTIVE',
          current_published_version_id: versionId,
          updated_at: publishedAt,
        },
      });

      return transaction.policy_versions.findUniqueOrThrow({
        where: { id: versionId },
        select: { ...policyReviewSelect, published_at: true },
      });
    });
  },

  // Read owned publications and whether another version is already in progress.
  listOwnedPublishedPolicies(userId: string) {
    return prisma.policies.findMany({
      where: {
        owner_user_id: userId,
        status: 'ACTIVE',
        current_published_version_id: { not: null },
      },
      select: {
        id: true,
        policy_code: true,
        title: true,
        description: true,
        updated_at: true,
        policy_versions_policies_current_published_version_idTopolicy_versions: {
          select: currentPublishedVersionSelect,
        },
        policy_versions_policy_versions_policy_idTopolicies: {
          where: { status: { in: ['DRAFT', 'IN_REVIEW', 'WAITING_APPROVAL', 'APPROVED'] } },
          select: { id: true },
          take: 1,
        },
      },
      orderBy: [{ updated_at: 'desc' }, { id: 'asc' }],
    });
  },

  // Read current publications with this Employee's version-specific acknowledgements.
  listPublishedPoliciesForEmployee(userId: string, query: PublishedPolicyListQuery) {
    const acknowledgementFilter: Prisma.Policy_acknowledgementsListRelationFilter =
      query.status === 'acknowledged'
        ? { some: { user_id: userId } }
        : query.status === 'pending'
          ? { none: { user_id: userId } }
          : {};
    const where: Prisma.policiesWhereInput = {
      status: 'ACTIVE',
      current_published_version_id: { not: null },
      ...(query.q
        ? {
            OR: [
              { policy_code: { contains: query.q, mode: 'insensitive' as const } },
              { title: { contains: query.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
      policy_versions_policies_current_published_version_idTopolicy_versions: {
        status: 'PUBLISHED',
        policy_acknowledgements: acknowledgementFilter,
      },
    };
    const select = {
      id: true,
      policy_code: true,
      title: true,
      description: true,
      policy_versions_policy_versions_policy_idTopolicies: {
        where: { status: 'SUPERSEDED', policy_acknowledgements: { some: { user_id: userId } } },
        orderBy: [{ published_at: 'desc' }, { id: 'desc' }],
        take: 1,
        select: {
          id: true, version_number: true,
          policy_acknowledgements: { where: { user_id: userId }, take: 1, select: { acknowledged_at: true } },
        },
      },
      policy_versions_policies_current_published_version_idTopolicy_versions: {
        select: {
          ...currentPublishedVersionSelect,
          policy_acknowledgements: {
            where: { user_id: userId },
            select: { acknowledged_at: true },
            take: 1,
          },
        },
      },
    } satisfies Prisma.policiesSelect;
    return prisma.$transaction([
      prisma.policies.count({ where }),
      prisma.policies.findMany({
        where,
        select,
        orderBy: [{ updated_at: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
  },

  // Select only the active policy's current published version for Employee reading.
  findPublishedPolicyForEmployee(policyId: string, versionId: string, userId: string) {
    return prisma.policy_versions.findFirst({
      where: {
        id: versionId,
        policy_id: policyId,
        status: 'PUBLISHED',
        policies_policies_current_published_version_idTopolicy_versions: {
          some: { id: policyId, status: 'ACTIVE' },
        },
      },
      select: {
        ...currentPublishedVersionSelect,
        policy_id: true,
        policies_policy_versions_policy_idTopolicies: {
          select: {
            policy_code: true, title: true, description: true,
            policy_versions_policy_versions_policy_idTopolicies: {
              where: { status: 'SUPERSEDED', policy_acknowledgements: { some: { user_id: userId } } },
              orderBy: [{ published_at: 'desc' }, { id: 'desc' }], take: 1,
              select: { id: true, version_number: true,
                policy_acknowledgements: { where: { user_id: userId }, take: 1, select: { acknowledged_at: true } },
              },
            },
          },
        },
        policy_acknowledgements: {
          where: { user_id: userId },
          select: { acknowledged_at: true },
          take: 1,
        },
      },
    });
  },

  // Lock the policy, recheck the current publication and save acknowledgement with its audit.
  async createPolicyAcknowledgement(policyId: string, versionId: string, userId: string) {
    const uniqueWhere = {
      policy_version_id_user_id: {
        policy_version_id: versionId,
        user_id: userId,
      },
    } as const;
    return prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT id FROM policies WHERE id = ${policyId}::uuid FOR UPDATE`;
      await transaction.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR SHARE`;
      const actor = await transaction.users.findUnique({ where: { id: userId }, select: { role: true, status: true } });
      if (!actor || actor.status !== 'ACTIVE') throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      if (actor.role !== 'EMPLOYEE') throw new AppError(403, 'FORBIDDEN', 'Employee role required');
      const policy = await transaction.policies.findUnique({ where: { id: policyId }, select: { status: true, current_published_version_id: true } });
      const version = await transaction.policy_versions.findFirst({ where: { id: versionId, policy_id: policyId, status: 'PUBLISHED' }, select: { version_number: true } });
      if (!policy || policy.status !== 'ACTIVE' || policy.current_published_version_id !== versionId || !version) {
        throw new AppError(409, 'POLICY_VERSION_CHANGED', 'The published policy has changed. Refresh the list and read the current version before confirming.');
      }
      const existing = await transaction.policy_acknowledgements.findUnique({
        where: uniqueWhere,
        select: { acknowledged_at: true },
      });
      if (existing) return { ...existing, alreadyAcknowledged: true };
      const created = await transaction.policy_acknowledgements.create({
        data: { policy_version_id: versionId, user_id: userId },
        select: { acknowledged_at: true },
      });
      await auditWriter.record({ actorType: 'USER', actorUserId: userId,
        action: 'POLICY_READING_ACKNOWLEDGED', resourceType: 'POLICY_VERSION', resourceId: versionId,
        occurredAt: created.acknowledged_at, source: 'API',
        afterData: { policyId, versionId, versionNumber: version.version_number, acknowledgedAt: created.acknowledged_at.toISOString() },
      }, transaction);
      return { ...created, alreadyAcknowledged: false };
    });
  },

  // List rejection decisions within the actor's policy ownership scope.
  listRejectedPolicies(query: RejectedPolicyQuery, ownerUserId?: string) {
    const policyWhere: Prisma.policiesWhereInput = {
      ...(ownerUserId ? { owner_user_id: ownerUserId } : {}),
      ...(query.q
        ? {
            OR: [
              { policy_code: { contains: query.q, mode: 'insensitive' as const } },
              { title: { contains: query.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const where: Prisma.policy_decisionsWhereInput = {
      action: 'REJECTED',
      policy_versions: {
        status: 'REJECTED',
        policies_policy_versions_policy_idTopolicies: policyWhere,
      },
    };
    return prisma.$transaction([
      prisma.policy_decisions.count({ where }),
      prisma.policy_decisions.findMany({
        where,
        select: rejectedPolicyDecisionSelect,
        orderBy: [{ decided_at: query.sortOrder }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
  },

  // Reject an eligible submitted version with its decision and audit.
  rejectDraft(policyId: string, versionId: string, actorUserId: string, input: RejectPolicyBody) {
    return prisma.$transaction(async (transaction) => {
      const before = await lockPolicyDecisionSnapshot(transaction, policyId, versionId);
      if (!before) return null;
      const updated = await transaction.policy_versions.updateMany({
        where: {
          id: versionId,
          policy_id: policyId,
          status: { in: [...submittedPolicyVersionStatuses] },
          policies_policy_versions_policy_idTopolicies: { status: { in: ['DRAFT', 'ACTIVE'] } },
        },
        data: { status: 'REJECTED' },
      });
      if (updated.count !== 1) return null;

      const decision = await transaction.policy_decisions.create({
        data: {
          policy_version_id: versionId,
          action: 'REJECTED',
          actor_user_id: actorUserId,
          comment: input.reason,
        },
        select: {
          id: true,
          action: true,
          actor_user_id: true,
          comment: true,
          decided_at: true,
        },
      });
      await transaction.policies.update({
        where: { id: policyId },
        data: { updated_at: new Date() },
      });
      const version = await transaction.policy_versions.findUniqueOrThrow({
        where: { id: versionId },
        select: policyReviewSelect,
      });
      await auditPolicyDecision(transaction, version, before, decision);
      return { version, decision };
    });
  },

  // List authored drafts within the current policy ownership scope.
  listOwnDrafts(userId: string, query: ListPolicyDraftsQuery) {
    const where: Prisma.policy_versionsWhereInput = {
      status: 'DRAFT',
      author_user_id: userId,
      policies_policy_versions_policy_idTopolicies: {
        owner_user_id: userId,
        status: { in: ['DRAFT', 'ACTIVE'] },
        ...(query.q
          ? {
              OR: [
                { policy_code: { contains: query.q, mode: 'insensitive' as const } },
                { title: { contains: query.q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
    };
    return prisma.$transaction([
      prisma.policy_versions.count({ where }),
      prisma.policy_versions.findMany({
        where,
        select: ownedPolicyDraftSelect,
        orderBy: [
          { policies_policy_versions_policy_idTopolicies: { updated_at: query.sortOrder } },
          { id: 'asc' },
        ],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
  },

  // Read version, policy and applicability fields needed for submission checks.
  findDraftForSubmission(policyId: string, versionId: string) {
    return prisma.policy_versions.findFirst({
      where: { id: versionId, policy_id: policyId },
      select: draftForSubmissionSelect,
    });
  },

  // Read a draft only when the current user is both author and policy owner.
  findOwnDraftDetail(userId: string, policyId: string, versionId: string) {
    return prisma.policy_versions.findFirst({
      where: {
        id: versionId,
        policy_id: policyId,
        status: 'DRAFT',
        author_user_id: userId,
        policies_policy_versions_policy_idTopolicies: {
          owner_user_id: userId,
          status: { in: ['DRAFT', 'ACTIVE'] },
        },
      },
      select: ownedPolicyDraftSelect,
    });
  },

  // Read the version and parent policy for edit authorization checks.
  findDraftForEdit(policyId: string, versionId: string) {
    return prisma.policy_versions.findFirst({
      where: { id: versionId, policy_id: policyId },
      select: ownedPolicyDraftSelect,
    });
  },

  // Conditionally update the owned draft and shared policy fields in one transaction.
  editDraft(policyId: string, versionId: string, actorUserId: string, input: EditPolicyDraftBody) {
    return prisma.$transaction(async (transaction) => {
      const versionUpdate = await transaction.policy_versions.updateMany({
        where: {
          id: versionId,
          policy_id: policyId,
          author_user_id: actorUserId,
          status: 'DRAFT',
          policies_policy_versions_policy_idTopolicies: {
            owner_user_id: actorUserId,
            status: { in: ['DRAFT', 'ACTIVE'] },
          },
        },
        data: {
          ...(input.versionNumber !== undefined && { version_number: input.versionNumber }),
          ...(input.content !== undefined && { content: input.content }),
          ...(input.changeSummary !== undefined && { change_summary: input.changeSummary }),
        },
      });
      if (versionUpdate.count !== 1) return null;

      await transaction.policies.update({
        where: { id: policyId },
        data: {
          ...(input.title !== undefined && { title: input.title }),
          ...(input.description !== undefined && { description: input.description }),
          updated_at: new Date(),
        },
      });

      return transaction.policy_versions.findUniqueOrThrow({
        where: { id: versionId },
        select: ownedPolicyDraftSelect,
      });
    });
  },

  // Conditionally move an authored or owned draft to IN_REVIEW.
  submitDraft(policyId: string, versionId: string, actorUserId: string) {
    return prisma.$transaction(async (transaction) => {
      const updated = await transaction.policy_versions.updateMany({
        where: {
          id: versionId,
          policy_id: policyId,
          status: 'DRAFT',
          OR: [
            { author_user_id: actorUserId },
            { policies_policy_versions_policy_idTopolicies: { owner_user_id: actorUserId } },
          ],
        },
        data: { status: 'IN_REVIEW' },
      });
      if (updated.count !== 1) return null;
      await transaction.policies.update({
        where: { id: policyId },
        data: { updated_at: new Date() },
      });
      return transaction.policy_versions.findUniqueOrThrow({
        where: { id: versionId },
        select: draftForSubmissionSelect,
      });
    });
  },
};
