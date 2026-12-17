import { randomUUID } from "expo-crypto";
import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, Text, TextInput, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { HubHttpError, type ShopRegistration } from "../hub-live/transport";
import type { ShopFixtureSession } from "./fixture-repository";
import { useShopFixture } from "./shop-session";
import { ShopButton, ShopCard, ShopPage, styles } from "./shop-ui";

type Fields = ShopRegistration & { current: string; confirm: string };
type Key = keyof Fields;
type Errors = Partial<Record<Key | "general", string>>;
const empty: Fields = { username: "", fullName: "", phone: "", password: "", current: "", confirm: "" };
const bytes = (s: string) => [...s].reduce((sum, c) => {
  const n = c.codePointAt(0)!;
  return sum + (n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4);
}, 0);

export function validateCredentials(f: Fields, change: boolean) {
  const errors: Errors = {};
  if (!change) {
    const name = f.fullName.trim();
    if (!name || [...name].length > 150 || /\p{Cc}/u.test(name)) errors.fullName = "Nhập họ tên hợp lệ, tối đa 150 ký tự.";
    if (!/^(?:0|\+84)[1-9][0-9]{8,9}$/.test(f.phone.trim())) errors.phone = "Nhập số điện thoại bắt đầu bằng 0 hoặc +84.";
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,99}$/.test(f.username.trim())) errors.username = "Dùng 3–100 ký tự, bắt đầu bằng chữ không dấu hoặc số. Có thể thêm dấu chấm, gạch ngang và gạch dưới.";
  } else {
    if (!f.current || bytes(f.current) > 72) errors.current = "Kiểm tra mật khẩu hiện tại.";
    if (f.password === f.current) errors.password = "Chọn mật khẩu khác mật khẩu hiện tại.";
  }
  if (bytes(f.password) > 72) errors.password = "Mật khẩu vượt 72 byte. Ký tự có dấu có thể chiếm nhiều byte.";
  else if (change ? bytes(f.password) < 12 : [...f.password].length < 12 || !/\S/.test(f.password)) {
    errors.password = change ? "Mật khẩu mới phải có ít nhất 12 byte." : "Nhập ít nhất 12 ký tự, không chỉ gồm khoảng trắng.";
  }
  if (!f.confirm || f.password !== f.confirm) errors.confirm = "Mật khẩu xác nhận chưa khớp.";
  return errors;
}

function explain(error: unknown, change: boolean): Errors {
  if (error instanceof HubHttpError) {
    if (error.status === 429) return { general: "Bạn đã thử nhiều lần. Vui lòng đợi rồi thử lại." };
    switch (error.code) {
      case "USERNAME_EXISTS": return { username: "Tên này đã được dùng. Hãy đăng nhập hoặc chọn tên khác." };
      case "NO_ACTIVE_BRANCH": return { general: "Chưa có chi nhánh phục vụ. Vui lòng thử lại sau." };
      case "IDEMPOTENCY_CONFLICT": return { general: "Yêu cầu cũ khác nội dung. Hãy kiểm tra lại thông tin." };
      case "CURRENT_PASSWORD_INVALID": return { current: "Mật khẩu hiện tại chưa đúng." };
      case "PASSWORD_UNCHANGED": return { password: "Chọn mật khẩu khác mật khẩu hiện tại." };
    }
    if (error.status === 400) return { general: "Thông tin chưa hợp lệ. Hãy kiểm tra lại các trường." };
  }
  return { general: change ? "Chưa rõ mật khẩu đã đổi chưa. Kiểm tra kết nối và đăng nhập lại."
    : "Chưa rõ tài khoản đã tạo chưa. Thử đăng nhập hoặc gửi lại mà không sửa thông tin." };
}

type Props = { onBack(): void } & ({ owner: ShopFixtureSession; onRegistered?: never } |
  { owner?: never; onRegistered(username: string, password: string): void });

