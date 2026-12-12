import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockTx = {
  normalized_events: {
    createMany: vi.fn(),
    findMany: vi.fn(),
  },
  event_entity_mappings: {
    createMany: vi.fn(),
  },
  invalid_events: {
    createMany: vi.fn(),
  },
  event_ingestion_batches: {
    update: vi.fn(),
  },
};

vi.mock('../src/database/prisma.js', () => ({
  prisma: {
    normalized_events: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
  },
}));

vi.mock('../src/modules/event-ingestion/event-auto-mapping.service.js', () => ({
  eventAutoMappingService: {
    resolveAutoMappings: vi.fn(),
  },
}));

import { prisma } from '../src/database/prisma.js';
import { eventAutoMappingService } from '../src/modules/event-ingestion/event-auto-mapping.service.js';
import { eventImportRepository } from '../src/modules/event-ingestion/event-import.repository.js';

const sourceId = '3a9bf33a-02db-48e4-a8ad-90517278d7f2';
const batchId = '8b9bf33a-02db-48e4-a8ad-90517278d7f9';
const employeeId = '11111111-1111-4111-8111-111111111111';

describe('eventImportRepository duplicate handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns empty set without querying DB when externalEventIds list is empty', async () => {
    const result = await eventImportRepository.findExistingExternalEventIds(sourceId, ['', '']);
    expect(result.size).toBe(0);
    expect(prisma.normalized_events.findMany).not.toHaveBeenCalled();
  });

  it('finds existing external_event_ids scoped to the event source', async () => {
    vi.mocked(prisma.normalized_events.findMany).mockResolvedValue([
      { external_event_id: 'TEST-EVENT-001' },
    ] as never);

    const result = await eventImportRepository.findExistingExternalEventIds(sourceId, [
      'TEST-EVENT-001',
      'TEST-EVENT-002',
    ]);

    expect(Array.from(result)).toEqual(['TEST-EVENT-001']);
    expect(prisma.normalized_events.findMany).toHaveBeenCalledWith({
      where: {
        event_source_id: sourceId,
        external_event_id: { in: ['TEST-EVENT-001', 'TEST-EVENT-002'] },
      },
      select: { external_event_id: true },
    });
  });

  it('does not insert entity mappings for events skipped by skipDuplicates and records race duplicates as invalid', async () => {
    let generatedIds: string[] = [];
    vi.mocked(eventAutoMappingService.resolveAutoMappings).mockImplementation(async (events) => {
      generatedIds = events.map((e) => e.id);
      return {
        mappingStatusMap: new Map(generatedIds.map((id) => [id, 'MAPPED' as const])),
        mappingsToCreate: generatedIds.map((id) => ({
          event_id: id,
          user_id: employeeId,
          asset_id: null,
          monitored_account_id: null,
          mapping_method: 'AUTO' as const,
          confidence: new Prisma.Decimal(1),
          reason: 'Auto-mapped: Exact email match',
          mapped_by: null,
          is_active: true as const,
          mapped_at: new Date('2026-12-11T16:00:00.000Z'),
        })),
      };
    });

    // Simulate PostgreSQL skipping the 1st duplicate event and only inserting the 2nd event
    mockTx.normalized_events.findMany.mockImplementation(async () => [{ id: generatedIds[1] }]);
    mockTx.event_ingestion_batches.update.mockResolvedValue({
      id: batchId,
      event_source_id: sourceId,
      file_name: 'events.json',
      file_format: 'JSON',
      total_records: 2,
      accepted_records: 1,
      rejected_records: 1,
      status: 'PARTIALLY_COMPLETED',
      started_at: new Date(),
      completed_at: new Date(),
    });

    await eventImportRepository.saveBatchResults(
      batchId,
      sourceId,
      [
        {
          externalEventId: 'TEST-EVENT-001',
          eventFamily: 'AUTHENTICATION',
          eventType: 'LOGIN_FAILED',
          occurredAt: '2026-11-11T14:00:20.000Z',
          occurredAtDate: new Date('2026-11-11T14:00:20.000Z'),
          accountIdentifier: 'employee@gmail.com',
          recordIndex: 0,
        },
        {
          externalEventId: 'TEST-EVENT-002',
          eventFamily: 'AUTHENTICATION',
          eventType: 'LOGIN_FAILED',
          occurredAt: '2026-11-11T14:01:20.000Z',
          occurredAtDate: new Date('2026-11-11T14:01:20.000Z'),
          accountIdentifier: 'employee@gmail.com',
          recordIndex: 1,
        },
      ],
      [],
    );

    expect(mockTx.event_entity_mappings.createMany).toHaveBeenCalledTimes(1);
    expect(mockTx.event_entity_mappings.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ event_id: generatedIds[1] })],
    });
    expect(mockTx.invalid_events.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          record_index: 0,
          error_code: 'DUPLICATE_EVENT',
        }),
      ],
    });
    expect(mockTx.event_ingestion_batches.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accepted_records: 1,
          rejected_records: 1,
          status: 'PARTIALLY_COMPLETED',
        }),
      }),
    );
  });

  it('skips event_entity_mappings insert entirely when all events are skipped as duplicates', async () => {
    vi.mocked(eventAutoMappingService.resolveAutoMappings).mockImplementation(async (events) => ({
      mappingStatusMap: new Map(events.map((e) => [e.id, 'MAPPED' as const])),
      mappingsToCreate: events.map((e) => ({
        event_id: e.id,
        user_id: employeeId,
        asset_id: null,
        monitored_account_id: null,
        mapping_method: 'AUTO' as const,
        confidence: new Prisma.Decimal(1),
        reason: 'Auto-mapped: Exact email match',
        mapped_by: null,
        is_active: true as const,
        mapped_at: new Date('2026-12-11T16:00:00.000Z'),
      })),
    }));

    mockTx.normalized_events.findMany.mockResolvedValue([]);
    mockTx.event_ingestion_batches.update.mockResolvedValue({
      id: batchId,
      event_source_id: sourceId,
      file_name: 'events.json',
      file_format: 'JSON',
      total_records: 1,
      accepted_records: 0,
      rejected_records: 1,
      status: 'FAILED',
      started_at: new Date(),
      completed_at: new Date(),
    });

    await eventImportRepository.saveBatchResults(
      batchId,
      sourceId,
      [
        {
          externalEventId: 'TEST-EVENT-001',
          eventFamily: 'AUTHENTICATION',
          eventType: 'LOGIN_FAILED',
          occurredAt: '2026-11-11T14:00:20.000Z',
          occurredAtDate: new Date('2026-11-11T14:00:20.000Z'),
          accountIdentifier: 'employee@gmail.com',
          recordIndex: 0,
        },
      ],
      [],
    );

    expect(mockTx.event_entity_mappings.createMany).not.toHaveBeenCalled();
    expect(mockTx.invalid_events.createMany).toHaveBeenCalledTimes(1);
    expect(mockTx.event_ingestion_batches.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accepted_records: 0,
          rejected_records: 1,
          status: 'FAILED',
        }),
      }),
    );
  });
});
