import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { validateAssignmentResponse, HubDriverService } from './driver.service';
import { driverIdentity, singleOwner } from './driver.scope';
import { GpsBatchDto, normalizeGpsBatch, ScopedGpsService, TrackingAuthorization } from './gps.boundary';
import { ScopedPhotoService } from './photo.boundary';
import { verifyPhoto } from './photo-validation';
import { projectStop } from './driver.projection';

const actor = { id: 'u', sessionId: 's', username: 'driver', fullName: 'Driver', role: 'DRIVER' as const,
  grants: [{ role: 'DRIVER', scopeType: 'BRANCH' as const, branchId: 'b', permissions: ['driver.assignments.read'] }] };
const scope = { ownerId: 'u', sessionId: 's', assignmentId: 'a', tripId: 't', executionId: 'x' };
const now = new Date('2026-12-07T10:00:10Z');
const lease: TrackingAuthorization = { ...scope, startedAt: new Date('2026-12-07T10:00:00Z'),
  expiresAt: new Date('2026-12-07T10:01:00Z'), revokedAt: null };
const sample = { sequence: '1', measuredAt: '2026-12-07T10:00:01Z', latitude: 10.1, longitude: 106.1 };
const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZFoAAAAASUVORK5CYII=', 'base64');

describe('Hub Driver independent scope', () => {
  it('fails closed for missing, wrong-owner and ambiguous PRIMARY', () => {
    expect(singleOwner([{ driverId: 'a' }], 'a')).toEqual({ driverId: 'a' });
    for (const rows of [[], [{ driverId: 'b' }], [{ driverId: 'a' }, { driverId: 'b' }]]) {
      expect(() => singleOwner(rows, 'a')).toThrow(NotFoundException);
    }
  });

  it('denies Dispatcher without looking up Driver and requires a real Driver link', async () => {
    const findUnique = jest.fn().mockResolvedValue(null);
    const db = { driver: { findUnique } } as unknown as Parameters<typeof driverIdentity>[0];
    await expect(driverIdentity(db, { ...actor, role: 'DISPATCHER' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(findUnique).not.toHaveBeenCalled();
    await expect(driverIdentity(db, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u', user: { active: true, role: 'DRIVER' } } }));
  });

  it('checks reason rules for Accept/Reject', () => {
    const version = { expectedAssignmentVersion: 1, expectedTripVersion: 2 };
    expect(validateAssignmentResponse({ ...version, decision: 'ACCEPT' })).toBeNull();
    expect(validateAssignmentResponse({ ...version, decision: 'REJECT', reason: ' late ' })).toBe('late');
    expect(() => validateAssignmentResponse({ ...version, decision: 'REJECT', reason: ' ' })).toThrow(BadRequestException);
    expect(() => validateAssignmentResponse({ ...version, decision: 'ACCEPT', reason: ' unexpected ' })).toThrow(BadRequestException);
  });

  it('requires the indicated receipt to exist after the transaction returned', async () => {
    const findFirst = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ result: { commandId: 'c' } });
    const db = { processedCommand: { findFirst } } as unknown as ConstructorParameters<typeof HubDriverService>[0];
    const commands = { run: jest.fn().mockResolvedValue({ commandId: 'c' }) } as unknown as ConstructorParameters<typeof HubDriverService>[1];
    const service = new HubDriverService(db, commands, {} as ConstructorParameters<typeof HubDriverService>[2],
      {} as ConstructorParameters<typeof HubDriverService>[3], {} as ConstructorParameters<typeof HubDriverService>[4],
      {} as ConstructorParameters<typeof HubDriverService>[5]);
    const dto = { decision: 'ACCEPT' as const, expectedAssignmentVersion: 1, expectedTripVersion: 2 };
    await expect(service.respond(actor, 't', 'a', dto, 'repeat-key-00000000')).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.respond(actor, 't', 'a', dto, 'repeat-key-00000000')).resolves.toEqual({ commandId: 'c' });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'c', actorUserId: 'u' }) }));
  });

  it('retains only warehouse evidence for the scoped stop packages and matching location', () => {
    const row = {
      id: 'stop', locationId: 'warehouse',
      tasks: [{ id: 'one', action: 'UNLOAD', package: { id: 'p' }, allocation: { id: 'x', tripId: 'foreign', packageId: 'p' } }],
      warehouseReceipts: [
        { id: 'good', locationId: 'warehouse', receivedAt: now, items: [{ packageId: 'foreign' }, { packageId: 'p' }] },
        { id: 'bad', locationId: 'other', receivedAt: now, items: [{ packageId: 'p' }] },
      ],
    } as unknown as Parameters<typeof projectStop>[0];
    expect(projectStop(row, 't')).toMatchObject({ tasks: [{ allocation: null }],
      warehouseReceipts: [{ id: 'good', items: [{ packageId: 'p' }] }] });
  });
});

