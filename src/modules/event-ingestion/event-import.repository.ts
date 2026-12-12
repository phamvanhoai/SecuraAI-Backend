import { randomUUID } from 'node:crypto';
import type {
  event_family,
  ingestion_batch_status,
  ingestion_method,
  Prisma,
} from '@prisma/client';
import { prisma } from '../../database/prisma.js';
import type { ImportEventItem, InvalidEventRecord } from './dto/import-events.dto.js';
import { eventAutoMappingService } from './event-auto-mapping.service.js';

export type CreateBatchParams = {
  eventSourceId: string;
  ingestionMethod: ingestion_method;
  eventFamily?: event_family | null | undefined;
  fileName?: string | null | undefined;
  fileFormat?: string | null | undefined;
  totalRecords: number;
  userId?: string | undefined;
};

export type ValidatedEventRecord = ImportEventItem & {
  occurredAtDate: Date;
  recordIndex?: number | undefined;
  rawPayload?: Record<string, unknown> | undefined;
};

export const eventImportRepository = {
  /** Looks up which externalEventIds already exist for a given event source to reject duplicates cleanly. */
  async findExistingExternalEventIds(
    eventSourceId: string,
    externalEventIds: string[],
  ): Promise<Set<string>> {
    const uniqueIds = Array.from(new Set(externalEventIds.filter((id) => id.length > 0)));
    if (uniqueIds.length === 0) {
      return new Set<string>();
    }

    const existing = await prisma.normalized_events.findMany({
      where: {
        event_source_id: eventSourceId,
        external_event_id: { in: uniqueIds },
      },
      select: { external_event_id: true },
    });

    return new Set(
      existing
        .map((row) => row.external_event_id)
        .filter((value): value is string => typeof value === 'string' && value.length > 0),
    );
  },

  /** Creates a new ingestion batch record in PROCESSING state before validating/inserting events. */
  async createIngestionBatch(params: CreateBatchParams) {
    const isFile = params.ingestionMethod === 'FILE';
    const fileName = isFile
      ? params.fileName && params.fileName.trim().length > 0
        ? params.fileName.trim()
        : 'events_import.json'
      : params.fileName ?? null;
    const fileFormat = isFile
      ? params.fileFormat && params.fileFormat.trim().length > 0
        ? params.fileFormat.trim()
        : 'JSON'
      : params.fileFormat ?? null;

    return prisma.event_ingestion_batches.create({
      data: {
        event_source_id: params.eventSourceId,
        ingestion_method: params.ingestionMethod,
        event_family: params.eventFamily ?? null,
        file_name: fileName,
        file_format: fileFormat,
        total_records: params.totalRecords,
        status: 'PROCESSING',
        started_at: new Date(),
        created_by: params.userId ?? null,
      },
      select: {
        id: true,
        event_source_id: true,
        file_name: true,
        file_format: true,
        total_records: true,
        status: true,
        started_at: true,
        created_at: true,
      },
    });
  },

  /**
   * Resolves auto-mappings outside the transaction, then atomically persists valid normalized_events,
   * event_entity_mappings, invalid_events, and finalizes the batch status (COMPLETED / PARTIALLY_COMPLETED / FAILED).
   */
  async saveBatchResults(
    batchId: string,
    eventSourceId: string,
    validRecords: ValidatedEventRecord[],
    invalidRecords: InvalidEventRecord[],
  ) {
    const eventsWithId = validRecords.map((item) => ({
      ...item,
      id: randomUUID(),
    }));
    // Resolve candidates before opening the interactive transaction. This lookup
    // uses the shared Prisma client and must not compete with the transaction for
    // the same small development connection pool.
    const autoMappingResult = await eventAutoMappingService.resolveAutoMappings(
      eventsWithId.map((event) => ({
        id: event.id,
        accountIdentifier: event.accountIdentifier,
        deviceIdentifier: event.deviceIdentifier,
        sourceIp: event.sourceIp,
        destinationIp: event.destinationIp,
      })),
    );

    return prisma.$transaction(async (tx) => {
      const raceDuplicateInvalids: InvalidEventRecord[] = [];
      let acceptedCount = 0;

      // 1. Insert valid normalized events
      if (eventsWithId.length > 0) {
        const normalizedData: Prisma.normalized_eventsCreateManyInput[] = eventsWithId.map((item) => {
          const payload = (item.normalizedPayload ?? item) as unknown as Prisma.InputJsonValue;
          const mappingStatus = autoMappingResult.mappingStatusMap.get(item.id) ?? 'UNMAPPED';
          const normalizedExternalId =
            item.externalEventId && item.externalEventId.length > 0 ? item.externalEventId : null;
          return {
            id: item.id,
            event_source_id: eventSourceId,
            ingestion_batch_id: batchId,
            external_event_id: normalizedExternalId,
            event_family: item.eventFamily,
            event_type: item.eventType,
            occurred_at: item.occurredAtDate,
            account_identifier: item.accountIdentifier ?? null,
            source_ip: item.sourceIp ?? null,
            destination_ip: item.destinationIp ?? null,
            device_identifier: item.deviceIdentifier ?? null,
            severity: item.severity ?? null,
            mapping_status: mappingStatus,
            normalized_payload: payload,
          };
        });

        // Use createMany with skipDuplicates to stay resilient under concurrent duplicate imports
        await tx.normalized_events.createMany({
          data: normalizedData,
          skipDuplicates: true,
        });

        // Query actually persisted event IDs so entity mappings never reference skipped duplicate rows (FK fk_event_mapping_event)
        const insertedRows = await tx.normalized_events.findMany({
          where: { id: { in: eventsWithId.map((item) => item.id) } },
          select: { id: true },
        });
        const insertedIdSet = new Set(insertedRows.map((row) => row.id));
        acceptedCount = insertedIdSet.size;

        for (const item of eventsWithId) {
          if (!insertedIdSet.has(item.id)) {
            raceDuplicateInvalids.push({
              recordIndex: item.recordIndex ?? 0,
              eventFamily: item.eventFamily,
              errorCode: 'DUPLICATE_EVENT',
              errorMessage: `Duplicate externalEventId (${item.externalEventId ?? 'unknown'}) already exists for this event source`,
              receivedPayload: item.rawPayload ?? { ...item },
            });
          }
        }

        // Insert auto-generated entity mappings strictly for newly inserted events
        const safeMappings = autoMappingResult.mappingsToCreate.filter((mapping) =>
          insertedIdSet.has(mapping.event_id),
        );
        if (safeMappings.length > 0) {
          await tx.event_entity_mappings.createMany({
            data: safeMappings,
          });
        }
      }

      // 2. Insert invalid events (including any concurrent duplicate skips)
      const allInvalidRecords = [...invalidRecords, ...raceDuplicateInvalids];
      if (allInvalidRecords.length > 0) {
        const invalidData: Prisma.invalid_eventsCreateManyInput[] = allInvalidRecords.map((inv) => ({
          event_source_id: eventSourceId,
          ingestion_batch_id: batchId,
          event_family: inv.eventFamily ?? null,
          record_index: inv.recordIndex,
          error_code: (inv.errorCode || 'UNKNOWN_ERROR').slice(0, 100),
          error_message: inv.errorMessage || 'Validation failed',
          received_payload: (inv.receivedPayload && typeof inv.receivedPayload === 'object'
            ? inv.receivedPayload
            : { raw: String(inv.receivedPayload) }) as unknown as Prisma.InputJsonValue,
        }));

        await tx.invalid_events.createMany({
          data: invalidData,
        });
      }

      // 3. Determine final status
      let finalStatus: ingestion_batch_status;
      if (allInvalidRecords.length === 0) {
        finalStatus = 'COMPLETED';
      } else if (acceptedCount === 0) {
        finalStatus = 'FAILED';
      } else {
        finalStatus = 'PARTIALLY_COMPLETED';
      }

      const completedAt = new Date();

      const updatedBatch = await tx.event_ingestion_batches.update({
        where: { id: batchId },
        data: {
          accepted_records: acceptedCount,
          rejected_records: allInvalidRecords.length,
          status: finalStatus,
          completed_at: completedAt,
        },
        select: {
          id: true,
          event_source_id: true,
          file_name: true,
          file_format: true,
          total_records: true,
          accepted_records: true,
          rejected_records: true,
          status: true,
          started_at: true,
          completed_at: true,
        },
      });

      return updatedBatch;
    }, { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 20_000 });
  },

  /** Marks an ingestion batch as FAILED when batch persistence throws an unexpected error. */
  markBatchFailed(batchId: string) {
    return prisma.event_ingestion_batches.update({
      where: { id: batchId },
      data: { status: 'FAILED', completed_at: new Date() },
      select: { id: true },
    });
  },

  /** Loads a single ingestion batch with its source name and creator profile. */
  async findBatchById(batchId: string) {
    return prisma.event_ingestion_batches.findUnique({
      where: { id: batchId },
      select: {
        id: true,
        event_source_id: true,
        ingestion_method: true,
        event_family: true,
        file_name: true,
        file_format: true,
        total_records: true,
        accepted_records: true,
        rejected_records: true,
        status: true,
        started_at: true,
        completed_at: true,
        created_by: true,
        created_at: true,
        event_sources: {
          select: {
            id: true,
            name: true,
          },
        },
        users: {
          select: {
            id: true,
            email: true,
            full_name: true,
          },
        },
      },
    });
  },

  /** Queries a paginated, filterable list of invalid event records belonging to one import batch. */
  async findInvalidEventsByBatchId(
    batchId: string,
    params: { page: number; limit: number; errorCode?: string | undefined; q?: string | undefined },
  ) {
    const { page, limit, errorCode, q } = params;
    const skip = (page - 1) * limit;

    const where: Prisma.invalid_eventsWhereInput = {
      ingestion_batch_id: batchId,
      ...(errorCode ? { error_code: errorCode } : {}),
      ...(q
        ? {
            OR: [
              { error_message: { contains: q, mode: 'insensitive' } },
              { error_code: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.invalid_events.findMany({
        where,
        skip,
        take: limit,
        orderBy: { record_index: 'asc' },
        select: {
          id: true,
          ingestion_batch_id: true,
          event_source_id: true,
          event_family: true,
          record_index: true,
          error_code: true,
          error_message: true,
          received_payload: true,
          created_at: true,
        },
      }),
      prisma.invalid_events.count({ where }),
    ]);

    return { items, total };
  },

  /** Queries paginated import batch history for a specific event source ordered by newest first. */
  async findBatchesBySourceId(sourceId: string, params: { page: number; limit: number }) {
    const { page, limit } = params;
    const skip = (page - 1) * limit;

    const where: Prisma.event_ingestion_batchesWhereInput = {
      event_source_id: sourceId,
    };

    const [items, total] = await Promise.all([
      prisma.event_ingestion_batches.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        select: {
          id: true,
          event_source_id: true,
          ingestion_method: true,
          event_family: true,
          file_name: true,
          file_format: true,
          total_records: true,
          accepted_records: true,
          rejected_records: true,
          status: true,
          started_at: true,
          completed_at: true,
          created_by: true,
          created_at: true,
          event_sources: {
            select: {
              id: true,
              name: true,
            },
          },
          users: {
            select: {
              id: true,
              email: true,
              full_name: true,
            },
          },
        },
      }),
      prisma.event_ingestion_batches.count({ where }),
    ]);

    return { items, total };
  },
};
