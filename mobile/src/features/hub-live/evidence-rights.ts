export type Purpose = "HANDOVER" | "INCIDENT";
export type EvidenceRights = {
  canUploadHandoverPhoto: boolean;
  canReplaceHandoverPhoto: boolean;
  canReportDamage: boolean;
  canUploadIncidentPhoto: boolean;
  handoverProofId?: string;
  damageLockedReason?: string;
  handoverLockedReason?: string;
};

export function readRights(t: Record<string, unknown>): { rights?: EvidenceRights } {
  if (typeof t.canUploadHandoverPhoto !== "boolean" || typeof t.canReplaceHandoverPhoto !== "boolean" ||
      typeof t.canReportDamage !== "boolean" || typeof t.canUploadIncidentPhoto !== "boolean") return {};
  return { rights: {
    canUploadHandoverPhoto: t.canUploadHandoverPhoto, canReplaceHandoverPhoto: t.canReplaceHandoverPhoto,
    canReportDamage: t.canReportDamage, canUploadIncidentPhoto: t.canUploadIncidentPhoto,
    handoverProofId: typeof t.handoverProofId === "string" ? t.handoverProofId : undefined,
    damageLockedReason: typeof t.damageLockedReason === "string" ? t.damageLockedReason : undefined,
    handoverLockedReason: typeof t.handoverLockedReason === "string" ? t.handoverLockedReason.trim() : undefined,
  } };
}

export type EvidenceAccess = { rights?: EvidenceRights; action?: string; departedAt?: string | null };
export function damageBlock(t: EvidenceAccess) {
  if (!t.rights) return "Chưa xác minh được quyền báo hư. Hãy làm mới chuyến.";
  if (t.action !== "LOAD" && t.action !== "UNLOAD") return "Chưa rõ tác vụ của kiện.";
  if (!t.rights.canReportDamage) return proofMessage(t.rights.damageLockedReason) || "Máy chủ chưa cho phép báo hư cho kiện ở chặng này.";
}

export function photoBlock(t: EvidenceAccess, purpose: Purpose, replace: boolean) {
  if (!t.rights) return "Chưa xác minh được quyền tải ảnh. Hãy làm mới chuyến.";
  if (purpose === "INCIDENT") return damageBlock(t) ||
    (!t.rights.canUploadIncidentPhoto ? "Chưa thể gửi ảnh sự cố. Có thể báo hư không kèm ảnh." : undefined);
  if (t.departedAt || !(replace ? t.rights.canReplaceHandoverPhoto : t.rights.canUploadHandoverPhoto)) {
    return proofMessage(t.rights.handoverLockedReason) || (t.departedAt ? "Xe đã rời kho. Đã khóa ảnh bàn giao." :
      "Không được tải ảnh bàn giao ở bước này.");
  }
}

// Keep the original key for all v23 drafts and queued requests.
export function evidenceKey(parts: readonly string[], purpose: Purpose = "HANDOVER") {
  return JSON.stringify(purpose === "INCIDENT" ? [...parts, purpose] : parts);
}

const reasons: Record<string,string> = {
  HUB_VISIT_ARRIVAL_REQUIRED: "Chờ xác nhận xe đến đúng lượt ghé kho.",
  PACKAGE_HANDOVER_ALREADY_RECORDED: "Đã đóng bàn giao ở tác vụ này.",
  PACKAGE_OUTSIDE_CUSTODY: "Kiện không thuộc trách nhiệm vận chuyển hiện tại.",
  TRIP_ALREADY_COMPLETED: "Chuyến đã hoàn thành. Chỉ xem lịch sử.",
  TRACKING_SCOPE_DENIED: "Kiểm tra lại phiên thực hiện và phân công.",
  ACTIVE_PROOF_CHANGED: "Ảnh đã thay đổi. Kiểm tra lại trước khi thay thế.",
  DRIVER_PROOF_NOT_FOUND: "Không tìm thấy ảnh trong phạm vi được phép.",
  PACKAGE_TARGET_NOT_FOUND: "Kiểm tra lại tác vụ và kiện đang chọn.",
  INCIDENT_PROOF_ALREADY_USED: "Ảnh đã gắn với một báo cáo. Hãy xem lịch sử.",
  INCIDENT_REPLACEMENT_FORBIDDEN: "Ảnh sự cố phải là ảnh riêng.",
  INVALID_PHOTO_TIME: "Kiểm tra giờ thiết bị và thời điểm chụp.",
  PHOTO_HASH_MISMATCH: "Nội dung ảnh không khớp. Kiểm tra tệp gốc.",
  INVALID_PHOTO_BYTES: "Tệp ảnh không hợp lệ.",
  IDEMPOTENCY_CONFLICT: "Nội dung gửi lại không khớp lệnh ban đầu. Cần đối soát.",
};
export function proofMessage(code?:string) {
  return code && Object.prototype.hasOwnProperty.call(reasons,code) ? reasons[code] : undefined;
}
