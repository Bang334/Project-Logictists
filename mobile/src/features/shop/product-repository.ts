import { vietmapProvider } from "./create-order/address-provider";
import { intakeLabels } from "../hub-live/shop-intake";
import { publicLandmark } from "./create-order/public-landmark";
import { teamSession, type SavedSession } from "../hub-live/team-session";
import { submissionCheck } from "./create-order/submission-check";
import { randomUUID } from "expo-crypto";
import { createShopHubAdapter } from "../hub-live/shop-adapter";
import { loginFailure, HubHttpError, type HubSession, type HubTransport } from "../hub-live/transport";
import { ensure } from "../hub-live/checks";
import { validCoordinates } from "./create-order/hub-core";
import { emptyAddress, type ShopDraft } from "./create-order/draft";
import { validateDraft, editCatalog, selectHubPair, type HubCatalog } from "./create-order/hub-fixture";
import { ShopFixtureError, type ShopFixtureSession } from "./fixture-repository";
import { projectOrderDetail, projectOrderList, validOrderId } from "./order-management/order-projections";
import { projectHome, type OrderLifecycle, type ShopOrder } from "./read-model";
import { isShipmentView, projectShipment } from "./shipment/shipment-model";
import type { ShopRepository, ShopSelection } from "./shop-session";

// CreateHubOrderDto requires both fields. Match OrderStop.serviceDurationMinutes @default(15).
const defaultStopMinutes = 15;

type Order = Awaited<ReturnType<ReturnType<typeof createShopHubAdapter>["detail"]>>;
type Tracking = Awaited<ReturnType<ReturnType<typeof createShopHubAdapter>["tracking"]>>;
type State = { catalogRequest?: number; auth: HubSession; catalog: HubCatalog; details: Map<string, Order>; edits: Map<string, Order>; drafts: Set<string>; wires: Map<string, DraftWire> };
type DraftWire = { busy?: boolean; snapshot: string; createKey: string; submitKey: string; created?: Order };
const unavailable: HubCatalog = { source: "LIVE", catalog: { version: "unavailable", hubs: [] },
  allowlist: { catalogVersion: "unavailable", pairs: [] } };

function readCompletePage<T extends { id: string }>(fetchPage: (page: number) => Promise<{ total: number; items: T[] }>) {
  const rows = new Map<string, T>();

  function read(page: number, total?: number): Promise<T[]> {
    return fetchPage(page).then(result => {
      const expected = total ?? result.total;
      ensure(result.total === expected && result.items.every(row => !rows.has(row.id)), "PAGED_SNAPSHOT_CHANGED");
      result.items.forEach(row => rows.set(row.id, row));
      if (rows.size === expected) return [...rows.values()];
      if (!result.items.length || page === 20) throw new ShopFixtureError("ORDERS_UNAVAILABLE");
      return read(page + 1, expected);
    });
  }

  return read(1);
}

