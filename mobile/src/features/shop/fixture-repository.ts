import { shopA, shopB, shopOrders } from "./fixtures";
import { projectHome } from "./read-model";
import type { ShopDraft } from "./create-order/draft";
import { projectOrderDetail, projectOrderList, validOrderId } from "./order-management/order-projections";
import type { OrderQuery } from "./order-management/order-projections";
import { emptyAddress } from "./create-order/draft";
import { defaultHubCatalog, validateDraft } from "./create-order/hub-fixture";
import type { HubCatalog } from "./create-order/hub-fixture";
import type { ShopHomeReadModel, ShopMember, ShopOrder } from "./read-model";
import { shipmentFixture, shipmentScenarios } from "./shipment/shipment-fixtures";
import { isShipmentView, projectShipment } from "./shipment/shipment-model";
import type { ShipmentScope } from "./shipment/shipment-model";

export type FixtureErrorCode = "ACCOUNT_DISABLED" | "NETWORK" | "RATE_LIMIT" | "SERVER" | "INVALID_PROFILE" | "INVALID_CREDENTIALS" | "SESSION_EXPIRED" | "NO_SHOP_ACCESS" | "HOME_UNAVAILABLE"
  | "RECEIVING_CHANGED" | "QUOTE_CONFLICT" | "INTAKE_CONFLICT" | "VALIDATION_ERROR" | "HUB_PAIR_STALE" | "REJECTED" | "SENT_UNCERTAIN" | "ORDERS_UNAVAILABLE" | "ORDER_NOT_FOUND";
export const fixtureErrorText: Record<FixtureErrorCode, string> = {
  RECEIVING_CHANGED: "Kho đã thay đổi khả năng tiếp nhận. Chờ điều phối gửi lại phương án.",
  QUOTE_CONFLICT: "Đơn đã thay đổi. Kiểm tra lại kho và cước trước khi xác nhận lại.",
  NETWORK: "Không kết nối được máy chủ. Kiểm tra kết nối và thử lại.",
  RATE_LIMIT: "Đã thử đăng nhập nhiều lần. Vui lòng chờ rồi thử lại.",
  SERVER: "Máy chủ đang gặp lỗi. Vui lòng thử lại sau.",
  INVALID_PROFILE: "Không đọc được thông tin tài khoản Shop.",
  INVALID_CREDENTIALS: "Sai tên đăng nhập hoặc mật khẩu.",
  ACCOUNT_DISABLED: "Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.",
  SESSION_EXPIRED: "Phiên đã hết hạn. Vui lòng đăng nhập lại.",
  NO_SHOP_ACCESS: "Tài khoản chưa có quyền truy cập Shop.",
  HOME_UNAVAILABLE: "Không tải được dữ liệu Shop. Vui lòng thử lại.",
  INTAKE_CONFLICT: "Đối soát đã thay đổi. Vui lòng đọc lại số kiện và cước trước khi xác nhận.",
  VALIDATION_ERROR: "Yêu cầu còn dữ liệu không hợp lệ. Vui lòng kiểm tra lại.",
  HUB_PAIR_STALE: "Cặp Hub đã chọn cần xác minh lại.",
  REJECTED: "Yêu cầu mẫu bị từ chối hoặc mã gửi không khớp nội dung.",
  SENT_UNCERTAIN: "Chưa rõ kết quả gửi. Kiểm tra lại bằng cùng mã gửi.",
  ORDERS_UNAVAILABLE: "Không tải được đơn hàng. Vui lòng thử lại.",
  ORDER_NOT_FOUND: "Không tìm thấy đơn hàng.",
};
export class ShopFixtureError extends Error {
  readonly code: FixtureErrorCode;
  constructor(code: FixtureErrorCode) {
    super(fixtureErrorText[code]);
    this.code = code;
  }
}

export interface ShopFixtureSession {
  readonly member: ShopMember;
  readonly expiresAt: number;
}
export interface ShopFixtureReceipt {
  readonly submissionId: string;
  readonly draftId: string;
  readonly shopId: string;
  readonly order: ShopOrder;
}
interface Options {
  now?: () => number;
  wait?: () => Promise<void>;
  catalog?: () => HubCatalog;
}

