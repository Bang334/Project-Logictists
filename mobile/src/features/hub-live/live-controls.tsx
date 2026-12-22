import { proofMessage } from "./evidence-rights";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, TextInput } from "react-native";
import { ShopButton, ShopPage, styles } from "../shop/shop-ui";
import { HubHttpError } from "./transport";
import type { PropsWithChildren, ReactNode } from "react";

export function LivePage({title, children}: PropsWithChildren<{title: string}>) {
  return <ShopPage title={title} authority="HUB LIVE">{children}</ShopPage>;
}

export function LiveField({label, value, onChange, secret = false}: {
  label: string; value: string; onChange: (value: string) => void; secret?: boolean;
}) {
  return <><Text style={styles.meta}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} style={styles.input} autoCapitalize="none"
      secureTextEntry={secret} onChangeText={onChange} /></>;
}

export function liveError(error: unknown) {
  if (error instanceof HubHttpError) {
    if (error.status === 404 && error.code === "ASSIGNMENT_NOT_FOUND") return "Phân công không còn khả dụng. Quay lại lịch để xem cập nhật.";
    if (error.code === "HUB_EXECUTION_SESSION_REQUIRED") return "Cần mở phiên thực hiện trước khi xác nhận tại kho.";
    const reason = proofMessage(error.code);
    if (reason) return reason;
    if (error.code === "READ_TIMEOUT") return "Máy chủ phản hồi quá lâu. Kiểm tra kết nối rồi thử lại.";
    if (error.code === "NO_SCOPE") return "Tài khoản chưa được cấp quyền trên Hub.";
    if (error.code === "TRACKING_SESSION_STORAGE_REQUIRED") return "Máy chủ chưa hỗ trợ lưu phiên theo dõi. GPS chưa được bật.";
    if (error.code === "VERSION_CONFLICT") return "Phiên bản đã đổi. Đọc dữ liệu mới trước khi gửi thao tác khác.";
    if (error.code === "INVALID_INCIDENT_TIME") return "Máy chủ từ chối thời điểm báo sự cố. Kiểm tra ngày giờ tự động của thiết bị rồi tạo báo cáo mới.";
    if (error.code === "EXECUTION_ALREADY_ACTIVE") return "Phiên thực hiện trước vẫn còn hiệu lực. Chờ phiên đó hết hạn rồi thử lại.";
    if (error.code === "START_SESSION_CHANGED") return "Lệnh bắt đầu đang chờ thuộc phiên đăng nhập trước. Liên hệ điều phối để đối soát.";
    if (error.code === "DRIVER_RESERVATION_UNRESOLVED") return "Không xác định được lượt giữ lịch tài xế. Liên hệ điều phối.";
    if (error.status === 401) return "Phiên đã hết hạn. Hãy đăng nhập lại.";
    if (error.status === 403) return "Tài khoản không có quyền thực hiện.";
    if (error.status === 404) return "Không tìm thấy dữ liệu trong phạm vi tài khoản.";
    return "Máy chủ chưa xác nhận thao tác.";
  }
  return "Chưa xác nhận được dữ liệu Hub. Kiểm tra kết nối rồi thử lại.";
}

export function useLiveQuery<T>(read: () => Promise<T>, onError: (error: unknown) => void) {
  const [result, setResult] = useState<{ read: typeof read; generation: number; data?: T; error?: string }>();
  const [{ generation, quiet }, setRequest] = useState({ generation: 0, quiet: false });
  const inFlight = useRef(false);
  const refresh = useCallback(() => setRequest(request => ({ generation: request.generation + 1, quiet: false })), []);
  const refreshInBackground = useCallback(() => {
    if (!inFlight.current) setRequest(request => ({ generation: request.generation + 1, quiet: true }));
  }, []);
  useEffect(() => {
    let live = true;
    inFlight.current = true;
    void read().then(data => {
      if (live) setResult({ read, generation, data });
    }, error => {
      if (!live) return;
      const accessLost = error instanceof HubHttpError && [401, 403, 404].includes(error.status);
      setResult(previous => ({ read, generation, error: liveError(error),
        data: quiet && !accessLost && previous?.read === read ? previous.data : undefined }));
      onError(error);
    }).finally(() => {
      if (live) inFlight.current = false;
    });
    return () => { live = false; inFlight.current = false; };
  }, [read, onError, generation, quiet]);
  const current = result?.read === read && (result.generation === generation || quiet) ? result : undefined;
  return { loading: !current, data: current?.data, error: current?.error, refresh, refreshInBackground };
}

export function QueryState<T>({query, children}: {query: ReturnType<typeof useLiveQuery<T>>; children: (data: T) => ReactNode}) {
  if (query.loading) return <Text accessibilityRole="progressbar">Đang tải dữ liệu Hub…</Text>;
  if (query.error) return <><Text accessibilityRole="alert">{query.error}</Text>
    <ShopButton label="Thử tải lại" onPress={query.refresh} /></>;
  return query.data !== undefined ? children(query.data) : null;
}

export function useOnlineCommand<T>(onError: (error: unknown) => void, onChange: (conflict?: HubHttpError) => void) {
  const pending = useRef<{ send: () => Promise<T>; key: string } | null>(null);
  const mounted = useRef(true);
  const executing = useRef(false);
  const [conflicts, setConflicts] = useState<readonly string[]>([]);
  const [state, set] = useState<{ phase: "IDLE" | "SENDING" | "UNCERTAIN" | "CONFLICT" | "ERROR" | "CONFIRMED"; message?: string; key?: string }>({ phase: "IDLE" });
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function transmit(command: { send: () => Promise<T>; key: string }) {
    if (executing.current) return;
    executing.current = true;
    pending.current = command;
    set({ phase: "SENDING", key: command.key });
    try {
      await command.send();
      pending.current = null;
      if (mounted.current) {
        set({ phase: "CONFIRMED", key: command.key, message: "Máy chủ đã xác nhận." });
        onChange();
      }
    } catch (error) {
      if (!mounted.current) return;
      onError(error);
      const conflict = error instanceof HubHttpError && error.status === 409;
      const denied = error instanceof HubHttpError && error.status >= 400 && error.status < 500 &&
        ![408, 429].includes(error.status);
      if (conflict || denied) pending.current = null;
      set({ phase: conflict ? "CONFLICT" : denied ? "ERROR" : "UNCERTAIN", key: command.key, message: liveError(error) });
      if (conflict) {
        setConflicts(keys => [...keys, command.key]);
        onChange(error);
      }
    } finally {
      executing.current = false;
    }
  }
  return {
    state, conflicts, locked: state.phase === "SENDING" || state.phase === "UNCERTAIN",
    start(command: { send: () => Promise<T>; key: string }) {
      if (!pending.current) void transmit(command);
    },
    retry() { if (pending.current) void transmit(pending.current); },
  };
}
