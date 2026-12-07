import { AppError } from '../../common/errors/app-error.js';
import type {
  IncidentRiskOptionsQuery,
  LinkIncidentRiskInput,
} from './dto/link-incident-risk.dto.js';
import { incidentRisksRepository } from './incident-risks.repository.js';
// Require an active Security Officer for incident-risk operations.
async function requireSecurityOfficer(userId: string) {
  const actor = await incidentRisksRepository.findActor(userId);
  if (!actor || actor.status !== 'ACTIVE')
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
  if (actor.role !== 'SECURITY_OFFICER')
    throw new AppError(403, 'FORBIDDEN', 'Security Officer role required');
}
// Map an existing risk and link state into the public response.
const riskResponse = (risk: {
  id: string;
  risk_code: string;
  title: string;
  status: string;
  review_date: Date | null;
}) => ({
  id: risk.id,
  riskCode: risk.risk_code,
  title: risk.title,
  status: risk.status.toLowerCase(),
  reviewDate: risk.review_date,
});
export const incidentRisksService = {
  // Load risks according to the validated link-state and search filters.
  async options(userId: string, incidentId: string, query: IncidentRiskOptionsQuery) {
    await requireSecurityOfficer(userId);
    const { incident, risks, total } = await incidentRisksRepository.findOptions(incidentId, query);
    if (!incident) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
    if (incident.status === 'CLOSED')
      throw new AppError(409, 'INCIDENT_CLOSED', 'Closed incidents are read-only');
    return {
      incident: {
        id: incident.id,
        incidentCode: incident.incident_code,
        title: incident.title,
        status: incident.status.toLowerCase(),
      },
      risks: risks.map((risk) => ({
        ...riskResponse(risk),
        linked: risk.incident_risks.length > 0,
      })),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit)),
      },
    };
  },
  // Link Incident to Existing Risk after checking the actor, incident and risk.
  async link(userId: string, incidentId: string, input: LinkIncidentRiskInput) {
    await requireSecurityOfficer(userId);
    const [incident, risk] = await Promise.all([
      incidentRisksRepository.findIncident(incidentId),
      incidentRisksRepository.findRisk(input.riskId),
    ]);
    if (!incident) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
    if (incident.status === 'CLOSED')
      throw new AppError(409, 'INCIDENT_CLOSED', 'Closed incidents are read-only');
    if (!risk) throw new AppError(404, 'RISK_NOT_FOUND', 'Existing risk not found');
    try {
      const link = await incidentRisksRepository.link(incidentId, input.riskId, userId);
      if (!link) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
      if (link === 'CLOSED')
        throw new AppError(409, 'INCIDENT_CLOSED', 'Closed incidents are read-only');
      return {
        incident: {
          id: link.incidents.id,
          incidentCode: link.incidents.incident_code,
          title: link.incidents.title,
        },
        risk: riskResponse(link.risks),
        linkedAt: link.linked_at,
      };
    } catch (error: unknown) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002')
        throw new AppError(
          409,
          'INCIDENT_RISK_ALREADY_LINKED',
          'Risk is already linked to this incident',
        );
      throw error;
    }
  },
  // Validate the incident and remove one linked risk.
  async unlink(userId: string, incidentId: string, riskId: string) {
    await requireSecurityOfficer(userId);
    const incident = await incidentRisksRepository.findIncident(incidentId);
    if (!incident) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
    const result = await incidentRisksRepository.unlink(incidentId, riskId, userId);
    if (!result) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
    if (result === 'CLOSED')
      throw new AppError(409, 'INCIDENT_CLOSED', 'Closed incidents are read-only');
    if (result.count === 0)
      throw new AppError(
        404,
        'INCIDENT_RISK_LINK_NOT_FOUND',
        'Risk is not linked to this incident',
      );
  },
};
