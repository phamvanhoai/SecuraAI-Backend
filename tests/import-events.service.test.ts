import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/modules/event-ingestion/event-sources.repository.js', () => ({
  eventSourcesRepository: {
    findById: vi.fn(),
  },
}));

vi.mock('../src/modules/event-ingestion/event-import.repository.js', () => ({
  eventImportRepository: {
    findExistingExternalEventIds: vi.fn(),
    createIngestionBatch: vi.fn(),
    saveBatchResults: vi.fn(),
    markBatchFailed: vi.fn(),
  },
}));

import { eventSourcesRepository } from '../src/modules/event-ingestion/event-sources.repository.js';
import { eventImportRepository } from '../src/modules/event-ingestion/event-import.repository.js';
import { eventImportService } from '../src/modules/event-ingestion/event-import.service.js';

const sourceId = '3a9bf33a-02db-48e4-a8ad-90517278d7f2';
const userId = '9a9bf33a-02db-48e4-a8ad-90517278d7f2';

const mockEventSource = {
  id: sourceId,
  name: 'Corporate Wazuh Manager',
  source_type: 'WAZUH',
  endpoint: 'https://wazuh.internal:55000',
  ingestion_method: 'API' as const,
  authentication_type: 'BEARER_TOKEN',
  status: 'ACTIVE' as const,
  description: 'Primary SIEM cluster',
  created_by: userId,
  created_at: new Date(),
  updated_at: new Date(),
  event_source_families: [{ event_family: 'AUTHENTICATION' as const }],
  users: {
    id: userId,
    email: 'admin@secura.ai',
    full_name: 'Security Admin',
  },
  integration_api_keys: [],
  _count: {
    normalized_events: 0,
    event_ingestion_batches: 0,
  },
  event_ingestion_batches: [],
};

