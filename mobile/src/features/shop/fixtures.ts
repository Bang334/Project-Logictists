import type { PackageDeclaration, ShopIdentity, ShopOrder } from "./read-model";

export const shopA: ShopIdentity = { id: "SHP-001", name: "Kho Thời Trang Zenky · Mẫu QA", contact: "zenky@example.test" };
export const shopB: ShopIdentity = { id: "SHP-002", name: "Kho Gốm Lam · Mẫu QA", contact: "gomlam@example.test" };

const packages: readonly PackageDeclaration[] = [
  { packageId: "PKG-01", draftLineId: "LINE-01", name: "Thùng quần áo sơ mi", dimensionsCm: [60, 40, 40], weightKg: 18 },
  { packageId: "PKG-02", draftLineId: "LINE-02", name: "Giày thể thao", dimensionsCm: [50, 35, 30], weightKg: 12.5 },
  { packageId: "PKG-03", draftLineId: "LINE-03", name: "Ví da và thắt lưng", dimensionsCm: [40, 30, 25], weightKg: 18 },
];
const source = { id: "HUB-CN", name: "Hub Cổ Nhuế" };
const destination = { id: "HUB-ST", name: "Hub Sóng Thần" };
const receipt = { at: "2026-12-01T09:00:00+07:00" };
const report = { at: "2026-12-01T12:00:00+07:00" };
const acceptance = { at: "2026-12-01T13:00:00+07:00" };

export const mainOrder: ShopOrder = {
  id: "REQ-001", shopId: shopA.id, createdAt: "2026-12-01T08:00:00+07:00", source, destination, packages,
  allocations: [
    { tripId: "TRP-01", packageIds: ["PKG-01", "PKG-02"] },
    { tripId: "TRP-02", packageIds: ["PKG-03"] },
  ],
  updatedAt: "2026-12-01T11:45:00+07:00",
  request: {
    sender: { address: "48 Cầu Giấy, Hà Nội", contact: "Người gửi mẫu", phone: "0900000101" },
    buyer: { address: "20 Dĩ An, Bình Dương", contact: "Người mua mẫu", phone: "0900000103" },
  },
  approved: true, approvedAt: "2026-12-01T08:30:00+07:00", sourceReceipts: packages.map(({ packageId }) => ({ packageId, event: receipt })),
  traveling: true, waitingForPlanning: false, destinationAcceptances: [],
  timing: { source: "PLANNED", at: "2026-12-02T18:00:00+07:00" },
};

// Each row represents a different order and carries its own physical package identities.
function sample(id: string, minutes: string, input: {
  approved: boolean; received: number; waiting?: boolean; reported?: boolean; accepted?: number; completed?: boolean; exception?: boolean;
}): ShopOrder {
  const items = packages.map(item => ({ ...item, packageId: id + "-" + item.packageId,
    draftLineId: id + "-" + item.draftLineId }));
  const tripId = id === "REQ-006" ? "TRP-01" : id + "-TRIP";
  return {
    id, shopId: shopA.id, createdAt: "2026-12-01T07:" + minutes + ":00+07:00", source, destination, packages: items,
    updatedAt: input.completed ? "2026-12-01T13:30:00+07:00" : input.accepted ? acceptance.at : input.reported ? report.at : input.received ? receipt.at : undefined,
    completion: input.completed ? { confirmed: true, at: "2026-12-01T13:30:00+07:00" } : undefined,
    approved: input.approved, traveling: false, waitingForPlanning: input.waiting ?? false,
    allocations: id === "REQ-006" ? [{ tripId, status: "COMPLETED", packageIds: [items[0].packageId] }]
      : input.reported ? [{ tripId, packageIds: items.map(item => item.packageId) }] : [],
    sourceReceipts: items.slice(0, input.received).map(({ packageId }) => ({ packageId, event: receipt })),
    driverReport: input.reported ? report : undefined,
    packageDriverReports: input.reported ? [{ packageId: items[0].packageId, tripId, event: report }] : [],
    destinationAcceptances: items.slice(0, input.accepted ?? 0).map(({ packageId }) => ({
      packageId, hubId: destination.id, tripId: input.reported ? tripId : undefined,
      event: acceptance, outcome: "ACCEPTED",
    })),
    exception: input.exception ? { packageId: items[1].packageId, message: "Thiếu kiện tại kho đích" } : undefined,
  };
}

export const shopOrders: readonly ShopOrder[] = [
  { ...mainOrder, allocations: [
    { ...mainOrder.allocations[0], status: "COMPLETED", packageIds: ["PKG-01", "PKG-02", "REQ-006-PKG-01"] },
    { ...mainOrder.allocations[1], status: "IN_PROGRESS" },
  ] },
  sample("REQ-002", "59", { approved: false, received: 0 }),
  sample("REQ-003", "58", { approved: true, received: 1 }),
  sample("REQ-004", "57", { approved: true, received: 3 }),
  sample("REQ-005", "56", { approved: true, received: 3, waiting: true }),
  sample("REQ-006", "55", { approved: true, received: 3, reported: true }),
  sample("REQ-007", "54", { approved: true, received: 3, reported: true, accepted: 1 }),
  sample("REQ-008", "53", { approved: true, received: 3, reported: true, accepted: 3, completed: true }),
  sample("REQ-009", "52", { approved: true, received: 3, reported: true, accepted: 1, exception: true }),
  { ...sample("REQ-B001", "51", { approved: false, received: 0 }), shopId: shopB.id },
];
