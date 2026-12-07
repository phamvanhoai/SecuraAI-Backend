import { AppError } from '../../common/errors/app-error.js';
import type {
  IncidentControlOptionsQuery,
  LinkIncidentControlInput,
} from './dto/link-incident-control.dto.js';
import { incidentControlsRepository } from './incident-controls.repository.js';

// Require an active Security Officer for incident-control operations.
async function requireSecurityOfficer(userId: string) {
  const actor = await incidentControlsRepository.findActor(userId);
  if (!actor || actor.status !== 'ACTIVE')
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
  if (actor.role !== 'SECURITY_OFFICER')
    throw new AppError(403, 'FORBIDDEN', 'Security Officer role required');
}

// Map a security control and link state into the public response.
const controlResponse = (control: {
  id: string;
  control_code: string;
  name: string;
  applicability: string;
  implementation_status: string;
}) => ({
  id: control.id,
  controlCode: control.control_code,
  name: control.name,
  applicability: control.applicability.toLowerCase(),
  implementationStatus: control.implementation_status.toLowerCase(),
});

export const incidentControlsService = {
  // Load controls according to the validated link-state and search filters.
  async options(userId: string, incidentId: string, query: IncidentControlOptionsQuery) {
    await requireSecurityOfficer(userId);
    const { incident, controls, total } = await incidentControlsRepository.findOptions(
      incidentId,
      query,
    );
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
      controls: controls.map((control) => ({
        ...controlResponse(control),
        linked: control.incident_controls.length > 0,
      })),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit)),
      },
    };
  },
  // Link Incident to Control after checking the actor, incident state and control.
  async link(userId: string, incidentId: string, input: LinkIncidentControlInput) {
    await requireSecurityOfficer(userId);
    const [incident, control] = await Promise.all([
      incidentControlsRepository.findIncident(incidentId),
      incidentControlsRepository.findControl(input.controlId),
    ]);
    if (!incident) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
    if (incident.status === 'CLOSED')
      throw new AppError(409, 'INCIDENT_CLOSED', 'Closed incidents are read-only');
    if (!control) throw new AppError(404, 'CONTROL_NOT_FOUND', 'Security control not found');
    try {
      const link = await incidentControlsRepository.link(incidentId, input.controlId, userId);
      if (!link) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
      if (link === 'CLOSED')
        throw new AppError(409, 'INCIDENT_CLOSED', 'Closed incidents are read-only');
      return {
        incident: {
          id: link.incidents.id,
          incidentCode: link.incidents.incident_code,
          title: link.incidents.title,
        },
        control: controlResponse(link.security_controls),
        linkedAt: link.linked_at,
      };
    } catch (error: unknown) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002')
        throw new AppError(
          409,
          'INCIDENT_CONTROL_ALREADY_LINKED',
          'Control is already linked to this incident',
        );
      throw error;
    }
  },
  // Validate the incident and remove one linked control.
  async unlink(userId: string, incidentId: string, controlId: string) {
    await requireSecurityOfficer(userId);
    const incident = await incidentControlsRepository.findIncident(incidentId);
    if (!incident) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
    const result = await incidentControlsRepository.unlink(incidentId, controlId, userId);
    if (!result) throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Incident not found');
    if (result === 'CLOSED')
      throw new AppError(409, 'INCIDENT_CLOSED', 'Closed incidents are read-only');
    if (result.count === 0)
      throw new AppError(
        404,
        'INCIDENT_CONTROL_LINK_NOT_FOUND',
        'Control is not linked to this incident',
      );
  },
};
