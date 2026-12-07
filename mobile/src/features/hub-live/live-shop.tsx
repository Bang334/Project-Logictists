import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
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
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function LiveShop({transport, session, onError, account}: {
  transport: HubTransport; session: HubSession; onError(error: unknown): void; account: ReactNode;
}) {
  const api = useMemo(() => createShopHubAdapter(transport), [transport]);
  const [input, setInput] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [selected, select] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [showAccount, toggleAccount] = useState(false);
  const [page, setPage] = useState(1);
  const query = useLiveQuery(useCallback(() => customerId ? api.list(session, customerId, page) :
    Promise.resolve({ items: [], total: 0, page: 1, pageSize: 25 }), [api, session, customerId, page]), onError);
  const back = () => { setCreating(false); select(undefined); query.refresh(); };
  const props = { api, session, customerId, onError, onBack: back };
  if (creating) return <LiveCreate key={customerId} {...props} onCreated={id => { setCreating(false); select(id); }} />;
  if (selected) return <LiveOrder key={selected} id={selected} {...props} />;
  return <LivePage title="Đơn hàng Shop">
    <ShopButton label={showAccount ? "Về đơn hàng" : "Tài khoản"} onPress={() => toggleAccount(!showAccount)} />
    {showAccount ? account : <>
      <ShopCard><LiveField label="Mã khách hàng Hub" value={input} onChange={setInput} />
        <Text style={styles.meta}>Dùng mã khách hàng do điều phối cung cấp. Máy chủ kiểm tra quyền của tài khoản.</Text>
        <ShopButton label="Mở đơn của khách hàng" disabled={!uuid.test(input.trim())}
          onPress={() => { setCustomerId(input.trim().toLowerCase()); setPage(1); query.refresh(); }} />
      </ShopCard>
      {customerId && <>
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
    </>}
  </LivePage>;
}

function LiveOrder({api, session, customerId, id, onError, onBack}: Props & {id: string}) {
  const query = useLiveQuery(useCallback(() => api.detail(session, customerId, id), [api, session, customerId, id]), onError);
  const tracking = useLiveQuery(useCallback(() => api.tracking(session, customerId, id), [api, session, customerId, id]), onError);
  const action = useOnlineCommand(onError, () => { query.refresh(); tracking.refresh(); });
  return <LivePage title="Chi tiết đơn hàng">
    <ShopButton label="Quay lại đơn hàng" disabled={action.locked} onPress={onBack} />
    {action.state.message && <Text accessibilityRole="alert">{action.state.message}</Text>}
    {action.state.phase === "UNCERTAIN" && <ShopButton label="Thử lại cùng thao tác" onPress={action.retry} />}
    {action.conflicts.map(key => <Text key={key} style={styles.meta}>Mã thao tác cần đối soát {key}</Text>)}
    <QueryState query={query}>{order => <ShopCard>
      <Text style={styles.heading}>{order.orderNumber}</Text>
      <Text>Trạng thái đơn {order.status}{order.review ? " · " + order.review : ""}</Text>
      {order.items.map(item => <Text key={item.id}>{item.description} · {item.packages.length} kiện</Text>)}
      {order.status === "DRAFT" && (order.review === null || order.review === "NEEDS_INFORMATION") &&
        <ShopButton label="Gửi điều phối duyệt" disabled={action.locked} primary onPress={() => {
          const key = randomUUID(); action.start({ key, send: () => api.submit(session, customerId, id, order.version, key) });
        }} />}
      {order.status === "DRAFT" && order.review === "APPROVED" && <>
        <Text>Phí bảo vệ hàng {order.protectionFeeVnd.toLocaleString("vi-VN")} đ</Text>
        <ShopButton label="Chấp nhận phí và xác nhận dịch vụ" disabled={action.locked} primary onPress={() => {
          const key = randomUUID(); action.start({ key, send: () => api.confirmService(session, customerId, id, order.version, order.protectionFeeVnd, key) });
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

function LiveCreate({api, session, customerId, onError, onBack, onCreated}: Props & {onCreated(id: string): void}) {
  const [step, setStep] = useState(0);
  const sequence = useRef(0);
  const [names, setNames] = useState({ sender: "", senderPhone: "", recipient: "", recipientPhone: "" });
  const [page, setPage] = useState(1);
  const [observedAt] = useState(() => new Date().toISOString());
  const [route, setRoute] = useState<{ sourceId: string; destinationId: string }>();
  const [times, setTimes] = useState({ pickup: "0", delivery: "0" });
  const [packageType, setPackageType] = useState("");
  const [lines, setLines] = useState<readonly DraftLineInput[]>([]);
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