export function createShopFixtureRepository({
  now = Date.now, wait = () => new Promise<void>(done => setTimeout(done, 350)),
  catalog = () => defaultHubCatalog,
}: Options = {}) {
  const sessions = new WeakMap<ShopFixtureSession, { scenario: string; reads: number; drafts: Set<string>; orderErrors: Set<string> }>();
  const orders: ShopOrder[] = [...shopOrders];
  const receipts = new Map<string, { snapshot: string; receipt: ShopFixtureReceipt }>();
  const submittedDrafts = new Set<string>();
  let draftSequence = 0;
  let orderSequence = 0;
  let lastOrderAt = Math.max(...shopOrders.map(order => Date.parse(order.createdAt)));
  const activeRecord = (session: ShopFixtureSession) => {
    const record = sessions.get(session);
    if (!record || now() >= session.expiresAt) {
      sessions.delete(session);
      throw new ShopFixtureError("SESSION_EXPIRED");
    }
    return record;
  };

  const ownedOrders = (session: ShopFixtureSession, scenario: string) =>
    orders.filter(order => order.shopId === session.member.shop.id &&
      (scenario !== "shop.empty" || !shopOrders.includes(order)));
  async function readOwnedOrder(session: ShopFixtureSession, orderId: unknown) {
    activeRecord(session);
    await wait();
    const record = activeRecord(session);
    const order = validOrderId(orderId) && ownedOrders(session, record.scenario).find(item => item.id === orderId);
    if (!order) throw new ShopFixtureError("ORDER_NOT_FOUND");
    return { order, record };
  }

  return {
    async signIn(username: string, password: string): Promise<ShopFixtureSession> {
      if (!__DEV__) throw new ShopFixtureError("NO_SHOP_ACCESS");
      await wait();
      const name = username.trim();
      if (!["shop.qa", "shop.b", "shop.empty", "shop.error", "shop.expired", "shop.denied", "shop.uncertain", "shop.list-error", "shop.detail-error",
        ...shipmentScenarios].includes(name)
          || password !== "fixture") throw new ShopFixtureError("INVALID_CREDENTIALS");
      if (name === "shop.denied") throw new ShopFixtureError("NO_SHOP_ACCESS");
      const shop = name === "shop.b" ? shopB : shopA;
      const session: ShopFixtureSession = Object.freeze({
        expiresAt: now() + (name === "shop.expired" ? 10_000 : 30 * 60_000),
        member: Object.freeze({
          userId: "FIXTURE-" + name,
          shop: Object.freeze({ ...shop }),
          username: name,
          fullName: name === "shop.b" ? "Người dùng Shop B · QA" : "Người dùng Shop A · QA",
          email: name + "@example.test",
          membershipLabel: "Thành viên Shop (fixture)",
        }),
      });
      sessions.set(session, { scenario: name, reads: 0, drafts: new Set(), orderErrors: new Set() });
      return session;
    },
    async home(session: ShopFixtureSession): Promise<ShopHomeReadModel> {
      activeRecord(session);
      await wait();
      const record = activeRecord(session);
      record.reads++;
      if (record.scenario === "shop.error" && record.reads === 1) throw new ShopFixtureError("HOME_UNAVAILABLE");
      return projectHome(session.member.shop.id, ownedOrders(session, record.scenario));
    },
    async listOrders(session: ShopFixtureSession, query: OrderQuery) {
      activeRecord(session);
      await wait();
      const record = activeRecord(session);
      if (record.scenario === "shop.list-error" && !record.orderErrors.has("list")) {
        record.orderErrors.add("list");
        throw new ShopFixtureError("ORDERS_UNAVAILABLE");
      }
      return projectOrderList(ownedOrders(session, record.scenario), query);
    },
    async orderDetail(session: ShopFixtureSession, orderId: unknown) {
      const { order, record } = await readOwnedOrder(session, orderId);
      activeRecord(session);
      if (record.scenario === "shop.detail-error" && !record.orderErrors.has(order.id)) {
        record.orderErrors.add(order.id);
        throw new ShopFixtureError("ORDERS_UNAVAILABLE");
      }
      return projectOrderDetail(order);
    },
    async shipment(session: ShopFixtureSession, orderId: unknown, view: unknown, scope: ShipmentScope) {
      const { order, record } = await readOwnedOrder(session, orderId);
      activeRecord(session);
      if (!isShipmentView(view)) throw new ShopFixtureError("ORDER_NOT_FOUND");
      const result = projectShipment(order, shipmentFixture(order.id, record.scenario), now(), scope);
      if (!result) throw new ShopFixtureError("ORDER_NOT_FOUND");
      const errorKey = "shipment:" + order.id;
      if (view === "tracking" && record.scenario === "shop.tracking-error" && !record.orderErrors.has(errorKey)) {
        record.orderErrors.add(errorKey);
        throw new ShopFixtureError("ORDERS_UNAVAILABLE");
      }
      return result;
    },
    hubCatalog(session: ShopFixtureSession) {
      activeRecord(session);
      return catalog();
    },
    createDraft(session: ShopFixtureSession): ShopDraft {
      const record = activeRecord(session);
      const draftId = "DRAFT-" + ++draftSequence;
      record.drafts.add(draftId);
      return { draftId, shopId: session.member.shop.id, sender: emptyAddress, buyer: emptyAddress, lines: [] };
    },
    async submitDraft(session: ShopFixtureSession, submissionId: string, draft: ShopDraft): Promise<ShopFixtureReceipt> {
      const record = activeRecord(session);
      if (!record.drafts.has(draft.draftId) || draft.shopId !== session.member.shop.id || !submissionId.trim()) {
        throw new ShopFixtureError("REJECTED");
      }
      const snapshot = JSON.stringify(draft);
      const input: ShopDraft = JSON.parse(snapshot);
      await wait();
      const current = activeRecord(session);
      const key = JSON.stringify([session.member.shop.id, submissionId]);
      const existing = receipts.get(key);
      if (existing) {
        if (existing.snapshot !== snapshot) throw new ShopFixtureError("REJECTED");
        return existing.receipt;
      }
      if (submittedDrafts.has(input.draftId)) throw new ShopFixtureError("REJECTED");
      const result = validateDraft(input, catalog());
      if ("error" in result) throw new ShopFixtureError(result.error);
      const orderId = "REQ-FIX-" + String(++orderSequence).padStart(3, "0");
      lastOrderAt = Math.max(now(), lastOrderAt + 1);
      let packageSequence = 0;
      const packages = result.manifest.flatMap(line => {
        const [l, w, h] = line.dimensionsMm;
        return Array.from({ length: line.quantity }, () => ({
          packageId: orderId + "-P" + ++packageSequence,
          draftLineId: line.id, name: line.name,
          dimensionsCm: [l / 10, w / 10, h / 10] as const, weightKg: line.weightG / 1000,
        }));
      });
      const contact = (address: ShopDraft["sender"]) => ({
        address: address.address.trim(), contact: address.contact.trim(), phone: address.phone.trim(),
      });
      const order: ShopOrder = {
        id: orderId, shopId: session.member.shop.id, createdAt: new Date(lastOrderAt).toISOString(),
        request: { sender: contact(input.sender), buyer: contact(input.buyer) },
        source: { id: result.from.id, name: result.from.name },
        destination: { id: result.to.id, name: result.to.name }, packages, allocations: [],
        approved: false, sourceReceipts: [], waitingForPlanning: false, traveling: false, destinationAcceptances: [],
      };
      const receipt = { submissionId, draftId: input.draftId, shopId: order.shopId, order };
      orders.push(order);
      receipts.set(key, { snapshot, receipt });
      submittedDrafts.add(input.draftId);
      if (current.scenario === "shop.uncertain") throw new ShopFixtureError("SENT_UNCERTAIN");
      return receipt;
    },
    logout(session: ShopFixtureSession) { sessions.delete(session); },
  };
}

export type ShopFixtureRepository = ReturnType<typeof createShopFixtureRepository>;
