import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ scopes: vi.fn(), departments: vi.fn() }));
vi.mock('../src/database/prisma.js', () => ({ prisma: {
  policy_applicabilities: { findMany: mocks.scopes }, departments: { findMany: mocks.departments },
} }));
import { policyComplianceRepository } from '../src/modules/policy-compliance-control/policy-compliance.repository.js';
beforeEach(() => vi.clearAllMocks());
it('reads only requested version scopes and resolves departments in one batch including inactive records', async () => {
  mocks.scopes.mockResolvedValue([{ department_ids: ['d1', 'd2'] }, { department_ids: ['d1'] }]);
  mocks.departments.mockResolvedValue([{ id: 'd1', code: 'IT', name: 'IT' }]);
  const result = await policyComplianceRepository.findPublicationApplicabilities(['v1', 'v2']);
  expect(mocks.scopes).toHaveBeenCalledWith(expect.objectContaining({ where: { policy_version_id: { in: ['v1', 'v2'] } } }));
  expect(mocks.departments).toHaveBeenCalledWith({ where: { id: { in: ['d1', 'd2'] } }, select: { id: true, code: true, name: true } });
  expect(result.records).toHaveLength(2);
});
it('does not fetch a department directory for legacy publications without scope', async () => {
  mocks.scopes.mockResolvedValue([]);
  expect(await policyComplianceRepository.findPublicationApplicabilities(['v1'])).toEqual({ records: [], departments: [] });
  expect(mocks.departments).not.toHaveBeenCalled();
});
