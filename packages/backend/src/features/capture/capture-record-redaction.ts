import { Prisma } from '@prisma/client';

export interface CaptureSourceReference {
  sourceEntityType: string | null;
  sourceEntityId: string | null;
}

export interface RedactedCaptureSourceIds {
  eventIds: string[];
  candidateIds: string[];
}

/**
 * Redact capture material linked to a deleted formal record. A multi-candidate
 * event remains available for unrelated candidates, but its original transcript
 * is removed and the affected candidate is hidden. A single-source event is
 * tombstoned once all of its candidates have been redacted.
 */
export async function redactCaptureSources(
  tx: Prisma.TransactionClient,
  teacherId: string,
  sources: readonly CaptureSourceReference[],
  at: Date,
): Promise<RedactedCaptureSourceIds> {
  const eventSourceIds = new Set(sources.flatMap(source =>
    source.sourceEntityType === 'CaptureEvent' && source.sourceEntityId ? [source.sourceEntityId] : []));
  const candidateSourceIds = new Set(sources.flatMap(source =>
    source.sourceEntityType === 'CaptureCandidate' && source.sourceEntityId ? [source.sourceEntityId] : []));
  if (eventSourceIds.size === 0 && candidateSourceIds.size === 0) return { eventIds: [], candidateIds: [] };

  const linkedCandidates = candidateSourceIds.size === 0 ? [] : await tx.captureCandidate.findMany({
    where: { teacherId, id: { in: [...candidateSourceIds] } }, select: { id: true, eventId: true },
  });
  const eventIds = [...new Set([...eventSourceIds, ...linkedCandidates.map(candidate => candidate.eventId)])].sort();
  if (eventIds.length === 0) return { eventIds: [], candidateIds: [] };

  await tx.$queryRaw(Prisma.sql`
    SELECT "id" FROM "CaptureEvent"
    WHERE "teacherId" = ${teacherId} AND "id" IN (${Prisma.join(eventIds)})
    ORDER BY "id" FOR UPDATE
  `);

  const candidateWhere: Prisma.CaptureCandidateWhereInput = {
    teacherId,
    OR: [
      ...(eventSourceIds.size ? [{ eventId: { in: [...eventSourceIds] } }] : []),
      ...(linkedCandidates.length ? [{ id: { in: linkedCandidates.map(candidate => candidate.id) } }] : []),
    ],
  };
  const candidates = await tx.captureCandidate.findMany({ where: candidateWhere, select: { id: true, eventId: true } });
  const candidateIds = [...new Set(candidates.map(candidate => candidate.id))].sort();
  const atEventIds = eventIds;

  await tx.captureEvent.updateMany({
    where: { teacherId, id: { in: atEventIds } },
    data: { rawText: null },
  });
  await tx.captureTask.updateMany({
    where: { teacherId, eventId: { in: atEventIds }, status: { in: ['queued', 'running'] } },
    data: { status: 'cancelled', retryable: false, completedAtTs: at, updatedAtTs: at },
  });
  if (candidateIds.length) {
    await tx.captureCandidate.updateMany({
      where: { teacherId, id: { in: candidateIds } },
      data: { payload: Prisma.DbNull, originalPayload: Prisma.DbNull, reviewStatus: 'rejected', confirmedRecordId: null,
        redactedAtTs: at, updatedAtTs: at },
    });
  }

  const fullyRedactedEventIds: string[] = [];
  for (const eventId of eventIds) {
    const remaining = await tx.captureCandidate.count({ where: { teacherId, eventId, redactedAtTs: null } });
    if (remaining === 0) fullyRedactedEventIds.push(eventId);
  }
  if (fullyRedactedEventIds.length) {
    await tx.captureEvent.updateMany({
      where: { teacherId, id: { in: fullyRedactedEventIds } },
      data: { redactedAtTs: at },
    });
  }

  return { eventIds, candidateIds };
}