describe('eventImportService.importNormalizedEvents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('successfully processes valid batch events and returns completed status', async () => {
    vi.mocked(eventSourcesRepository.findById).mockResolvedValue(mockEventSource);

    const now = new Date();
    vi.mocked(eventImportRepository.createIngestionBatch).mockResolvedValue({
      id: 'batch-001',
      event_source_id: sourceId,
      file_name: 'test.json',
      file_format: 'JSON',
      total_records: 1,
      status: 'PROCESSING',
      started_at: now,
      created_at: now,
    });

    vi.mocked(eventImportRepository.saveBatchResults).mockResolvedValue({
      id: 'batch-001',
      event_source_id: sourceId,
      file_name: 'test.json',
      file_format: 'JSON',
      total_records: 1,
      accepted_records: 1,
      rejected_records: 0,
      status: 'COMPLETED',
      started_at: now,
      completed_at: now,
    });

    const result = await eventImportService.importNormalizedEvents(
      sourceId,
      {
        fileName: 'test.json',
        fileFormat: 'JSON',
        eventFamily: 'AUTHENTICATION',
        events: [
          {
            eventType: 'USER_LOGIN',
            occurredAt: '2026-09-30T10:00:00.000Z',
            accountIdentifier: 'analyst@secura.ai',
          },
        ],
      },
      userId,
    );

    expect(result.status).toBe('COMPLETED');
    expect(result.acceptedRecords).toBe(1);
    expect(result.rejectedRecords).toBe(0);
    expect(result.errors).toHaveLength(0);
  });

  it('rejects import if event source is not found', async () => {
    vi.mocked(eventSourcesRepository.findById).mockResolvedValue(null);

    await expect(
      eventImportService.importNormalizedEvents(
        'non-existent-id',
        {
          fileFormat: 'JSON',
          events: [{ eventType: 'USER_LOGIN', occurredAt: '2026-09-30T10:00:00.000Z' }],
        },
        userId,
      ),
    ).rejects.toThrow(/Event source not found/);
  });

  it('marks the tracking batch failed when persistence cannot start', async () => {
    vi.mocked(eventSourcesRepository.findById).mockResolvedValue(mockEventSource);
    const now = new Date();
    vi.mocked(eventImportRepository.createIngestionBatch).mockResolvedValue({
      id: 'batch-failed',
      event_source_id: sourceId,
      file_name: 'events.json',
      file_format: 'JSON',
      total_records: 1,
      status: 'PROCESSING',
      started_at: now,
      created_at: now,
    });
    vi.mocked(eventImportRepository.saveBatchResults).mockRejectedValue(
      new Error('Unable to start a transaction in the given time'),
    );
    vi.mocked(eventImportRepository.markBatchFailed).mockResolvedValue({ id: 'batch-failed' });

    await expect(
      eventImportService.importNormalizedEvents(sourceId, {
        fileFormat: 'JSON',
        events: [{ eventType: 'USER_LOGIN', occurredAt: '2026-09-30T10:00:00.000Z' }],
      }),
    ).rejects.toThrow(/Unable to start a transaction/);
    expect(eventImportRepository.markBatchFailed).toHaveBeenCalledWith('batch-failed');
  });

  it('rejects import if event source is INACTIVE', async () => {
    vi.mocked(eventSourcesRepository.findById).mockResolvedValue({
      ...mockEventSource,
      status: 'INACTIVE',
    });

    await expect(
      eventImportService.importNormalizedEvents(
        sourceId,
        {
          fileFormat: 'JSON',
          events: [{ eventType: 'USER_LOGIN', occurredAt: '2026-09-30T10:00:00.000Z' }],
        },
        userId,
      ),
    ).rejects.toThrow(/Cannot import events to an inactive event source/);
  });

  it('records already-existing and intra-batch duplicate externalEventIds as DUPLICATE_EVENT', async () => {
    vi.mocked(eventSourcesRepository.findById).mockResolvedValue(mockEventSource);
    vi.mocked(eventImportRepository.findExistingExternalEventIds).mockResolvedValue(
      new Set(['TEST-EVENT-001']),
    );
    const now = new Date();
    vi.mocked(eventImportRepository.createIngestionBatch).mockResolvedValue({
      id: 'batch-dup',
      event_source_id: sourceId,
      file_name: 'events.json',
      file_format: 'JSON',
      total_records: 3,
      status: 'PROCESSING',
      started_at: now,
      created_at: now,
    });
    vi.mocked(eventImportRepository.saveBatchResults).mockResolvedValue({
      id: 'batch-dup',
      event_source_id: sourceId,
      file_name: 'events.json',
      file_format: 'JSON',
      total_records: 3,
      accepted_records: 1,
      rejected_records: 2,
      status: 'PARTIALLY_COMPLETED',
      started_at: now,
      completed_at: now,
    });

    const result = await eventImportService.importNormalizedEvents(
      sourceId,
      {
        fileName: 'events.json',
        fileFormat: 'JSON',
        eventFamily: 'AUTHENTICATION',
        events: [
          {
            externalEventId: 'TEST-EVENT-001',
            eventType: 'LOGIN_FAILED',
            occurredAt: '2026-11-11T14:00:20.000Z',
            accountIdentifier: 'employee@gmail.com',
          },
          {
            externalEventId: 'TEST-EVENT-002',
            eventType: 'LOGIN_FAILED',
            occurredAt: '2026-11-11T14:01:20.000Z',
            accountIdentifier: 'employee@gmail.com',
          },
          {
            externalEventId: 'TEST-EVENT-002',
            eventType: 'LOGIN_FAILED',
            occurredAt: '2026-11-11T14:02:20.000Z',
            accountIdentifier: 'employee@gmail.com',
          },
        ],
      },
      userId,
    );

    expect(result.status).toBe('PARTIALLY_COMPLETED');
    expect(result.acceptedRecords).toBe(1);
    expect(result.rejectedRecords).toBe(2);
    expect(result.errors).toEqual([
      expect.objectContaining({ recordIndex: 0, errorCode: 'DUPLICATE_EVENT' }),
      expect.objectContaining({ recordIndex: 2, errorCode: 'DUPLICATE_EVENT' }),
    ]);
    expect(eventImportRepository.saveBatchResults).toHaveBeenCalledWith(
      'batch-dup',
      sourceId,
      [expect.objectContaining({ externalEventId: 'TEST-EVENT-002', recordIndex: 1 })],
      expect.arrayContaining([
        expect.objectContaining({ recordIndex: 0, errorCode: 'DUPLICATE_EVENT' }),
        expect.objectContaining({ recordIndex: 2, errorCode: 'DUPLICATE_EVENT' }),
      ]),
    );
  });
});