function readModel(order: Order, catalog: HubCatalog, tracking?: Tracking): ShopOrder {
  const pickup = order.stops.find(stop => stop.type === "PICKUP"), dropoff = order.stops.find(stop => stop.type === "DELIVERY");
  ensure(pickup?.locationId && dropoff?.locationId && order.createdAt, "INVALID_HUB_ORDER");
  const endpoint = (id: string, address: string) => {
    const hub = catalog.catalog.hubs.find(item => item.id === id);
    const confirmed = order.serviceConfirmedAt && ["CONFIRMED","ASSIGNED","IN_TRANSIT","COMPLETED"].includes(order.status);
    const snapshot = order.stops.find(stop => stop.locationId === id && stop.address === address);
    return {id, name:hub?.name ?? address, directions:confirmed ? snapshot?.point : undefined};
  };
  const trackingById = new Map(tracking?.packages.map(pkg => [pkg.id, pkg]));
  const sourceHub = endpoint(pickup.locationId, pickup.address);
  function handlingNote(pkg: Order["items"][number]["packages"][number]) {
    const tracked = trackingById.get(pkg.id);
    const current = tracked?.status ?? pkg.status;
    const locationId = tracked ? tracked.location?.id : pkg.locationId;
    const warehouse = tracked?.location?.name ?? catalog.catalog.hubs.find(h => h.id === locationId)?.name;
    const latest = tracked?.events.at(-1);
    if (order.status === "CANCELLED" && !order.intake && !order.warehouseReturn && current === "CANCELLED") return "Đã hủy";
    if (order.status === "CANCELLED" && (order.warehouseReturn || order.intake?.state === "CANCELLED")) {
      if (current === "CANCELLED" && !locationId && !tracked?.trip &&
          tracking?.status === "CANCELLED" && latest?.type === "RETURNED" &&
          latest.location && latest.location.id === sourceHub.id) {
        return "Kho đã trả lại khách · " + latest.location.name;
      }
      if (current !== "RETURN_HELD") return "Đã hủy · Chưa xác minh việc trả kiện";
    }
    if (current === "RETURN_HELD") return warehouse ? "Chờ nhận lại tại " + warehouse : "Kho đang giữ kiện để trả";
    const missing = order.intake?.missing.includes(pkg.id) && order.intake.state.startsWith("AWAITING_") &&
      !locationId && !pkg.tripId && !tracked?.trip && current === "DRAFT";
    if (current === "LOADED") return "Đã lên xe · Liên hệ điều phối nếu cần thay đổi";
    if (missing || current === "DAMAGED" || latest?.type === "WAREHOUSE_DISCREPANCY") {
      const name = missing ? sourceHub.name
        : latest?.type === "WAREHOUSE_DISCREPANCY" ? latest.location?.name ?? warehouse : warehouse;
      const label = missing ? "Thiếu kiện tại kho gửi" : current === "DAMAGED" ? "Kiện hư hỏng" : "Chênh lệch khi nhận kiện";
      return label + " · Liên hệ " + (name || "kho tiếp nhận") + " và cung cấp mã đơn, mã kiện.";
    }
    return undefined;
  }
  const quality = (id: string) => {
    const pkg = trackingById.get(id);
    const event = pkg?.events.slice().reverse().find(e =>
      (e.type === "WAREHOUSE_DISCREPANCY" || e.type === "WAREHOUSE_RECEIVED") &&
      (e.missing || !!e.acceptedAt) && e.location?.id === dropoff.locationId &&
      !!e.tripId && pkg.tripIds?.includes(e.tripId) && tracking?.trips.flat().some(stop =>
        stop.id === e.stopId && stop.trip.id === e.tripId && stop.location?.id === dropoff.locationId &&
        stop.type === "DELIVERY" && stop.status !== "SKIPPED" && ["IN_PROGRESS", "COMPLETED"].includes(stop.trip.status)));
    return { damaged: !!event?.acceptedAt && !event.missing && (event.condition ? event.condition === "DAMAGED" : pkg?.status === "DAMAGED"),
      intact: !!event?.acceptedAt && !event.missing && event.condition === "GOOD", missingAtDestination: !!event?.missing };
  };
  const packages = order.items.flatMap(item => item.packages.map(pkg => ({
    ...quality(pkg.id),
    handlingNote: handlingNote(pkg), packageId: pkg.id, code: pkg.code,
    custody: trackingById.get(pkg.id)?.location?.name, currentTripId: trackingById.get(pkg.id)?.trip?.id,
    draftLineId: item.id, name: item.description,
    dimensionsCm: [pkg.lengthMm / 10, pkg.widthMm / 10, pkg.heightMm / 10] as const, weightKg: Number(pkg.weightG) / 1_000 })));
  const handled = order.items.flatMap(item => item.packages);
  const manifestIds = new Set(handled.map(pkg => pkg.id));
  const status = tracking?.status ?? order.status;
  const intake = order.intake && status !== order.status ? { ...order.intake, actions: [] } : order.intake;
  const review = tracking?.review ?? order.review;
  const received = trackedReceipts(tracking, pickup.locationId);
  const accepted = trackedReceipts(tracking, dropoff.locationId).map(item => ({ ...item, hubId: dropoff.locationId!, outcome: "ACCEPTED" as const }));
  const held = order.manifestState === "INTAKE_REVIEW" || order.intake?.state.startsWith("AWAITING_");
  const paymentPending = order.hubEstimatedAmountVnd != null && order.hubPaidAt == null;
  const awaitingPayment = paymentPending && order.hubPaidAt === null && order.hubPaidAmountVnd == null;
  const waiting = !held && !paymentPending && status === "CONFIRMED" && handled.length > 0 && handled.every(pkg => pkg.status === "READY");
  const stage: OrderLifecycle = status === "CANCELLED" ? "CANCELLED" :
    status === "DRAFT" ? review === "APPROVED" || review === "NEEDS_INFORMATION" ? "ACTION" :
      review === "REJECTED" ? "REJECTED" : review === "SUBMITTED" ? "REVIEW" : "DRAFT" :
    status === "COMPLETED" ? "COMPLETED" : status === "IN_TRANSIT" ? "IN_TRANSIT" :
    status === "ASSIGNED" || waiting ? "PLANNING" : status === "CONFIRMED" ? "RECEIPT" : "REVIEW";
  const labels = { DRAFT: review === "APPROVED" ? "Chờ xác nhận dịch vụ" : review === "REJECTED" ? "Đã từ chối" :
    review === "NEEDS_INFORMATION" ? "Cần bổ sung thông tin" : review === "SUBMITTED" ? "Chờ điều phối duyệt" : "Đơn nháp",
  CONFIRMED: waiting ? "Kiện đã sẵn sàng lập chuyến" : awaitingPayment && handled.length && handled.every(pkg => pkg.status === "READY")
    ? "Chờ kho xác nhận thanh toán" : "Đã xác nhận dịch vụ", ASSIGNED: "Đã lập chuyến",
  IN_TRANSIT: "Đang vận chuyển", COMPLETED: "Đã hoàn thành", CANCELLED: "Đã hủy" } as const;
  const live = tracking?.liveTracking;
  const liveByTrip = new Map(live?.trips.flatMap(row =>
    row.packageIds.every(id => manifestIds.has(id)) ? [[row.tripId, { ...row, asOf: live.asOf }] as const] : []));
  const allocations: ShopOrder["allocations"][number][] = tracking?.trips.flatMap(route => {
    const trip = route[0]?.trip;
    return trip && ["DISPATCHED", "IN_PROGRESS", "COMPLETED"].includes(trip.status) ? [{
      tripId: trip.id, number: trip.number, status: trip.status as "DISPATCHED" | "IN_PROGRESS" | "COMPLETED",
      liveTracking: trip.status === "IN_PROGRESS" ? liveByTrip.get(trip.id) : undefined,
      // Published allocation history survives handover. Only currentTrip can authorize live custody.
      packageIds: tracking.packages.filter(pkg => manifestIds.has(pkg.id) &&
        (pkg.trip?.id === trip.id || pkg.tripIds?.includes(trip.id))).map(pkg => pkg.id),
      stops: [...route].sort((a, b) => a.sequence - b.sequence).map(stop => ({
        id: stop.id, sequence: stop.sequence, type: stop.type, status: stop.status,
        locationId: stop.location?.id, location: stop.location?.name, plannedArrival: stop.plannedArrival ?? undefined,
        actualArrival: stop.actualArrival ?? undefined, actualDeparture: stop.actualDeparture ?? undefined })),
    }] : [];
  }) ?? [];
  for (const liveTracking of liveByTrip.values()) {
    if (allocations.some(row => row.tripId === liveTracking.tripId)) continue;
    const trip = tracking?.packages.find(pkg => pkg.trip?.id === liveTracking.tripId)?.trip;
    if (trip) allocations.push({ tripId: trip.id, number: trip.number, status: "IN_PROGRESS",
      packageIds: liveTracking.packageIds, liveTracking });
  }
  return { id: order.id, number: order.orderNumber, shopId: order.customerId, createdAt: order.createdAt, updatedAt: order.updatedAt,
    source: sourceHub, destination: endpoint(dropoff.locationId, dropoff.address),
    request: { sender: {...pickup, address:order.requestedText.sender || ""}, buyer: {...dropoff, address:order.requestedText.buyer || ""} }, packages, allocations, approved: review === "APPROVED", approvedAt: order.reviewedAt ?? undefined,
    sourceReceipts: received, destinationAcceptances: accepted, waitingForPlanning: waiting, traveling: status === "IN_TRANSIT",
    ...(status === "COMPLETED" ? { completion: { confirmed: true, at: tracking?.events.find(event => event.type === "HUB_COMPLETED")?.at } } : {}),
    live: { stage, intake,
      warehouseReturn: order.warehouseReturn && { ...order.warehouseReturn, warehouse: sourceHub.name },
      freight: { hubEstimatedAmountVnd: order.hubEstimatedAmountVnd, hubAutomaticFreight: order.hubAutomaticFreight,
        hubFinalAmountVnd: order.hubFinalAmountVnd, hubPaidAt: order.hubPaidAt, hubPaidAmountVnd: order.hubPaidAmountVnd },
      fullHubs: catalog.catalog.hubs.filter(h => h.receivingFull && [pickup.locationId, dropoff.locationId].includes(h.id)).map(h => h.name),
      label: held && intake && status === "CONFIRMED" ? intakeLabels[intake.state] : labels[status], version: order.version, serviceFeeVnd: order.protectionFeeVnd,
      reviewNote: order.reviewNote, needsInformation: status === "DRAFT" && review === "NEEDS_INFORMATION",
      cancelBefore: order.status === "DRAFT" || (order.status === "CONFIRMED" && tracking?.status === "CONFIRMED" &&
        tracking.packages.length === handled.length && handled.every(pkg => {
          const row = trackingById.get(pkg.id);
          return row?.status === "DRAFT" && !row.location && !row.trip && !row.tripIds?.length &&
            row.events.length < tracking.eventLimitPerStream && row.events.every(event => event.type === "PACKED");
        })) ? order.cancelBefore : undefined,
      canResume: status === "DRAFT" && review === null,
      canConfirmService: status === "DRAFT" && review === "APPROVED" && !order.serviceConfirmedAt },
  };
}

