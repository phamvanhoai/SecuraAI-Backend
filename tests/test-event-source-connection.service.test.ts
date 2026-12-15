import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/common/errors/app-error.js';
import { eventSourcesRepository } from '../src/modules/event-ingestion/event-sources.repository.js';
import { eventSourcesService } from '../src/modules/event-ingestion/event-sources.service.js';
import { wazuhConnectionTester } from '../src/modules/event-ingestion/connectors/wazuh-connection-tester.js';

vi.mock('../src/modules/event-ingestion/event-sources.repository.js', () => ({
  eventSourcesRepository: {
    findActor: vi.fn(),
    findById: vi.fn(),
  },
}));

vi.mock('../src/modules/event-ingestion/connectors/wazuh-connection-tester.js', () => ({
  wazuhConnectionTester: {
    testConnection: vi.fn(),
  },
}));

const userId = '9a9bf33a-02db-48e4-a8ad-90517278d7f2';

const mockDiagnosticResult = {
  connected: true,
  statusCode: 200,
  latencyMs: 145,
  message: 'Wazuh API connected and authenticated successfully',
  provider: 'wazuh',
  details: {
    title: 'Wazuh REST API',
    apiVersion: 'v4.8.0',
    hostname: 'wazuh-manager-01',
  },
  verifySslWarning: false,
};

describe('eventSourcesService.testConnection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('delegates to wazuhConnectionTester and returns diagnostic results for ADMIN', async () => {
    vi.mocked(eventSourcesRepository.findActor).mockResolvedValue({
      id: userId,
      role: 'ADMIN',
      status: 'ACTIVE',
    });
    vi.mocked(wazuhConnectionTester.testConnection).mockResolvedValue(mockDiagnosticResult);

    const result = await eventSourcesService.testConnection(userId, {
      endpoint: 'https://192.168.56.101:55000',
      username: 'wazuh-wui',
      password: 'password123',
      verifySsl: true,
      timeoutMs: 5000,
    });

    expect(result).toEqual(mockDiagnosticResult);
    expect(wazuhConnectionTester.testConnection).toHaveBeenCalledWith({
      endpoint: 'https://192.168.56.101:55000',
      username: 'wazuh-wui',
      password: 'password123',
      verifySsl: true,
      timeoutMs: 5000,
    });
  });

  it('rejects unauthorized actor roles', async () => {
    vi.mocked(eventSourcesRepository.findActor).mockResolvedValue({
      id: userId,
      role: 'EMPLOYEE',
      status: 'ACTIVE',
    });

    await expect(
      eventSourcesService.testConnection(userId, {
        endpoint: 'https://192.168.56.101:55000',
        verifySsl: true,
        timeoutMs: 5000,
      }),
    ).rejects.toThrow(AppError);
  });
});
