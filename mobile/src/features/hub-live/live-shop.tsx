import { FreightSummary } from "../shop/order-management/freight-summary";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text } from "react-native";
import { randomUUID } from "expo-crypto";
import { blankLine, normalizeManifest, setDraftLine, type DraftLineInput } from "../shop/create-order/draft";
import { PackageStep } from "../shop/create-order/wizard-steps";
import { ShopButton, ShopCard, styles } from "../shop/shop-ui";
import { LiveField, LivePage, QueryState, useLiveQuery, useOnlineCommand } from "./live-controls";
import { createShopHubAdapter } from "./shop-adapter";
import type { orderBody } from "./shop";
import type { HubSession, HubTransport } from "./transport";

type Adapter = ReturnType<typeof createShopHubAdapter>;
type Props = { api: Adapter; session: HubSession; customerId: string; onError(error: unknown): void; onBack(): void };
type CustomerBinding = NonNullable<HubSession["user"]["customers"]>[number];

export function reconcileCustomer(previous: string | null | undefined, customers: readonly CustomerBinding[]) {
  if (previous === undefined) return customers.length === 1 ? customers[0].id : null;
  return customers.some(customer => customer.id === previous) ? previous : null;
}

export function LiveShop({transport, session, onError, account}: {
  transport: HubTransport; session: HubSession; onError(error: unknown): void; account: ReactNode;
}) {
  const api = useMemo(() => createShopHubAdapter(transport), [transport]);
  const customers = session.user.customers;
  const [selection, setSelection] = useState<{ customers: typeof customers; id: string | null }>(() =>
    ({ customers, id: reconcileCustomer(undefined, customers ?? []) }));
  const drafts = useRef(new Map<string, DraftCache>());
  useEffect(() => {
    const authorized = new Set(customers?.map(item => item.id));
    for (const id of drafts.current.keys()) if (!authorized.has(id)) drafts.current.delete(id);
  }, [customers]);
  const customerId = selection.customers === customers ? selection.id : reconcileCustomer(selection.id, customers ?? []);
  if (selection.customers !== customers) setSelection({ customers, id: customerId });
  const picker = <ShopCard><Text style={styles.heading}>Hồ sơ khách hàng</Text>
    {!customers?.length && <Text accessibilityRole="alert">Tài khoản chưa được cấp hồ sơ khách hàng trên Hub.</Text>}
    {customers?.map(customer => <ShopButton key={customer.id} primary={customer.id === customerId}
      label={customer.name + " · " + customer.code} onPress={() => setSelection({ customers, id: customer.id })} />)}
  </ShopCard>;
  if (!customerId) return <LivePage title="Chọn hồ sơ Shop">{picker}{account}</LivePage>;
  return <CustomerOrders key={customerId} session={session} customerId={customerId} api={api} onError={onError}
    account={<>{picker}{account}</>} readDraft={() => drafts.current.get(customerId)}
    writeDraft={draft => { if (draft) drafts.current.set(customerId, draft); else drafts.current.delete(customerId); }} />;
}

