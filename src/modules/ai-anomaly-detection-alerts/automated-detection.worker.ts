import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { anomalyDetectionService } from './anomaly-detection.service.js';

let timer: NodeJS.Timeout | undefined;
let running = false;
let rerunRequested = false;
const scheduledCycleMs = Math.max(60_000, env.ANOMALY_AUTO_DETECTION_INTERVAL_MS);
// Keep each claimed batch small enough to finish within the 10-minute detection-job lease.
const automatedBatchSize = 20;

// Drain pending real-time events in batches while preventing overlapping cycles.
async function drainPendingEvents(): Promise<void> {
  if (!env.ANOMALY_AUTO_DETECTION_ENABLED) return;
  if (running) {
    rerunRequested = true;
    return;
  }

  running = true;
  try {
    do {
      rerunRequested = false;
      const result = await anomalyDetectionService.runAutomated({
        maxEvents: automatedBatchSize,
      });
      if (!result || result.eventsEvaluated < automatedBatchSize) break;
      rerunRequested = true;
    } while (rerunRequested);
  } catch (error: unknown) {
    logger.error(
      { err: error },
      'Automated anomaly detection failed; pending events remain available for retry',
    );
  } finally {
    running = false;
    if (rerunRequested) queueMicrotask(() => void drainPendingEvents());
  }
}

// Start the periodic in-process detection timer when the feature is enabled.
export function startAutomatedDetectionWorker(): void {
  if (!env.ANOMALY_AUTO_DETECTION_ENABLED || timer) return;
  timer = setInterval(() => queueMicrotask(() => void drainPendingEvents()), scheduledCycleMs);
  timer.unref();
  logger.info({ intervalMs: scheduledCycleMs }, 'Automated anomaly detection worker started');
}

// Stop the periodic in-process timer during application shutdown.
export function stopAutomatedDetectionWorker(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = undefined;
}