export function CredentialsForm({ owner, onRegistered, onBack }: Props) {
  const { repository, passwordChanged, expire } = useShopFixture();
  const [fields, setFields] = useState(empty);
  const [visible, setVisible] = useState<Partial<Record<Key, boolean>>>({});
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const requestKey = useRef("");
  const inputs = useRef<Partial<Record<Key, TextInput | null>>>({});
  const epoch = useRef(0);
  useFocusEffect(useCallback(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!flight.current) onBack();
      return true;
    });
    return () => back.remove();
  }, [onBack]));
  useFocusEffect(useCallback(() => () => {
    epoch.current++;
    setFields(empty);
    setVisible({});
    setErrors({});
    requestKey.current = "";
    flight.current = false;
    setBusy(false);
  }, []));
  const keys: Key[] = owner ? ["current", "password", "confirm"] : ["fullName", "phone", "username", "password", "confirm"];
  const labels = { current: "Mật khẩu hiện tại", password: owner ? "Mật khẩu mới" : "Mật khẩu",
    confirm: owner ? "Xác nhận mật khẩu mới" : "Xác nhận mật khẩu", username: "Tên đăng nhập", phone: "Số điện thoại", fullName: "Họ và tên" };
  const title = owner ? "Đổi mật khẩu" : "Tạo tài khoản";
  async function submit() {
    if (flight.current) return;
    const invalid = validateCredentials(fields, !!owner);
    setErrors(invalid);
    const first = keys.find(k => invalid[k]);
    if (first) { inputs.current[first]?.focus(); return; }
    Keyboard.dismiss();
    flight.current = true;
    setBusy(true);
    const started = epoch.current;
    try {
      if (owner) {
        await repository.changeShopPassword!(owner, fields.current, fields.password);
        passwordChanged(owner);
      } else {
        const username = fields.username.trim();
        requestKey.current ||= randomUUID();
        await repository.registerShop!({ username, password: fields.password, fullName: fields.fullName.trim(),
          phone: fields.phone.trim() }, requestKey.current);
        if (epoch.current === started) onRegistered(username, fields.password);
      }
    } catch (error) {
      if (owner && error instanceof HubHttpError && error.status === 401) expire(owner);
      else if (epoch.current === started) setErrors(explain(error, !!owner));
    } finally {
      if (epoch.current === started) { flight.current = false; setBusy(false); }
    }
  }
  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    <ShopPage title={title} onBack={busy ? undefined : onBack}>
      <ShopCard>
        {owner && <Text style={styles.body}>Đổi mật khẩu sẽ đăng xuất tài khoản trên tất cả thiết bị.</Text>}
        {keys.map((key, i) => {
          const secret = key === "password" || key === "current" || key === "confirm";
          const next = keys[i + 1];
          return <View key={key} style={{ gap: 4 }}>
            <Text style={styles.meta}>{labels[key]}</Text>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <TextInput ref={r => { inputs.current[key] = r; }} accessibilityLabel={labels[key]}
                style={[styles.input, { flex: 1, minWidth: 0, minHeight: 48 }]} editable={!busy}
                autoCapitalize={key === "fullName" ? "words" : "none"} autoComplete="off" autoCorrect={false}
                keyboardType={key === "phone" ? "phone-pad" : "default"} secureTextEntry={secret && !visible[key]}
                returnKeyType={next ? "next" : "done"} submitBehavior={next ? "submit" : "blurAndSubmit"}
                onSubmitEditing={() => next ? inputs.current[next]?.focus() : void submit()}
                value={fields[key]} onChangeText={value => {
                  if (flight.current) return;
                  if (key !== "confirm" && value !== fields[key]) requestKey.current = "";
                  setFields(prev => ({ ...prev, [key]: value }));
                  setErrors(prev => ({ ...prev, [key]: undefined, general: undefined }));
                }} />
              {secret && <Pressable accessibilityRole="button" accessibilityLabel={(visible[key] ? "Ẩn " : "Hiện ") + labels[key]}
                style={{ minWidth: 52, minHeight: 48, justifyContent: "center", alignItems: "center" }}
                onPress={() => setVisible(prev => ({ ...prev, [key]: !prev[key] }))}>
                <Text style={styles.actionText}>{visible[key] ? "Ẩn" : "Hiện"}</Text>
              </Pressable>}
            </View>
            {!!errors[key] && <Text accessibilityRole="alert" style={{ color: "#B91C1C" }}>{errors[key]}</Text>}
          </View>;
        })}
        {!!errors.general && <Text accessibilityRole="alert" style={{ color: "#B91C1C" }}>{errors.general}</Text>}
        {busy ? <ActivityIndicator accessibilityLabel="Đang xử lý" size="large" /> : <ShopButton primary label={title} onPress={submit} />}
      </ShopCard>
      {!busy && <ShopButton label={owner ? "Quay lại tài khoản" : "Đã có tài khoản? Đăng nhập"} onPress={onBack} />}
    </ShopPage>
  </KeyboardAvoidingView>;
}