function trackedReceipts(tracking: Tracking | undefined, hubId: string): ShopOrder["sourceReceipts"] {
  if (!tracking) return [];
  const receipts: ShopOrder["sourceReceipts"][number][] = [];
  const stops = new Map(tracking.trips.flat().map(stop => [stop.id, stop]));
  for (const pkg of tracking.packages) {
    for (const event of pkg.events) {
      if ((event.type !== "WAREHOUSE_RECEIVED" && !(event.type === "WAREHOUSE_DISCREPANCY" && event.scoped && event.acceptedAt && !event.missing)) || event.location?.id !== hubId) continue;
      if (!event.scoped) {
        receipts.push({ packageId: pkg.id, event: { at: event.at } });
        continue;
      }
      const { acceptedAt, tripId, stopId } = event;
      if (!acceptedAt || !tripId || !stopId || !pkg.tripIds?.includes(tripId)) continue;
      const stop = stops.get(stopId);
      if (stop?.trip.id !== tripId || stop.location?.id !== hubId || stop.type !== "DELIVERY" ||
          stop.status === "SKIPPED" || !["IN_PROGRESS", "COMPLETED"].includes(stop.trip.status)) continue;
      if (receipts.some(item => item.packageId === pkg.id && item.tripId === tripId)) continue;
      receipts.push({ packageId: pkg.id, tripId, event: { at: acceptedAt } });
    }
  }
  return receipts;
}

