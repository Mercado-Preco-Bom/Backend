import { prisma } from '../lib/prisma';

const DEFAULT_RETENTION_DAYS = 45;
const MIN_RETENTION_DAYS = 7;
const BATCH_SIZE = 5000;
const MAX_BATCHES_PER_RUN = 20;
const STARTUP_DELAY_MS = 30 * 1000;
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

let isCleaning = false;
let cleanupStarted = false;

function getRetentionDays(): number {
  const parsed = Number(process.env.TRACK_RETENTION_DAYS);
  if (Number.isFinite(parsed) && parsed >= MIN_RETENTION_DAYS) {
    return Math.floor(parsed);
  }
  return DEFAULT_RETENTION_DAYS;
}

export async function cleanupOldTrackPoints(): Promise<number> {
  if (isCleaning) return 0;
  isCleaning = true;

  let totalDeleted = 0;

  try {
    const retentionDays = getRetentionDays();
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
      const oldPoints = await prisma.deliveryTrackPoint.findMany({
        where: { recordedAt: { lt: cutoff } },
        select: { id: true },
        take: BATCH_SIZE,
      });

      if (oldPoints.length === 0) break;

      const result = await prisma.deliveryTrackPoint.deleteMany({
        where: { id: { in: oldPoints.map((p) => p.id) } },
      });

      totalDeleted += result.count;

      if (oldPoints.length < BATCH_SIZE) break;
    }

    if (totalDeleted > 0) {
      console.log(
        `Limpeza automática: ${totalDeleted} pontos de GPS anteriores a ${retentionDays} dias removidos.`,
      );
    }

    return totalDeleted;
  } catch (error) {
    console.error('Erro na limpeza automática de DeliveryTrackPoint:', error);
    return totalDeleted;
  } finally {
    isCleaning = false;
  }
}

export function startTrackPointCleanupJob(): void {
  if (cleanupStarted) return;
  cleanupStarted = true;

  const initialTimer = setTimeout(() => {
    void cleanupOldTrackPoints();
  }, STARTUP_DELAY_MS);
  initialTimer.unref();

  const recurringTimer = setInterval(() => {
    void cleanupOldTrackPoints();
  }, CLEANUP_INTERVAL_MS);
  recurringTimer.unref();
}
