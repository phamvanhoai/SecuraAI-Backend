import { prisma } from '../../database/prisma.js';
import type { IncidentAssetOptionsQuery } from './dto/link-incident-asset.dto.js';
import { requireIncidentHandler } from './incident-handler-authorization.js';

export const incidentAssetsRepository = {
  // Load the account fields required for service authorization.
  findActor(userId: string) {
    return prisma.users.findUnique({
      where: { id: userId },
      select: { role: true, status: true },
    });
  },

  // Load the incident state before listing or changing asset links.
  findIncident(incidentId: string) {
    return prisma.incidents.findUnique({
      where: { id: incidentId },
      select: { id: true, incident_code: true, title: true, status: true },
    });
  },

  // Confirm that the selected asset exists and remains active.
  findActiveAsset(assetId: string) {
    return prisma.assets.findFirst({
      where: { id: assetId, status: 'ACTIVE' },
      select: { id: true, asset_code: true, name: true, criticality: true },
    });
  },

  // Query active assets and mark which ones are already linked to the incident.
  async findOptions(incidentId: string, query: IncidentAssetOptionsQuery) {
    const relationshipFilter =
      query.scope === 'linked'
        ? { some: { incident_id: incidentId } }
        : { none: { incident_id: incidentId } };
    const where = {
      status: 'ACTIVE' as const,
      incident_assets: relationshipFilter,
      ...(query.q
        ? {
            OR: [
              { asset_code: { contains: query.q, mode: 'insensitive' as const } },
              { name: { contains: query.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [incident, assets, total] = await Promise.all([
      this.findIncident(incidentId),
      prisma.assets.findMany({
        where,
        select: {
          id: true,
          asset_code: true,
          name: true,
          asset_type: true,
          criticality: true,
          incident_assets: {
            where: { incident_id: incidentId },
            select: { linked_at: true },
          },
        },
        orderBy: [{ asset_code: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.assets.count({ where }),
    ]);
    return { incident, assets, total };
  },

  // Insert the many-to-many incident-asset relationship and return its summary.
  link(incidentId: string, assetId: string, linkedBy: string) {
    return prisma.$transaction(async (transaction) => {
      const incident = await transaction.incidents.findUnique({
        where: { id: incidentId },
        select: { handler_user_id: true, status: true },
      });
      if (!incident) return null;
      requireIncidentHandler(incident.handler_user_id, linkedBy);
      if (incident.status === 'CLOSED') return 'CLOSED' as const;
      return transaction.incident_assets.create({
        data: { incident_id: incidentId, asset_id: assetId, linked_by: linkedBy },
        select: {
          linked_at: true,
          incidents: { select: { id: true, incident_code: true, title: true } },
          assets: { select: { id: true, asset_code: true, name: true, criticality: true } },
        },
      });
    });
  },

  // Remove one existing incident-to-asset relationship.
  unlink(incidentId: string, assetId: string, actorUserId: string) {
    return prisma.$transaction(async (transaction) => {
      const incident = await transaction.incidents.findUnique({
        where: { id: incidentId },
        select: { handler_user_id: true, status: true },
      });
      if (!incident) return null;
      requireIncidentHandler(incident.handler_user_id, actorUserId);
      if (incident.status === 'CLOSED') return 'CLOSED' as const;
      return transaction.incident_assets.deleteMany({
        where: { incident_id: incidentId, asset_id: assetId },
      });
    });
  },
};