function CustomerOrders({api, session, customerId, onError, account, readDraft, writeDraft}: Omit<Props, "onBack"> & {
  account: ReactNode; readDraft(): DraftCache | undefined; writeDraft(draft?: DraftCache): void;
}) {
  const [selected, select] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [showAccount, toggleAccount] = useState(false);
  const [page, setPage] = useState(1);
  const query = useLiveQuery(useCallback(() => api.list(session, customerId, page), [api, session, customerId, page]), onError);
  const back = () => { setCreating(false); select(undefined); query.refresh(); };
  const props = { api, session, customerId, onError, onBack: back };
  if (creating) return <LiveCreate {...props} readDraft={readDraft} writeDraft={writeDraft}
    onCreated={id => { writeDraft(); setCreating(false); select(id); }} />;
  if (selected) return <LiveOrder key={selected} id={selected} {...props} />;
  return <LivePage title="Đơn hàng Shop">
    <ShopButton label={showAccount ? "Về đơn hàng" : "Tài khoản"} onPress={() => toggleAccount(!showAccount)} />
    {showAccount ? account : <>
      <ShopButton label="Tạo đơn" primary onPress={() => setCreating(true)} />
      <QueryState query={query}>{data => <>
        {!data.items.length && <Text>Chưa có đơn hàng trong trang này.</Text>}
        {data.items.map(order => <ShopCard key={order.id}>
          <Text style={styles.heading}>{order.orderNumber}</Text><Text>{order.status}</Text>
          <ShopButton label={"Mở " + order.orderNumber} onPress={() => select(order.id)} />
        </ShopCard>)}
        {page > 1 && <ShopButton label="Trang trước" onPress={() => setPage(page - 1)} />}
        {data.page * data.pageSize < data.total && <ShopButton label="Trang tiếp" onPress={() => setPage(page + 1)} />}
      </>}</QueryState>
    </>}
  </LivePage>;
}


function LiveOrder({api, session, customerId, id, onError, onBack}: Props & {id: string}) {
  const query = useLiveQuery(useCallback(() => api.detail(session, customerId, id), [api, session, customerId, id]), onError);
  const tracking = useLiveQuery(useCallback(() => api.tracking(session, customerId, id), [api, session, customerId, id]), onError);
  const [blocked, setBlocked] = useState<number>();
  const action = useOnlineCommand(onError, conflict => {
    if (conflict) setBlocked(query.data?.version);
    query.refresh(); tracking.refresh();
  });
  return <LivePage title="Chi tiết đơn hàng">
    <ShopButton label="Quay lại đơn hàng" disabled={action.locked} onPress={onBack} />
    {action.state.message && <Text accessibilityRole="alert">{action.state.message}</Text>}
    {action.state.phase === "UNCERTAIN" && <ShopButton label="Thử lại cùng thao tác" onPress={action.retry} />}
    {action.conflicts.map(key => <Text key={key} style={styles.meta}>Mã thao tác cần đối soát {key}</Text>)}
    <QueryState query={query}>{order => <ShopCard>
      <Text style={styles.heading}>{order.orderNumber}</Text>
      <FreightSummary data={order} />
      <Text>Trạng thái đơn {order.status}{order.review ? " · " + order.review : ""}</Text>
      {order.items.map(item => <Text key={item.id}>{item.description} · {item.packages.length} kiện</Text>)}
      {order.status === "DRAFT" && (order.review === null || order.review === "NEEDS_INFORMATION") &&
        <ShopButton label="Gửi điều phối duyệt" disabled={action.locked} primary onPress={() => {
          const key = randomUUID(); action.start({ key, send: () => api.submit(session, customerId, id, order.version, key) });
        }} />}
      {order.status === "DRAFT" && order.review === "APPROVED" && <>
        {order.stops.map(stop => <Text key={stop.type}>{stop.address}</Text>)}
        {blocked === order.version && <Text>Chờ điều phối cập nhật phương án kho và cước.</Text>}
        <Text>Phí bảo vệ hàng {order.protectionFeeVnd.toLocaleString("vi-VN")} đ</Text>
        <ShopButton label={order.hubEstimatedAmountVnd != null ? "Đồng ý cặp kho và tổng cước dự kiến" : "Chấp nhận phí và xác nhận dịch vụ"} disabled={action.locked || blocked === order.version || order.stops.length !== 2} primary onPress={() => {
          const key = randomUUID(); action.start({ key, send: () => api.confirmService(session, customerId, id, order.version, order.protectionFeeVnd, key, order.hubEstimatedAmountVnd) });
        }} />
      </>}
    </ShopCard>}</QueryState>
    <Text style={styles.heading}>Theo dõi vận chuyển</Text>
    <QueryState query={tracking}>{data => <>
      {!data.trips.length && <Text>Chưa có hành trình được phân công.</Text>}
      {data.trips.map((stops) => <ShopCard key={stops[0].trip.id}>
        <Text style={styles.heading}>{stops[0].trip.number} · {stops[0].trip.status}</Text>
        {stops.map(stop => <Text key={stop.id}>Điểm {stop.sequence} · {stop.location?.name ?? stop.type} · {stop.status}</Text>)}
      </ShopCard>)}
      {data.packages.map(pkg => <ShopCard key={pkg.id}>
        <Text>{pkg.code} · {pkg.status} · {pkg.location?.name ?? pkg.trip?.number ?? "Chưa có vị trí lưu giữ"}</Text>
        {pkg.events.map(event => <Text style={styles.meta} key={event.id}>{event.type} · {new Date(event.at).toLocaleString("vi-VN")}</Text>)}
      </ShopCard>)}
      <Text style={styles.meta}>GPS, ETA dự đoán và chứng từ kho chưa có trong dữ liệu Hub dành cho Shop.</Text>
    </>}</QueryState>
  </LivePage>;
}

