import { useCallback, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Text, TextInput, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { FullScreenLoader } from "../../shared/components/FullScreenLoader";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { driverTheme } from "../../shared/theme/driver-theme";
import { compactReference } from "../../shared/format-reference";
import { ShopFixtureError, fixtureErrorText } from "./fixture-repository";
import type { ShopFixtureSession } from "./fixture-repository";
import { orderLifecycle, orderLabels, summarizePackages } from "./read-model";
import type { OrderStage, ShopHomeReadModel } from "./read-model";
import { useShopFixture } from "./shop-session";
import { ShopButton, ShopCard, ShopPage, ShopReference, styles } from "./shop-ui";
import { orderNumber as vnNumber, orderTimingLabel } from "./order-management/order-format";

const metrics: OrderStage[] = ["REVIEW", "RECEIPT", "RECEIVED", "PLANNING", "IN_TRANSIT",
  "DRIVER_REPORTED", "PARTIALLY_ACCEPTED", "COMPLETED", "EXCEPTION"];

export function ShopLoginScreen() {
  const { state, signIn, chooseShop, logout, repository } = useShopFixture();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [inputError, setInputError] = useState<string>();
  if (state.phase === "SIGNING_IN") return <FullScreenLoader />;
  if (state.phase === "CHOOSE_SHOP") return <ShopPage title="Chọn cửa hàng">
    {state.selection.customers.map(customer => <ShopButton key={customer.id}
      label={customer.name + " · " + customer.code} onPress={() => chooseShop(customer.id)} />)}
    <ShopButton label="Quay lại đăng nhập" onPress={logout} />
  </ShopPage>;

  function submit() {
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
    </ShopPage>
  </KeyboardAvoidingView>;
}

type Loaded = { session: ShopFixtureSession; attempt: number } & (
  { data: ShopHomeReadModel } | { message: string }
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
      else setResult({ session, attempt, message: fixtureErrorText.HOME_UNAVAILABLE });
    });
    return () => { current = false; };
  }, [attempt, expire, repository, session]));

  if (!session) return null;
  const loaded = result?.session === session && result.attempt === attempt ? result : undefined;
  return <ShopPage title="Trang chủ">
    <ShopCard>
      <Text style={styles.badge} accessibilityLabel={session.member.shop.code ?? session.member.shop.id}>
        Mã Shop · {compactReference(session.member.shop.code ?? session.member.shop.id)}
      </Text>
      <Text style={styles.heading}>{session.member.shop.name}</Text>
    </ShopCard>
    <View style={styles.hero}>
      <Text accessibilityRole="header" style={styles.heroTitle}>Gửi hàng liên kho</Text>
      <Text style={styles.heroText}>Ký gửi tại kho nguồn và nhận tại kho đích.</Text>
      <ShopButton label="Bắt đầu tạo yêu cầu" onPress={() => router.navigate("/shop/create")} />
    </View>
    {!loaded ? <ShopCard><ActivityIndicator color={driverTheme.colors.primary}
      accessibilityLabel="Đang tải dữ liệu Shop" /><Text style={styles.meta}>Đang tải dữ liệu Shop…</Text></ShopCard>
      : "message" in loaded ? <ShopCard><ScreenMessage message={loaded.message} />
        <ShopButton label="Thử tải lại" onPress={() => setAttempt(value => value + 1)} /></ShopCard>
      : <HomeOrders data={loaded.data} onOpenOrders={() => router.navigate("/shop/orders")}
        onOpenDetail={orderId => router.push({ pathname: "/shop/orders/[orderId]", params: { orderId } })} />}
  </ShopPage>;
}

function HomeOrders({ data, onOpenOrders, onOpenDetail }: {
  data: ShopHomeReadModel; onOpenOrders: () => void; onOpenDetail: (orderId: string) => void;
}) {
  return <>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Theo dõi vận hành</Text>
      <Text style={styles.meta}>Tổng số đơn · {data.total}</Text>
      {data.total > 0 && <View style={styles.metricGrid}>
        {metrics.map(key => <View key={key} style={[styles.metric, key === "IN_TRANSIT" && styles.metricHighlight]}
          accessible accessibilityLabel={orderLabels[key] + ": " + data.metrics[key] + " đơn"}>
          <Text style={styles.meta}>{orderLabels[key]}</Text>
          <Text style={styles.metricValue}>{data.metrics[key]}</Text>
        </View>)}
      </View>}
      {data.awaitingCompletion > 0 && <Text style={styles.meta}>Chờ xác nhận hoàn thành · {data.awaitingCompletion}</Text>}
    </ShopCard>
    <View style={styles.list}>
      <Text accessibilityRole="header" style={styles.heading}>Đơn liên kho gần đây</Text>
      {data.recent.length === 0 && <ShopCard><Text style={styles.meta}>Shop chưa có đơn liên kho.</Text></ShopCard>}
      {data.recent.map(order => {
        const totals = summarizePackages(order.packages);
        const timing = orderTimingLabel(order.timing);
        return <ShopCard key={order.id} testID={"shop-order-" + order.id}>
          <ShopReference code={order.number ?? order.id} />
          <Text style={styles.badge}>{order.live?.label ?? orderLabels[orderLifecycle(order)]}</Text>
          <View style={styles.timeline}>
            <Text style={styles.body}>Kho nguồn · {order.source.name}</Text>
            <Text style={styles.body}>Kho đích · {order.destination.name}</Text>
          </View>
          <Text style={styles.meta}>{totals.quantity} kiện · {vnNumber.format(totals.weightKg)} kg · {vnNumber.format(totals.volumeM3)} m³</Text>
          {timing && <Text style={styles.meta}>{timing}</Text>}
          {order.exception && <Text style={styles.meta}>Có ngoại lệ</Text>}
          <ShopButton label={"Chi tiết " + (order.number ?? order.id)} displayLabel="Xem chi tiết đơn" onPress={() => onOpenDetail(order.id)} />
        </ShopCard>;
      })}
      {data.total > 0 && <ShopButton label="Xem tất cả đơn hàng" onPress={onOpenOrders} />}
    </View>
  </>;
}

export function ShopAccountScreen() {
  const { state, logout } = useShopFixture();
  if (state.phase !== "ACTIVE") return null;
  const { member } = state.session;
  return <ShopPage title="Tài khoản">
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>{member.fullName}</Text>
      <Text style={styles.body}>{member.username}</Text>
      {member.email ? <Text style={styles.meta}>{member.email}</Text> : null}
    </ShopCard>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>{member.shop.name}</Text>
      <Text style={styles.body}>Mã Shop · {member.shop.code ?? member.shop.id}</Text>
      <Text style={styles.body}>{member.membershipLabel}</Text>
      {member.shop.contact ? <Text style={styles.meta}>Liên hệ Shop · {member.shop.contact}</Text> : null}
      {!member.shop.code && <Text style={styles.meta}>Phạm vi · Chỉ dữ liệu mẫu của {member.shop.id}</Text>}
    </ShopCard>
    <ShopButton label="Đăng xuất" onPress={logout} />
  </ShopPage>;
}
