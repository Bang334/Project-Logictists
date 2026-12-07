import type { TrackingScope } from './gps.boundary';
import { verifyPhoto } from './photo-validation';

export interface PhotoTarget extends TrackingScope {
  stopId: string;
  taskId: string;
  packageId: string;
  allocationId: string;
  expectedTripVersion: number;
  expectedAssignmentVersion: number;
}

export interface PhotoClaim {
  mime: string;
  size: number;
  sha256: string;
}

export interface PhotoProofReceipt {
  evidenceId: string;
  sha256: string;
  verifiedAt: string;
}

export interface PhotoProofRepository {
  // The adapter must check owner, active session, execution, task chain, versions,
  // and return an exact prior receipt only after rechecking current authority.
  checkUpload(target: PhotoTarget, key: string, claim: PhotoClaim, replaceId?: string): Promise<PhotoProofReceipt | null>;
  // Recheck authority and replacement scope under transaction locks. Supersede
  // the previous proof only once the new private object and receipt are durable.
  finalizeVerified(input: {
    target: PhotoTarget; key: string; claim: PhotoClaim; objectKey: string; replaceId?: string;
  }): Promise<PhotoProofReceipt>;
}

export interface PrivatePhotoStorage {
  stageVerified(bytes: Buffer, claim: PhotoClaim): Promise<{ objectKey: string }>;
}

export class ScopedPhotoService {
  constructor(private readonly proofs: PhotoProofRepository, private readonly storage: PrivatePhotoStorage,
    private readonly maxBytes: number) {}

  async upload(target: PhotoTarget, key: string, bytes: Buffer, claim: PhotoClaim, replaceId?: string) {
    const verified = verifyPhoto(bytes, claim, this.maxBytes);
    const prior = await this.proofs.checkUpload(target, key, verified, replaceId);
    if (prior) return prior;
    // The storage adapter owns expiry/cleanup for any orphan left by failed finalize.
    const { objectKey } = await this.storage.stageVerified(bytes, verified);
    return this.proofs.finalizeVerified({ target, key, claim: verified, objectKey, replaceId });
  }
}