type DraftCache = {
  names: { sender: string; senderPhone: string; recipient: string; recipientPhone: string };
  route?: { sourceId: string; destinationId: string };
  times: { pickup: string; delivery: string };
  packageType: string;
  lines: readonly DraftLineInput[];
};

function LiveCreate({api, session, customerId, onError, onBack, onCreated, readDraft, writeDraft}: Props & {
  onCreated(id: string): void; readDraft(): DraftCache | undefined; writeDraft(draft?: DraftCache): void;
}) {
  const [initial] = useState(readDraft);
  const [step, setStep] = useState(0);
  const sequence = useRef(Math.max(0, ...(initial?.lines.map(line => Number(line.id)) ?? [])));
  const [names, setNames] = useState(initial?.names ?? { sender: "", senderPhone: "", recipient: "", recipientPhone: "" });
  const [page, setPage] = useState(1);
  const [observedAt] = useState(() => new Date().toISOString());
  const [route, setRoute] = useState<DraftCache["route"]>(initial?.route);
  const [times, setTimes] = useState(initial?.times ?? { pickup: "0", delivery: "0" });
  const [packageType, setPackageType] = useState(initial?.packageType ?? "");
  const [lines, setLines] = useState<readonly DraftLineInput[]>(initial?.lines ?? []);
  useEffect(() => { writeDraft({ names, route, times, packageType, lines }); }, [writeDraft, names, route, times, packageType, lines]);
  const manifest = normalizeManifest(lines);
  const catalog = useLiveQuery(useCallback(() => api.catalog(session, page), [api, session, page]), onError);
  const routes = useLiveQuery(useCallback(() => api.routes(session, observedAt, page), [api, session, observedAt, page]), onError);
  const labels = new Map(catalog.data?.items.map(hub => [hub.id, hub.name]));
  const action = useOnlineCommand(onError, () => undefined);
  const contactOk = names.sender.trim() && names.recipient.trim() &&
    /^\+?\d{9,15}$/.test(names.senderPhone.trim()) && /^\+?\d{9,15}$/.test(names.recipientPhone.trim());
  const timingOk = Object.values(times).every(value => /^\d{1,4}$/.test(value) && Number(value) <= 1440);
  const hubName = (id: string) => labels.get(id) ?? id;
  function create() {
    if (!contactOk || !timingOk || !route || !manifest || !packageType.trim()) return;
    const input: Parameters<typeof orderBody>[0] = { customerId, ...route,
      sender: { name: names.sender.trim(), phone: names.senderPhone.trim() },
      recipient: { name: names.recipient.trim(), phone: names.recipientPhone.trim() },
      pickupMinutes: Number(times.pickup), deliveryMinutes: Number(times.delivery),
      items: manifest.map(line => ({ description: line.name, packageType: packageType.trim(),
        packages: Array.from({ length: line.quantity }, () => ({ lengthCm: line.dimensionsMm[0] / 10,
          widthCm: line.dimensionsMm[1] / 10, heightCm: line.dimensionsMm[2] / 10, weightKg: line.weightG / 1000 })) })),
    };
    const key = randomUUID();
    action.start({ key, send: async () => {
      const result = await api.create(session, customerId, input, key);
      onCreated(result.id);
      return result;
    } });
  }

  return <LivePage title="Tạo đơn Hub">
    <Text style={styles.heading}>{["Liên hệ", "Tuyến kho", "Kiện hàng", "Xác nhận"][step]}</Text>
    {action.state.message && <Text accessibilityRole="alert">{action.state.message}</Text>}
    {action.state.phase === "UNCERTAIN" && <ShopButton label="Thử lại cùng thao tác" onPress={action.retry} />}
    {step === 0 && <>
      <LiveField label="Người gửi" value={names.sender} onChange={sender => setNames({...names, sender})} />
      <LiveField label="Điện thoại người gửi" value={names.senderPhone} onChange={senderPhone => setNames({...names, senderPhone})} />
      <LiveField label="Người nhận" value={names.recipient} onChange={recipient => setNames({...names, recipient})} />
      <LiveField label="Điện thoại người nhận" value={names.recipientPhone} onChange={recipientPhone => setNames({...names, recipientPhone})} />
    </>}
    {step === 1 && <>
      {catalog.error && <Text accessibilityRole="alert">{catalog.error}</Text>}
      <QueryState query={routes}>{data => <>
        {!data.items.some(item => item.effective) && <Text>Trang này chưa có tuyến khả dụng.</Text>}
        {data.items.filter(item => item.effective).map(item => <ShopButton key={item.id}
          primary={route?.sourceId === item.sourceId && route?.destinationId === item.destinationId}
          label={hubName(item.sourceId) + " → " + hubName(item.destinationId)}
          onPress={() => setRoute({ sourceId: item.sourceId, destinationId: item.destinationId })} />)}
        {page > 1 && <ShopButton label="Tuyến trang trước" onPress={() => setPage(page - 1)} />}
        {data.page * data.pageSize < data.total && <ShopButton label="Tuyến trang tiếp" onPress={() => setPage(page + 1)} />}
      </>}</QueryState>
      <LiveField label="Phút phục vụ kho nguồn" value={times.pickup} onChange={pickup => setTimes({...times, pickup})} />
      <LiveField label="Phút phục vụ kho đích" value={times.delivery} onChange={delivery => setTimes({...times, delivery})} />
    </>}
    {step === 2 && <><LiveField label="Loại bao bì" value={packageType} onChange={setPackageType} /><PackageStep lines={lines} manifest={manifest} showErrors={lines.length > 0}
      onAdd={() => setLines([...lines, blankLine(String(++sequence.current))])}
      onChange={line => setLines(setDraftLine(lines, line))} onRemove={id => setLines(lines.filter(line => line.id !== id))} /></>}
    {step === 3 && route && <ShopCard><Text>{names.sender} → {names.recipient}</Text>
      <Text>{hubName(route.sourceId)} → {hubName(route.destinationId)}</Text>
      <Text>{manifest?.reduce((total, line) => total + line.quantity, 0)} kiện · {packageType.trim()}</Text>
      <ShopButton label="Tạo bản nháp" primary disabled={action.locked} onPress={create} /></ShopCard>}
    {step < 3 && <ShopButton label="Tiếp tục" primary
      disabled={step === 0 ? !contactOk : step === 1 ? !route || !timingOk : !manifest || !packageType.trim() || packageType.length > 50} onPress={() => setStep(step + 1)} />}
    <ShopButton label={step ? "Quay lại bước trước" : "Thoát tạo đơn"} disabled={action.locked}
      onPress={() => step ? setStep(step - 1) : onBack()} />
  </LivePage>;
}
