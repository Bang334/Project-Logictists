import { LookupChoice } from "./create-order/lookup-choice";
import { LoadingSurface, ReadWarning } from "../../shared/components/ReadState";
import { CredentialsForm } from "./credentials-form";
import { useCallback, useState } from "react";
import { KeyboardAvoidingView, Platform, Text, TextInput, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { FullScreenLoader } from "../../shared/components/FullScreenLoader";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { compactReference } from "../../shared/format-reference";
import { StitchIcon } from "../../shared/components/StitchIcon";
import { ShopFixtureError, fixtureErrorText } from "./fixture-repository";
import type { ShopFixtureSession } from "./fixture-repository";
import { orderLifecycle, orderLabels, summarizePackages } from "./read-model";
import type { OrderStage, ShopHomeReadModel } from "./read-model";
import { useShopFixture } from "./shop-session";
import { OrderBadge, ShopButton, ShopCard, ShopHeading, ShopPage, ShopReference, ShopRoute, styles } from "./shop-ui";
import { orderNumber as vnNumber, orderTimingLabel } from "./order-management/order-format";

const metrics: OrderStage[] = ["REVIEW", "RECEIPT", "RECEIVED", "PLANNING", "IN_TRANSIT",
  "DRIVER_REPORTED", "PARTIALLY_ACCEPTED", "COMPLETED", "EXCEPTION"];

export function ShopLoginScreen() {
  const { state, signIn, chooseShop, logout, repository } = useShopFixture();
  const [register, setRegister] = useState(false);
  const [created, setCreated] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [inputError, setInputError] = useState<string>();
  if (state.phase === "SIGNING_IN") return <FullScreenLoader />;
  if (state.phase === "CHOOSE_SHOP") return <ShopPage title="Chọn cửa hàng">
    {state.selection.customers.map(customer => <ShopButton key={customer.id}
      label={customer.name + " · " + customer.code} onPress={() => chooseShop(customer.id)} />)}
    <ShopButton label="Quay lại đăng nhập" onPress={logout} />
  </ShopPage>;

  if (register && repository.registerShop) return <CredentialsForm onBack={() => setRegister(false)}
    onRegistered={(name, secret) => {
      setRegister(false);
      setUsername(name);
      setPassword("");
      setInputError(undefined);
      setCreated(true);
      void signIn(name, secret);
    }} />;

  function submit() {
    setCreated(false);
    const name = username.trim();
    // Count UTF-8 bytes without depending on a platform-specific encoder.
    const bytes = [...password].reduce((size, value) => {
      const code = value.codePointAt(0) ?? 0;
      return size + (code <= 127 ? 1 : code <= 2047 ? 2 : code <= 65535 ? 3 : 4);
    }, 0);
    if (!name || name.length > 100 || !bytes || bytes > 72) {
      setInputError("Nhập tên đăng nhập và mật khẩu hợp lệ (tối đa 72 byte UTF-8 cho mật khẩu).");
      return;
    }
    setInputError(undefined);
    setPassword("");
    void signIn(name, password);
  }

  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    <ShopPage title="Đăng nhập">
      {created && state.phase === "ANONYMOUS" && <Text style={styles.body}>Tài khoản đã tạo. Hãy đăng nhập lại bằng mật khẩu vừa chọn.</Text>}
      {inputError || (state.phase === "ANONYMOUS" && state.message)
        ? <ScreenMessage message={inputError ?? (state.phase === "ANONYMOUS" ? state.message ?? "" : "")} /> : null}
      <ShopCard>
        {!repository.live && <Text style={styles.body}>Dùng tài khoản mẫu để xem dữ liệu Shop QA trên thiết bị này.</Text>}
        <Text style={styles.meta}>Tên đăng nhập</Text>
        <TextInput value={username} onChangeText={setUsername} style={styles.input} accessibilityLabel="Tên đăng nhập"
          autoComplete="off" autoCapitalize="none" autoCorrect={false} maxLength={100} />
        <Text style={styles.meta}>Mật khẩu</Text>
        <TextInput value={password} onChangeText={setPassword} style={styles.input} accessibilityLabel="Mật khẩu"
          secureTextEntry autoComplete="off" maxLength={72} onSubmitEditing={submit} />
        <ShopButton label="Đăng nhập" onPress={submit} primary />
      </ShopCard>
      {repository.registerShop && <ShopButton label="Chưa có tài khoản? Đăng ký ngay"
        onPress={() => { setPassword(""); setRegister(true); }} />}
    </ShopPage>
  </KeyboardAvoidingView>;
}

type Loaded = { session: ShopFixtureSession; attempt: number } & (
  { data: ShopHomeReadModel; stale?: boolean } | { message: string }
);

export function ShopHomeScreen() {
  const { state, repository, expire } = useShopFixture();
  const router = useRouter();
  const session = state.phase === "ACTIVE" ? state.session : null;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Loaded>();
  useFocusEffect(useCallback(() => {
    if (!session) return;
    let current = true;
    void repository.home(session).then(data => {
      if (current) setResult({ session, attempt, data });
    }, (error: unknown) => {
      if (!current) return;
      if (error instanceof ShopFixtureError && error.code === "SESSION_EXPIRED") expire(session);
      else setResult(prev => error instanceof ShopFixtureError && error.code === "ORDERS_UNAVAILABLE" &&
        prev?.session === session && "data" in prev ? {...prev,attempt,stale:true} :
        { session, attempt, message: fixtureErrorText.HOME_UNAVAILABLE });
    });
    return () => { current = false; };
  }, [attempt, expire, repository, session]));

  if (!session) return null;
  const loaded = result?.session === session && (result.attempt === attempt || "data" in result) ? result : undefined;
  return <ShopPage title="Trang chủ" onAccount={() => router.navigate("/shop/account")}
    onRefresh={() => setAttempt(value => value + 1)}>
    <View style={styles.headingRow}>
      <View style={styles.iconTile}><StitchIcon name="orders"/></View>
      <View style={{flex:1}}><Text numberOfLines={2} style={styles.heading}>{session.member.shop.name}</Text>
        <Text style={styles.meta}>Khách hàng liên kho</Text></View>
      {loaded && loaded.attempt !== attempt && <Text style={styles.meta}>Đang cập nhật…</Text>}
    </View>
    {loaded && "data" in loaded && !!loaded.data?.actions?.length && <ShopCard>
      <Text style={styles.heading}>Cần bạn xử lý · {loaded.data.actions.length}</Text>
      {loaded.data.actions.slice(0,2).map((item,index) => <ShopButton key={item.id} primary={!index && !loaded.stale}
        displayLabel={(item.live?.canConfirmService ? "Xem kho và cước" : item.live?.needsInformation ? "Bổ sung thông tin" :
          item.live?.canResume ? "Tiếp tục gửi duyệt" : "Đối soát kiện") + " · " + (item.number ?? item.id).slice(-8)}
        label={(item.number ?? item.id) + " · " + item.live?.label}
        onPress={() => router.navigate({pathname:"/shop/orders/[orderId]",params:{orderId:item.id}})} />)}
    </ShopCard>}
    {loaded && "data" in loaded && loaded.stale && <ReadWarning message="Không cập nhật được. Đang hiển thị lần tải gần nhất. Kéo xuống để thử lại."/>}
    {repository.live && loaded && "data" in loaded && loaded.data?.actions?.length ?
      <ShopButton label="Bắt đầu tạo yêu cầu" primary={!loaded.data.actions?.length} onPress={() => router.navigate("/shop/create")} /> :
    <View style={styles.hero}>
      <View style={styles.headingRow}>
        <StitchIcon name="truck" size={25} color="#93CCFF" />
        <Text style={[styles.eyebrow, { color: "#CCECFF" }]}>VẬN CHUYỂN LIÊN KHO</Text>
      </View>
      <Text accessibilityRole="header" style={styles.heroTitle}>Gửi hàng liên kho</Text>
      <Text style={styles.heroText}>Ký gửi tại kho nguồn và nhận tại kho đích.</Text>
      <ShopButton label="Bắt đầu tạo yêu cầu" onPress={() => router.navigate("/shop/create")} />
    </View>}
    {!loaded ? <LoadingSurface label="Đang tải dữ liệu Shop…" />
      : "message" in loaded ? <ShopCard><ScreenMessage message={loaded.message} />
        <ShopButton label="Thử tải lại" onPress={() => setAttempt(value => value + 1)} /></ShopCard>
      : <HomeOrders data={loaded.data} onOpenOrders={() => router.navigate("/shop/orders")}
        live={repository.live}
        onOpenDetail={orderId => router.push({ pathname: "/shop/orders/[orderId]", params: { orderId } })} />}
  </ShopPage>;
}

function HomeOrders({ data, onOpenOrders, onOpenDetail, live }: {
  data: ShopHomeReadModel; onOpenOrders: () => void; onOpenDetail: (orderId: string) => void; live?: boolean;
}) {
  const [stats, setStats] = useState(false);
  if (!data.total) return <ShopCard><Text style={styles.meta}>Shop chưa có đơn liên kho.</Text></ShopCard>;
  const recent = data.recent.filter(order => !live || !data.actions?.slice(0,2).some(action => action.id === order.id));
  const displayedMetrics = live ? (["REVIEW", "RECEIPT", "PLANNING", "IN_TRANSIT", "COMPLETED", "CANCELLED"] as const) : metrics;
  return <>
    <ShopCard>
      {live ? <Text style={styles.heading}>Tổng quan đơn hàng</Text> : <ShopHeading icon="orders" title="Theo dõi vận hành" />}
      <Text style={styles.meta}>Tổng số đơn · {data.total}</Text>
      {live && !stats && <View style={[styles.headingRow,{alignItems:"stretch"}]}>
        {(["REVIEW","RECEIPT","IN_TRANSIT"] as const).map(key => <View key={key}
          style={[styles.metric,key==="IN_TRANSIT" && styles.metricHighlight,{flex:1,flexBasis:0,flexDirection:"column",alignItems:"flex-start",justifyContent:"space-between"}]}>
          <Text style={styles.meta}>{key==="REVIEW" ? "Chờ duyệt" : key==="RECEIPT" ? "Chờ nhận đủ" : "Đang đi"}</Text>
          <Text style={styles.metricValue}>{data.metrics[key] ?? 0}</Text>
        </View>)}
      </View>}
      {(!live || stats) && <View style={styles.metricGrid}>
        {displayedMetrics.map(key => <View key={key} style={[styles.metric, key === "IN_TRANSIT" && styles.metricHighlight]}
          accessible accessibilityLabel={orderLabels[key] + ": " + (data.metrics[key] ?? 0) + " đơn"}>
          <Text style={styles.meta}>{orderLabels[key]}</Text>
          <Text style={styles.metricValue}>{data.metrics[key] ?? 0}</Text>
        </View>)}
      </View>}
      {live && <ShopButton label={stats ? "Ẩn thống kê" : "Xem thống kê đơn"} onPress={() => setStats(!stats)} />}
      {data.awaitingCompletion > 0 && <Text style={styles.meta}>Chờ xác nhận hoàn thành · {data.awaitingCompletion}</Text>}
    </ShopCard>
    <View style={styles.list}>
      {!!recent.length && <Text accessibilityRole="header" style={styles.heading}>{live ? "Đơn đang đi và gần đây" : "Đơn liên kho gần đây"}</Text>}
      {recent.map(order => {
        const totals = summarizePackages(order.packages);
        const timing = orderTimingLabel(order.timing);
        return <ShopCard key={order.id} testID={"shop-order-" + order.id}
          label={"Chi tiết " + (order.number ?? order.id)} onPress={live ? () => onOpenDetail(order.id) : undefined}>
          <View style={styles.headingRow}>
            <View style={styles.iconTile}><StitchIcon name="parcel" /></View>
            <View style={styles.headerText}><ShopReference code={order.number ?? order.id} /></View>
            {live && <StitchIcon name="chevron" size={15} />}
          </View>
          <OrderBadge lifecycle={orderLifecycle(order)} label={order.live?.label ?? orderLabels[orderLifecycle(order)]} />
          <ShopRoute source={order.source.name} destination={order.destination.name} />
          <Text style={styles.meta}>{totals.quantity} kiện · {vnNumber.format(totals.weightKg)} kg · {vnNumber.format(totals.volumeM3)} m³</Text>
          {timing && <Text style={styles.meta}>{timing}</Text>}
          {order.exception && <Text style={styles.meta}>Có ngoại lệ</Text>}
          {!live && <ShopButton label={"Chi tiết " + (order.number ?? order.id)} displayLabel="Xem chi tiết đơn" onPress={() => onOpenDetail(order.id)} />}
        </ShopCard>;
      })}
      {data.total > 0 && <ShopButton label="Xem tất cả đơn hàng" onPress={onOpenOrders} />}
    </View>
  </>;
}

export function ShopAccountScreen() {
  const [changing, setChanging] = useState(false);
  const { state, logout, repository } = useShopFixture();
  if (state.phase !== "ACTIVE") return null;
  const { member } = state.session;
  if (changing) return <CredentialsForm owner={state.session} onBack={() => setChanging(false)} />;
  return <ShopPage title="Tài khoản">
    <ShopCard>
      <ShopHeading icon="account" title={member.fullName} detail={member.username} />
      {member.email ? <Text style={styles.meta}>{member.email}</Text> : null}
      {member.fullName.trim() !== member.shop.name.trim() && <ShopHeading icon="hub" title={member.shop.name} />}
      {member.shop.code && <Text style={styles.badge}>Mã Shop · {compactReference(member.shop.code)}</Text>}
      <Text style={styles.body}>{member.membershipLabel}</Text>
      {member.shop.contact ? <Text style={styles.meta}>Liên hệ Shop · {member.shop.contact}</Text> : null}
      {!member.shop.code && !repository.live && <Text style={styles.meta}>Phạm vi · Chỉ dữ liệu mẫu của {member.shop.id}</Text>}
    </ShopCard>
    {(repository.lookupFor || repository.addressProvider) && <LookupChoice user={member.userId} shop={member.shop.id} account />}
    {repository.changeShopPassword && <ShopButton label="Đổi mật khẩu" onPress={() => setChanging(true)} />}
    <ShopButton label="Đăng xuất" onPress={logout} />
  </ShopPage>;
}
