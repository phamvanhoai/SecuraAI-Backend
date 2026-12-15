import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockTx = {
  event_data_governance_policies: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  users: {
    findMany: vi.fn(),
  },
  integration_api_keys: {
    create: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
  },
  api_key_scopes: {
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
};

vi.mock('../src/database/prisma.js', () => ({
  prisma: {
    $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
  },
}));

vi.mock('../src/modules/audit-security-reporting/audit-writer.js', () => ({
  auditWriter: {
    record: vi.fn(),
  },
}));

import { auditWriter } from '../src/modules/audit-security-reporting/audit-writer.js';
import { eventGovernanceRepository } from '../src/modules/event-ingestion/event-governance.repository.js';
import { integrationApiKeysRepository } from '../src/modules/audit-security-reporting/integration-api-keys.repository.js';

const adminId = '9a9bf33a-02db-48e4-a8ad-90517278d7f2';
const policyId = '7d191192-3490-410a-ba53-3a72d3f92d44';
const sourceId = '3a9bf33a-02db-48e4-a8ad-90517278d7f3';
const keyId = '4b9bf33a-02db-48e4-a8ad-90517278d7f4';
const newKeyId = '5c9bf33a-02db-48e4-a8ad-90517278d7f5';

describe('governance and integration API key repository audit delegation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTx.integration_api_keys.findUniqueOrThrow.mockReset();
  });

  it('uses auditWriter.record inside transaction for eventGovernanceRepository.update', async () => {
    const beforePolicy = {
      id: policyId,
      name: 'Auth Policy',
      purpose: 'Retain auth logs',
      event_family: 'AUTHENTICATION' as const,
      retention_days: 90,
      access_scope: 'ADMIN',
      masking_rules: null,
      export_allowed: false,
      archive_after_days: 30,
      deletion_enabled: true,
      status: 'ACTIVE' as const,
      created_by: adminId,
      updated_by: adminId,
      created_at: new Date('2026-10-01T00:00:00.000Z'),
      updated_at: new Date('2026-10-01T00:00:00.000Z'),
    };
    const afterPolicy = {
      ...beforePolicy,
      retention_days: 180,
      updated_at: new Date('2026-12-11T00:00:00.000Z'),
    };
    mockTx.event_data_governance_policies.findUnique.mockResolvedValue(beforePolicy);
    mockTx.event_data_governance_policies.update.mockResolvedValue(afterPolicy);
    mockTx.users.findMany.mockResolvedValue([
      { id: adminId, full_name: 'Admin', email: 'admin@securaai.internal' },
    ]);

    const result = await eventGovernanceRepository.update(policyId, {
      retention_days: 180,
      updated_by: adminId,
    });

    expect(result?.retention_days).toBe(180);
    expect(auditWriter.record).toHaveBeenCalledTimes(1);
    expect(auditWriter.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: adminId,
        actorType: 'USER',
        action: 'UPDATE_EVENT_GOVERNANCE_POLICY',
        resourceType: 'EVENT_DATA_GOVERNANCE_POLICY',
        resourceId: policyId,
        source: 'API',
        beforeData: expect.objectContaining({ retention_days: 90 }),
        afterData: expect.objectContaining({ retention_days: 180 }),
      }),
      mockTx,
    );
  });

  it('uses auditWriter.record inside transaction for createApiKey', async () => {
    const expiresAt = new Date('2027-06-01T00:00:00.000Z');
    mockTx.integration_api_keys.create.mockResolvedValue({ id: keyId });
    mockTx.integration_api_keys.findUniqueOrThrow.mockResolvedValue({ id: keyId });

    await integrationApiKeysRepository.createApiKey({
      eventSourceId: sourceId,
      name: 'Wazuh Key',
      keyPrefix: 'sec_live_1234',
      secretHash: 'hashed-secret',
      status: 'ACTIVE',
      expiresAt,
      createdBy: adminId,
      scopes: ['events:ingest'],
    });

    expect(auditWriter.record).toHaveBeenCalledTimes(1);
    expect(auditWriter.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: adminId,
        actorType: 'USER',
        action: 'CREATE_INTEGRATION_API_KEY',
        resourceType: 'INTEGRATION_API_KEY',
        resourceId: keyId,
        source: 'API',
        afterData: expect.objectContaining({
          id: keyId,
          name: 'Wazuh Key',
          key_prefix: 'sec_live_1234',
          scopes: ['events:ingest'],
        }),
      }),
      mockTx,
    );
  });

  it('uses auditWriter.record inside transaction for updateApiKey', async () => {
    const existing = {
      id: keyId,
      name: 'Old Key',
      expires_at: new Date('2027-06-01T00:00:00.000Z'),
      status: 'ACTIVE' as const,
      api_key_scopes: [{ scope_code: 'events:ingest' }],
    };
    mockTx.integration_api_keys.findUniqueOrThrow
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({ id: keyId, name: 'New Key' });
    mockTx.integration_api_keys.update.mockResolvedValue({ id: keyId });

    await integrationApiKeysRepository.updateApiKey(keyId, {
      name: 'New Key',
      scopes: ['events:ingest', 'events:read'],
      updatedBy: adminId,
    });

    expect(auditWriter.record).toHaveBeenCalledTimes(1);
    expect(auditWriter.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: adminId,
        actorType: 'USER',
        action: 'UPDATE_INTEGRATION_API_KEY',
        resourceType: 'INTEGRATION_API_KEY',
        resourceId: keyId,
        source: 'API',
        beforeData: expect.objectContaining({ name: 'Old Key', scopes: ['events:ingest'] }),
        afterData: expect.objectContaining({
          name: 'New Key',
          scopes: ['events:ingest', 'events:read'],
        }),
      }),
      mockTx,
    );
  });

  it('uses auditWriter.record inside transaction for rotateApiKey', async () => {
    const existing = {
      id: keyId,
      event_source_id: sourceId,
      name: 'Wazuh Key',
      status: 'ACTIVE' as const,
      key_prefix: 'sec_live_old',
      expires_at: new Date('2027-06-01T00:00:00.000Z'),
      replacement_key_id: null,
      api_key_scopes: [{ scope_code: 'events:ingest' }],
    };
    mockTx.integration_api_keys.findUniqueOrThrow
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({ id: newKeyId });
    mockTx.integration_api_keys.create.mockResolvedValue({
      id: newKeyId,
      key_prefix: 'sec_live_new',
    });
    mockTx.integration_api_keys.update.mockResolvedValue({ id: keyId });

    await integrationApiKeysRepository.rotateApiKey({
      existingKeyId: keyId,
      name: 'Wazuh Key',
      eventSourceId: sourceId,
      keyPrefix: 'sec_live_new',
      secretHash: 'new-hash',
      status: 'ACTIVE',
      expiresAt: new Date('2027-06-01T00:00:00.000Z'),
      rotatedBy: adminId,
      scopes: ['events:ingest'],
    });

    expect(auditWriter.record).toHaveBeenCalledTimes(1);
    expect(auditWriter.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: adminId,
        actorType: 'USER',
        action: 'ROTATE_INTEGRATION_API_KEY',
        resourceType: 'INTEGRATION_API_KEY',
        resourceId: keyId,
        source: 'API',
        beforeData: expect.objectContaining({ status: 'ACTIVE', key_prefix: 'sec_live_old' }),
        afterData: expect.objectContaining({
          status: 'ROTATED',
          replacement_key_id: newKeyId,
          replacement_key_prefix: 'sec_live_new',
        }),
      }),
      mockTx,
    );
  });

  it('uses auditWriter.record inside transaction for revokeApiKey', async () => {
    const existing = {
      id: keyId,
      name: 'Wazuh Key',
      status: 'ACTIVE' as const,
      key_prefix: 'sec_live_old',
      revoked_by: null,
      revoked_at: null,
      api_key_scopes: [],
    };
    mockTx.integration_api_keys.findUniqueOrThrow
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({ id: keyId, status: 'REVOKED' });
    mockTx.integration_api_keys.update.mockResolvedValue({ id: keyId });

    await integrationApiKeysRepository.revokeApiKey(keyId, adminId, 'Key leaked');

    expect(auditWriter.record).toHaveBeenCalledTimes(1);
    expect(auditWriter.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: adminId,
        actorType: 'USER',
        action: 'REVOKE_INTEGRATION_API_KEY',
        resourceType: 'INTEGRATION_API_KEY',
        resourceId: keyId,
        source: 'API',
        beforeData: expect.objectContaining({ status: 'ACTIVE', revoked_by: null }),
        afterData: expect.objectContaining({
          status: 'REVOKED',
          revoked_by: adminId,
          reason: 'Key leaked',
        }),
      }),
      mockTx,
    );
  });
});