function translate(error: unknown, action = false): never {
  if (error instanceof ShopFixtureError) throw error;
  if (process.env.EXPO_PUBLIC_ANDROID_QA_ROLE === "shop" && error instanceof Error && !(error instanceof HubHttpError)) {
    const code = /^[A-Z][A-Z_]{2,40}$/.test(error.message) ? error.message : error.name;
    console.warn("Shop QA read validation", code);
  }
  if (error instanceof HubHttpError) {
    if (error.status === 401) throw new ShopFixtureError("SESSION_EXPIRED");
    if (error.status === 403) throw new ShopFixtureError("NO_SHOP_ACCESS");
    if (error.status === 404) throw new ShopFixtureError("ORDER_NOT_FOUND");
    if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) throw new ShopFixtureError("REJECTED");
  }
  throw new ShopFixtureError(action ? "SENT_UNCERTAIN" : "ORDERS_UNAVAILABLE");
}

export function createShopProductRepository(transport: HubTransport): ShopRepository {
  // Keep an uncertain wire across detail remounts, scoped to one authenticated session.
  const decisions = new WeakMap<ShopFixtureSession, Map<string, { body: string; key: string; busy: boolean }>>();
  const vault = teamSession("CUSTOMER", transport.authority);
  const api = createShopHubAdapter(transport);
  const sessions = new WeakMap<ShopFixtureSession, State>();

  function active(session: ShopFixtureSession) {
    const state = sessions.get(session);
    if (!state || session.expiresAt <= Date.now()) throw new ShopFixtureError("SESSION_EXPIRED");
    return state;
  }
  function readCatalog(auth: HubSession): Promise<HubCatalog> {
    const at = new Date().toISOString();
    return Promise.all([readCompletePage(page => api.catalog(auth, page, 50)),
      readCompletePage(page => api.routes(auth, at, page, 50))]).then(([rows, routes]) => {
      const ids = new Set(rows.map(row => row.id));
      const routePairs = routes.filter(route => route.effective && ids.has(route.sourceId) && ids.has(route.destinationId));
      const version = JSON.stringify([rows.map(row => [row.id, row.name, row.receivingFull, row.latitude, row.longitude]), routePairs.map(route => [route.id, route.from, route.to, route.sourceId, route.destinationId])]);
      const pairs = [...new Map(routePairs.map(({ sourceId, destinationId }) => [sourceId + destinationId, { sourceId, destinationId }])).values()];
      return { source: "LIVE", catalog: { version, hubs: rows.map(row => ({ id: row.id, name: row.name, receivingFull: row.receivingFull, zone: row.branchId, active: true,
        location: { latitude: row.latitude, longitude: row.longitude }, capabilities: [
          ...(pairs.some(pair => pair.sourceId === row.id) ? ["SEND"] : []), ...(pairs.some(pair => pair.destinationId === row.id) ? ["RECEIVE"] : []),
        ] })) }, allowlist: { catalogVersion: version, pairs } };
    });
  }
  async function list(session: ShopFixtureSession) {
    const state = active(session);
    try {
      const data = await readCompletePage(p => api.list(state.auth, session.member.shop.id, p, 50));
      active(session);
      return data.map(order => remember(session,readModel(order, state.catalog)));
    } catch (error) { translate(error); }
  }
  // Coalesce only simultaneous readers of the same authenticated order. Never cache a settled response.
  // Compare only against a submitted pair actually seen under this account, never guessed from the catalog.
  const submitted = new WeakMap<ShopFixtureSession,Map<string,Pick<ShopOrder,"source"|"destination">>>();
  function remember(session:ShopFixtureSession, model:ShopOrder) {
    const pairs = submitted.get(session) ?? new Map<string,Pick<ShopOrder,"source"|"destination">>();
    if (model.live?.stage === "REVIEW") {
      pairs.set(model.id,{source:model.source,destination:model.destination});
      submitted.set(session,pairs);
    }
    const original = pairs.get(model.id);
    if (original && model.live && (original.source.id !== model.source.id || original.destination.id !== model.destination.id))
      return {...model,live:{...model.live,previousPair:original}};
    return model;
  }
  const flights = new WeakMap<ShopFixtureSession, Map<string, Promise<ShopOrder>>>();
  function detail(session: ShopFixtureSession, id: unknown) {
    if (!validOrderId(id)) return Promise.reject(new ShopFixtureError("ORDER_NOT_FOUND"));
    const entries = flights.get(session) ?? new Map<string, Promise<ShopOrder>>();
    flights.set(session, entries);
    const inProgress = entries.get(id);
    if (inProgress) return inProgress;
    const request = loadDetail(session, id).finally(() => entries.delete(id));
    entries.set(id,request);
    return request;
  }
  async function loadDetail(session: ShopFixtureSession, id: unknown) {
    if (!validOrderId(id)) throw new ShopFixtureError("ORDER_NOT_FOUND");
    const state = active(session);
    try {
      const order = await api.detail(state.auth, session.member.shop.id, id);
      active(session);
      if (order.status === "DRAFT") {
        state.details.set(id, order);
        return remember(session,readModel(order,state.catalog));
      }
      state.details.delete(id);
      if (order.status === "CANCELLED" && !order.warehouseReturn && order.intake?.state !== "CANCELLED") return readModel(order,state.catalog);
      const tracked = await api.tracking(state.auth, session.member.shop.id, id).catch(error => {
        // Degrade only network failures. Scope, malformed payloads and authorization still fail closed.
        if (error instanceof HubHttpError && (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500)) return undefined;
        throw error;
      });
      active(session);
      const model = readModel(order, state.catalog, tracked);
      if (model.live?.cancelBefore) state.details.set(id,order);
      if (order.status === "CANCELLED") return model;
      if (!tracked && model.live) {
        model.live.trackingUnavailable = true;
        if (model.live.intake) model.live.intake = { ...model.live.intake, actions: [] };
        return model;
      }
      return remember(session,model);
    } catch (error) { translate(error); }
  }

  async function connect(input: SavedSession | { username: string; password: string }) {
    let auth: HubSession | undefined;
    try {
      let username: string;
      let profile: { name: string; customers: ShopSelection["customers"] };
      if ("accessToken" in input) {
        const restored = await transport.resume(input);
        auth = restored.auth;
        username = restored.username;
        profile = restored;
      } else {
        username = input.username;
        auth = await transport.login(username, input.password, true);
        if (auth.user.role !== "CUSTOMER") throw new ShopFixtureError("NO_SHOP_ACCESS");
        profile = await transport.profile(auth);
      }
      if (!profile.customers.length) throw new ShopFixtureError("NO_SHOP_ACCESS");
      const sessionAuth = auth;
      const catalog = await readCatalog(auth).catch(() => unavailable);
      let chosen = false;
      const selection: ShopSelection = {
        customers: profile.customers,
        choose(id) {
          const customer = profile.customers.find(row => row.id === id);
          if (chosen || !customer || Date.parse(sessionAuth.expiresAt) <= Date.now()) throw new ShopFixtureError("NO_SHOP_ACCESS");
          chosen = true;
          const session: ShopFixtureSession = { expiresAt: Date.parse(sessionAuth.expiresAt), member: {
            userId: sessionAuth.user.id, username, fullName: profile.name, membershipLabel: "Thành viên Shop", email: "",
            shop: { id: customer.id, code: customer.code, name: customer.name, contact: "" },
          } };
          vault.save(sessionAuth, customer.id);
          sessions.set(session, { auth: sessionAuth, catalog, details: new Map(), edits: new Map(), drafts: new Set(), wires: new Map() });
          return session;
        },
        cancel() { if (!chosen) { chosen = true; void transport.logout(sessionAuth).catch(() => undefined); } },
      };
      if ("scopeId" in input) return selection.choose(input.scopeId);
      return selection.customers.length === 1 ? selection.choose(selection.customers[0].id) : selection;
    } catch (error) {
      if (auth && "username" in input) void transport.logout(auth).catch(() => undefined);
      if (error instanceof ShopFixtureError) throw error;
      if (error instanceof HubHttpError && error.code === "ACCOUNT_DISABLED") {
        throw new ShopFixtureError("ACCOUNT_DISABLED");
      }
      const failure = loginFailure(error, !!auth);
      throw new ShopFixtureError(failure === "NO_ACCESS" ? "NO_SHOP_ACCESS" : failure);
    }
  }
  return {
    live: true,
    registerShop: transport.registerShop,
    async changeShopPassword(session, current, next) {
      await transport.changeShopPassword(active(session).auth, current, next);
      active(session);
    },
    submissionCheck(session) {
      active(session);
      return submissionCheck(transport.authority,session.member.userId,session.member.shop.id);
    },
    // Keep disabled until CUSTOMER authorization and address handling are approved.
    lookupFor: process.env.EXPO_PUBLIC_SHOP_ADDRESS_PROVIDER === "vietmap-v4" ? session =>
      vietmapProvider(async (body, signal) => {
        const state = active(session);
        const response = await transport.addressLookup(state.auth, body, signal);
        active(session);
        return response;
      }) : undefined,
    geocode: process.env.EXPO_PUBLIC_SHOP_GEOCODING_APPROVED === "public-landmarks" ? async (session, address) => {
      const state = active(session);
      const key = publicLandmark(address);
      if (!key) return [];
      const results = await transport.geocode(state.auth, key);
      active(session);
      return results;
    } : undefined,
    signIn(username, password) {
      vault.clear();
      return connect({ username, password });
    },
    restore() {
      const saved = vault.read();
      if (!saved) return;
      return connect(saved).catch(error => {
        if (error instanceof ShopFixtureError && !["NETWORK", "SERVER"].includes(error.code)) vault.clear();
        throw error;
      });
    },
    logout(session) {
      vault.clear();
      const state = sessions.get(session);
      submitted.delete(session);
      flights.delete(session);
      sessions.delete(session);
      if (state) void transport.logout(state.auth).catch(() => undefined);
    },
    async home(session) { return projectHome(session.member.shop.id, await list(session)); },
    async listOrders(session, query) {
      const state = active(session);
      const status = query.filter === "IN_TRANSIT" || query.filter === "COMPLETED" ? query.filter : undefined;
      const search = query.search.trim();
      try {
        if (!status && query.filter !== "ALL") {
          const rows = await readCompletePage(p => api.list(state.auth, session.member.shop.id,p,50,{search}));
          active(session);
          const {items} = projectOrderList(rows.map(row => readModel(row,state.catalog)),query);
          const page = query.page ?? 1;
          return {items:items.slice((page-1)*50,page*50),total:items.length,
            pagination:{page,pageSize:50,hasNext:page*50<items.length,localFilter:false}};
        }
        const result = await api.list(state.auth, session.member.shop.id, query.page ?? 1, 50, { search, status });
        active(session);
        const projected = projectOrderList(result.items.map(order => readModel(order, state.catalog)), query);
        return { ...projected, total: result.total, pagination: { page: result.page, pageSize: result.pageSize,
          hasNext: result.page * result.pageSize < result.total,
          localFilter: Boolean(search) || (!status && query.filter !== "ALL") } };
      } catch (error) { translate(error); }
    },
    async orderDetail(session, id) { return projectOrderDetail(await detail(session, id)); },
    async shipment(session, id, view, scope) {
      if (!isShipmentView(view)) throw new ShopFixtureError("ORDER_NOT_FOUND");
      const order = await detail(session, id);
      if (order.live?.trackingUnavailable) throw new ShopFixtureError("ORDERS_UNAVAILABLE");
      const result = projectShipment(order, undefined, Date.now(), scope);
      if (!result) throw new ShopFixtureError("ORDER_NOT_FOUND");
      return result;
    },
    hubCatalog(session) { return active(session).catalog; },
    async refreshCatalog(session) {
      const state = active(session);
      const request = (state.catalogRequest ?? 0) + 1;
      state.catalogRequest = request;
      try {
        const next = await readCatalog(state.auth);
        active(session);
        if (request === state.catalogRequest) state.catalog = next;
        return state.catalog;
      }
      catch (error) { translate(error); }
    },
    editDraft(session, id, version) {
      const state = active(session), order = state.details.get(id);
      if (!order || order.version !== version || order.review !== "NEEDS_INFORMATION" || order.status !== "DRAFT" ||
          order.customerId !== session.member.shop.id) throw new ShopFixtureError("REJECTED");
      const sender = order.stops.find(stop => stop.type === "PICKUP"), buyer = order.stops.find(stop => stop.type === "DELIVERY");
      if (!sender?.locationId || !buyer?.locationId || sender.minutes === undefined || buyer.minutes === undefined)
        throw new ShopFixtureError("VALIDATION_ERROR");
      const draftId = randomUUID();
      const lines = order.items.flatMap(item => {
        if (!item.packages.length || !item.packageType) throw new ShopFixtureError("VALIDATION_ERROR");
        const groups = new Map<string, typeof item.packages>();
        for (const pkg of item.packages) {
          const k = JSON.stringify([pkg.lengthMm, pkg.widthMm, pkg.heightMm, pkg.weightG]);
          const group = groups.get(k) ?? [];
          group.push(pkg);
          groups.set(k, group);
        }
        return [...groups.values()].map(group => {
          const first = group[0];
          return { id: first.id, name: item.description, packageType: item.packageType, quantity: String(group.length),
            length: String(first.lengthMm / 10), width: String(first.widthMm / 10), height: String(first.heightMm / 10),
            weight: String(Number(first.weightG) / 1000) };
        });
      });
      state.edits.set(draftId, order);
      state.drafts.add(draftId);
      return { draftId, shopId: order.customerId, sender, buyer, lines, editing: { id, number: order.orderNumber, version, note: order.reviewNote,
          branchId: order.branchId, relay: order.relayId, requestedText: order.requestedText },
        selection: selectHubPair({ sender, buyer }, { sourceId: sender.locationId, destinationId: buyer.locationId }, state.catalog) };
    },
    async resumeSubmit(session, id, version, key) {
      const state = active(session), customer = session.member.shop.id;
      try {
        const latest = await api.detail(state.auth, customer, id);
        active(session);
        if (latest.version !== version || latest.review !== null || latest.status !== "DRAFT") throw new ShopFixtureError("REJECTED");
        await api.submit(state.auth, customer, id, version, key);
        active(session);
      } catch (error) { translate(error, true); }
    },
    createDraft(session) {
      const draftId = randomUUID();
      active(session).drafts.add(draftId);
      return { draftId, shopId: session.member.shop.id, sender: emptyAddress, buyer: emptyAddress, lines: [] };
    },
    async submitDraft(session, submissionId, draft: ShopDraft) {
      const state = active(session), customerId = session.member.shop.id;
      if (!state.drafts.has(draft.draftId) || draft.shopId !== customerId) {
        throw new ShopFixtureError("VALIDATION_ERROR");
      }
      const packageTypes = new Map(draft.lines.map(line => [line.id, line.packageType?.trim()]));
      if ([...packageTypes.values()].some(type => !type || type.length > 50)) throw new ShopFixtureError("VALIDATION_ERROR");
      const snapshot = JSON.stringify(draft);
      let wire = state.wires.get(draft.draftId);
      if (wire?.busy) throw new ShopFixtureError("SENT_UNCERTAIN");
      if (wire && wire.snapshot !== snapshot) {
        if (wire.created) throw new ShopFixtureError("REJECTED");
        wire = undefined;
      }
      const original = state.edits.get(draft.draftId);
      if (draft.editing ? !original || original.id !== draft.editing.id || original.version !== draft.editing.version : original)
        throw new ShopFixtureError("REJECTED");
      const pickupMinutes = original ? original.stops.find(stop => stop.type === "PICKUP")?.minutes : defaultStopMinutes;
      const deliveryMinutes = original ? original.stops.find(stop => stop.type === "DELIVERY")?.minutes : defaultStopMinutes;
      if (pickupMinutes === undefined || deliveryMinutes === undefined) throw new ShopFixtureError("VALIDATION_ERROR");
      const checked = validateDraft(draft, editCatalog(state.catalog, draft.editing));
      if ("error" in checked) throw new ShopFixtureError(checked.error);
      wire ??= { snapshot, createKey: randomUUID(), submitKey: randomUUID() };
      wire.busy = true;
      state.wires.set(draft.draftId, wire);
      try {
        // Omission preserves stored points. Replacement requires a fresh, matching pair.
        const pair = draft.requestedAddresses;
        const requestedAddresses = (!original || draft.editing?.replaceAddresses) && pair && pair.sender.address === draft.sender.address.trim()
          && pair.recipient.address === draft.buyer.address.trim() && validCoordinates(pair.sender)
          && validCoordinates(pair.recipient) ? pair : undefined;
        if (draft.editing?.replaceAddresses && !requestedAddresses) throw new ShopFixtureError("VALIDATION_ERROR");
        const body = { customerId, requestedAddresses, notes: original?.notes || undefined, sourceId: checked.from.id, destinationId: checked.to.id,
          sender: { name: draft.sender.contact, phone: draft.sender.phone, email: original?.stops.find(s => s.type === "PICKUP")?.email }, recipient: { name: draft.buyer.contact, phone: draft.buyer.phone, email: original?.stops.find(s => s.type === "DELIVERY")?.email },
          pickupMinutes, deliveryMinutes, items: checked.manifest.map(line => ({ description: line.name, packageType: packageTypes.get(line.id)!,
            packages: Array.from({ length: line.quantity }, () => ({ lengthCm: line.dimensionsMm[0] / 10, widthCm: line.dimensionsMm[1] / 10,
              heightCm: line.dimensionsMm[2] / 10, weightKg: line.weightG / 1_000 })) })) };
        if (original && wire.created) {
          const current = await api.detail(state.auth, customerId, original.id);
          active(session);
          if (current.orderNumber !== original.orderNumber) throw new ShopFixtureError("REJECTED");
          if (current.review === "SUBMITTED" && current.version === wire.created.version + 1)
            return { submissionId, draftId: draft.draftId, shopId: customerId, order: readModel(current, state.catalog) };
          if (current.review !== null || current.status !== "DRAFT" || current.version !== wire.created.version)
            throw new ShopFixtureError("REJECTED");
        }
        const check = !original ? submissionCheck(transport.authority,session.member.userId,customerId) : undefined;
        check?.mark(wire.createKey);
        wire.created ??= original
          ? await api.patch(state.auth, original, body, checked.manifest.map(line => line.id), wire.createKey)
          : await api.create(state.auth, customerId, body, wire.createKey);
        active(session);
        const submitted = wire.created;
        check?.mark(wire.createKey,submitted.id);
        const acknowledged = await api.submit(state.auth, customerId, submitted.id, submitted.version, wire.submitKey)
          .catch(async error => {
            if (!original || (error instanceof HubHttpError && [401, 403, 404].includes(error.status))) throw error;
            active(session);
            const current = await api.detail(state.auth, customerId, submitted.id);
            active(session);
            if (current.orderNumber === original.orderNumber && current.version === submitted.version + 1 &&
              current.review === "SUBMITTED") return current;
            if (current.version !== submitted.version || current.review !== null) throw new ShopFixtureError("REJECTED");
            throw error;
          });
        active(session);
        const saved = await api.detail(state.auth, customerId, acknowledged.id);
        if (original) ensure(saved.orderNumber === original.orderNumber && acknowledged.orderNumber === original.orderNumber,
          "WRONG_ORDER_SCOPE");
        active(session);
        ensure(saved.version >= acknowledged.version && saved.review !== null, "SUBMIT_NOT_PERSISTED");
        check?.clear(wire.createKey);
        return { submissionId, draftId: draft.draftId, shopId: customerId, order: remember(session,readModel(saved, state.catalog)) };
      } catch (error) {
        if (!original && !wire.created && error instanceof HubHttpError && [400,403,404,409,422].includes(error.status)) {
          submissionCheck(transport.authority,session.member.userId,customerId).clear(wire.createKey);
        }
        translate(error, true);
      }
      finally { wire.busy = false; }
    },
    async decideIntake(session, orderId, input, key, receipt) {
      const state = active(session);
      const attempts = decisions.get(session) ?? new Map();
      decisions.set(session, attempts);
      const body = JSON.stringify([receipt, input]);
      const prior = attempts.get(orderId);
      if (prior?.busy) throw new ShopFixtureError("SENT_UNCERTAIN");
      const attempt = prior?.body === body ? prior : { body, key, busy: false };
      attempts.set(orderId, attempt);
      attempt.busy = true;
      try {
        await api.decideIntake(state.auth, session.member.shop.id, orderId, input, attempt.key);
        attempts.delete(orderId);
        active(session);
      } catch (error) {
        if (error instanceof HubHttpError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) {
          attempts.delete(orderId);
          if (error.status === 409) throw new ShopFixtureError("INTAKE_CONFLICT");
        }
        translate(error, true);
      } finally { attempt.busy = false; }
    },
    async cancelDraft(session,id,version,reason,key) {
      const state = active(session), draft = state.details.get(id);
      if (!draft || draft.version !== version || !draft.cancelBefore || draft.cancelBefore <= Date.now() ||
          !reason.trim() || reason.length > 2000) throw new ShopFixtureError("REJECTED");
      try {
        const result = await api.cancelDraft(state.auth,session.member.shop.id,id,version,reason.trim(),key);
        active(session);
        const saved = await api.detail(state.auth,session.member.shop.id,id);
        active(session);
        ensure(saved.version >= result.version && saved.status === "CANCELLED","CANCELLATION_NOT_PERSISTED");
        state.details.delete(id);
        remember(session,readModel(saved,state.catalog));
      } catch (error) { translate(error,true); }
    },
    async confirmService(session, orderId, version, fee, key, estimate) {
      const state = active(session);
      try {
        const result = await api.confirmService(state.auth, session.member.shop.id, orderId, version, fee, key, estimate);
        const saved = await api.detail(state.auth, session.member.shop.id, orderId);
        active(session);
        ensure(saved.version >= result.version && saved.serviceConfirmedAt !== null, "CONFIRMATION_NOT_PERSISTED");
      } catch (error) {
        if (error instanceof HubHttpError && error.status === 409)
          throw new ShopFixtureError(error.code === "HUB_WAREHOUSE_RECEIVING_CHANGED" ? "RECEIVING_CHANGED" : "QUOTE_CONFLICT");
        translate(error, true);
      }
    },
  };
}