describe('Hub Driver GPS and PHOTO validation boundaries', () => {
  it.each([0, 429, 4999, 5000])('accepts measuredAt at server time +%i ms and preserves both timestamps', offset => {
    const measuredAt = new Date(now.getTime() + offset);
    const batch = { samples: [sample, { ...sample, sequence: '2', measuredAt: measuredAt.toISOString() }] };

    expect(normalizeGpsBatch(scope, lease, batch, now)).toEqual([
      { ...sample, sequence: 1n, measuredAt: new Date(sample.measuredAt), receivedAt: now },
      { ...sample, sequence: 2n, measuredAt, receivedAt: now },
    ]);
  });

  it.each(['invalid', new Date(now.getTime() + 5001).toISOString(),
    new Date(lease.startedAt.getTime() - 1).toISOString()])('rejects a batch containing measuredAt %s', measuredAt => {
    const batch = { samples: [sample, { ...sample, sequence: '2', measuredAt }] };
    expect(() => normalizeGpsBatch(scope, lease, batch, now)).toThrow(BadRequestException);
  });

  it('keeps the inclusive 24-hour lower bound and rejects expired leases', () => {
    const boundary = new Date(now.getTime() - 86_400_000);
    const olderLease = { ...lease, startedAt: new Date(boundary.getTime() - 1) };

    expect(normalizeGpsBatch(scope, olderLease, { samples: [{ ...sample, measuredAt: boundary.toISOString() }] }, now))
      .toMatchObject([{ measuredAt: boundary, receivedAt: now }]);
    expect(() => normalizeGpsBatch(scope, olderLease, {
      samples: [{ ...sample, measuredAt: olderLease.startedAt.toISOString() }],
    }, now)).toThrow(BadRequestException);
    expect(() => normalizeGpsBatch(scope, { ...lease, expiresAt: now }, { samples: [sample] }, now))
      .toThrow(ForbiddenException);
  });

  it('validates a batch payload before repository use', async () => {
    expect(await validate(plainToInstance(GpsBatchDto, { samples: [sample] }))).toHaveLength(0);
    expect(await validate(plainToInstance(GpsBatchDto, { samples: [{ ...sample, latitude: 100, measuredAt: '2026-12-07' }] }))).not.toHaveLength(0);
  });

  it('requires exact authorized session, rejects duplicate sequence in a batch, and preserves repository replay outcome', async () => {
    const repository = { persistAuthorized: jest.fn().mockResolvedValue([{ sequence: '1', outcome: 'DUPLICATE' }]),
      latestAuthorized: jest.fn().mockResolvedValue(null) };
    const service = new ScopedGpsService(repository);
    expect(() => service.ingest({ ...scope, ownerId: 'other' }, lease, { samples: [sample] }, now)).toThrow(ForbiddenException);
    expect(() => service.ingest(scope, { ...lease, revokedAt: now }, { samples: [sample] }, now)).toThrow(ForbiddenException);
    expect(() => service.ingest(scope, lease, { samples: [sample, sample] }, now)).toThrow(BadRequestException);
    expect(repository.persistAuthorized).not.toHaveBeenCalled();
    await expect(service.ingest(scope, lease, { samples: [sample] }, now)).resolves.toEqual([{ sequence: '1', outcome: 'DUPLICATE' }]);
    expect(repository.persistAuthorized).toHaveBeenCalledWith(scope, [expect.objectContaining({ sequence: 1n, receivedAt: now })]);
  });


  it('reports freshness from measured time and serializes the BigInt sequence', async () => {
    const repository = { persistAuthorized: jest.fn(), latestAuthorized: jest.fn().mockResolvedValue({
      ...sample, sequence: 1n, measuredAt: new Date(sample.measuredAt), receivedAt: now,
    }) };
    const service = new ScopedGpsService(repository);
    await expect(service.latest(scope, now, 5000)).resolves.toMatchObject({ sequence: '1', freshness: 'STALE' });
    await expect(service.latest(scope, now, 10000)).resolves.toMatchObject({ freshness: 'FRESH' });
  });

  it('checks bytes, byte count, MIME, SHA-256 and size cap before any storage operation', () => {
    const buffer = photo;
    const claim = { mime: 'image/png', size: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') };
    expect(verifyPhoto(buffer, claim, 100)).toEqual(claim);
    expect(() => verifyPhoto(buffer, { ...claim, sha256: '0'.repeat(64) }, 100)).toThrow(BadRequestException);
    expect(() => verifyPhoto(buffer, { ...claim, mime: 'image/jpeg' }, 100)).toThrow(BadRequestException);
    expect(() => verifyPhoto(buffer, { ...claim, size: 1 }, 100)).toThrow(BadRequestException);
    expect(() => verifyPhoto(buffer, claim, 1)).toThrow(BadRequestException);
  });
});


describe('Scoped PHOTO workflow boundary', () => {
  it('skips storage on authoritative exact replay and surfaces finalize failure', async () => {
    const target = { ...scope, stopId: 'stop', taskId: 'task', packageId: 'package', allocationId: 'allocation',
      expectedTripVersion: 1, expectedAssignmentVersion: 1 };
    const bytes = photo;
    const claim = { mime: 'image/png', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    const receipt = { evidenceId: 'proof', verifiedAt: now.toISOString(), sha256: claim.sha256 };
    const proofs = { checkUpload: jest.fn().mockResolvedValueOnce(receipt).mockResolvedValueOnce(null),
      finalizeVerified: jest.fn().mockRejectedValue(new Error('COMMIT_NOT_CONFIRMED')) };
    const storage = { stageVerified: jest.fn().mockResolvedValue({ objectKey: 'private-key' }) };
    const service = new ScopedPhotoService(proofs, storage, 100);
    await expect(service.upload(target, 'key', bytes, claim)).resolves.toEqual(receipt);
    expect(storage.stageVerified).not.toHaveBeenCalled();
    await expect(service.upload(target, 'new-key', bytes, claim, 'previous')).rejects.toThrow('COMMIT_NOT_CONFIRMED');
    expect(proofs.finalizeVerified).toHaveBeenCalledWith({ target, key: 'new-key', claim, objectKey: 'private-key', replaceId: 'previous' });
  });
});
