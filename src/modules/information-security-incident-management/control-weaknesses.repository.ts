import { prisma } from '../../database/prisma.js';
import { requireIncidentHandler } from './incident-handler-authorization.js';
export const controlWeaknessesRepository = {
  // Load the account fields required for service authorization.
  findActor(userId: string) {
    return prisma.users.findUnique({ where: { id: userId }, select: { role: true, status: true } });
  },
  // Load the incident before reading or recording its control weaknesses.
  findIncident(incidentId: string) {
    return prisma.incidents.findUnique({
      where: { id: incidentId },
      select: {
        id: true,
        incident_code: true,
        title: true,
        status: true,
        handler_user_id: true,
      },
    });
  },
  // Confirm that the control is already linked to this incident.
  findLinkedControl(incidentId: string, controlId: string) {
    return prisma.incident_controls.findUnique({
      where: { incident_id_control_id: { incident_id: incidentId, control_id: controlId } },
      select: {
        security_controls: {
          select: { id: true, control_code: true, name: true, implementation_status: true },
        },
      },
    });
  },
  // Return linked controls and their current open-weakness state.
  async findOptions(incidentId: string) {
    const [incident, links] = await Promise.all([
      this.findIncident(incidentId),
      prisma.incident_controls.findMany({
        where: { incident_id: incidentId },
        select: {
          security_controls: {
            select: { id: true, control_code: true, name: true, implementation_status: true },
          },
          incidents: {
            select: {
              control_findings: {
                where: {
                  finding_type: 'CONTROL_WEAKNESS',
                  status: { in: ['OPEN', 'UNDER_REVIEW'] },
                },
                select: { control_id: true },
              },
            },
          },
        },
        orderBy: { security_controls: { control_code: 'asc' } },
        take: 200,
      }),
    ]);
    return { incident, links };
  },
  // Detect an existing open weakness to prevent duplicate records.
  findOpenWeakness(incidentId: string, controlId: string) {
    return prisma.control_findings.findFirst({
      where: {
        incident_id: incidentId,
        control_id: controlId,
        finding_type: 'CONTROL_WEAKNESS',
        status: { in: ['OPEN', 'UNDER_REVIEW'] },
      },
      select: { id: true },
    });
  },
  // Return one page of weaknesses previously recorded for the incident.
  async listHistory(incidentId: string, page: number, limit: number) {
    const where = { incident_id: incidentId, finding_type: 'CONTROL_WEAKNESS' as const };
    const [items, total] = await Promise.all([
      prisma.control_findings.findMany({
        where,
        select: {
          id: true,
          severity: true,
          description: true,
          status: true,
          identified_at: true,
          resolved_at: true,
          security_controls: { select: { id: true, control_code: true, name: true } },
          users: { select: { id: true, full_name: true } },
        },
        orderBy: [{ identified_at: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.control_findings.count({ where }),
    ]);
    return { items, total };
  },
  // Insert one control finding with foreign keys to the incident and control.
  create(
    incidentId: string,
    actorId: string,
    input: { controlId: string; severity: string; description: string },
  ) {
    return prisma.$transaction(async (transaction) => {
      const incident = await transaction.incidents.findUnique({
        where: { id: incidentId },
        select: { handler_user_id: true, status: true },
      });
      if (!incident) return null;
      requireIncidentHandler(incident.handler_user_id, actorId);
      if (incident.status === 'CLOSED') return 'CLOSED' as const;
      return transaction.control_findings.create({
        data: {
          control_id: input.controlId,
          finding_type: 'CONTROL_WEAKNESS',
          severity: input.severity,
          description: input.description,
          source: 'INCIDENT',
          incident_id: incidentId,
          identified_by: actorId,
        },
        select: {
          id: true,
          finding_type: true,
          severity: true,
          description: true,
          source: true,
          status: true,
          identified_at: true,
          incidents: { select: { id: true, incident_code: true, title: true } },
          security_controls: {
            select: { id: true, control_code: true, name: true, implementation_status: true },
          },
        },
      });
    });
  },
};
