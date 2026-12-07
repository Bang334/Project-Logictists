import { useEffect, useRef, useState } from "react";
import { AppState, Text } from "react-native";
import { useRouter } from "expo-router";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { Action, Card, Screen, styles } from "../../../driver-readonly/ui";
import { useDriverV2Session } from "../session";
import { createFixtureConnectivity } from "./connectivity";
import type { Issue } from "./envelope";
import { QueueCoordinator } from "./coordinator";
import { createLocalQueueClient, queueFixtureAssignmentId, type QueueDraft, type QueueSnapshot } from "./local-client";
import { openDriverQueue } from "./native-store";
import { queueProjection } from "./read-model";

const digest = (wire: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, wire);
type Rows = Awaited<ReturnType<typeof queueProjection>>;
type Client = ReturnType<typeof createLocalQueueClient>;
type Runtime = { client: Client; coordinator: QueueCoordinator; refreshRows: () => Promise<void> };
const labels: Record<QueueDraft["type"], string> = {
  ARRIVE: "Xác nhận đến điểm", PICKUP: "Tiếp nhận", LOAD: "Xác nhận xếp",
  UNLOAD: "Xác nhận dỡ", HANDOVER_REPORT: "Báo cáo bàn giao",
};

const issues: Record<Issue, string> = {
  NETWORK: "Mất kết nối", TIMEOUT: "Chưa nhận được phản hồi", TRANSIENT: "Máy chủ tạm thời chưa xử lý",
  UNKNOWN: "Chưa xác định kết quả", AUTH_EXPIRED: "Phiên đã hết hạn", NO_PERMISSION: "Không còn quyền thực hiện",
  WRONG_SCOPE: "Phân công hoặc chuyến đã đổi", INVALID: "Dữ liệu lệnh không hợp lệ",
  VERSION_CONFLICT: "Phiên bản chuyến hoặc phân công đã đổi", PLAN_CONFLICT: "Bản kế hoạch hoặc điểm đang xử lý đã đổi",
  BAD_RECEIPT: "Biên nhận không khớp lệnh",
};

export function DriverQueueScreen() {
  const { session, repository } = useDriverV2Session();
  const router = useRouter();
  if (!session || !repository.canAccessAssignment(session, queueFixtureAssignmentId)) {
    return <Screen title="Đồng bộ thực thi DV4">
      <Text accessibilityRole="alert" style={styles.body}>Không có quyền xem hàng đợi.</Text>
      <Action label="Về danh sách" onPress={() => router.replace("/driver-v2")} />
    </Screen>;
  }
  return <QueueContent key={session.generation} />;
}

function QueueContent() {
  const { session, fixtureUsername, isCurrent, repository } = useDriverV2Session();
  const router = useRouter();
  const [connection] = useState(createFixtureConnectivity);
  const [online, setOnline] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [rows, setRows] = useState<Rows>();
  const [snapshot, setSnapshot] = useState<QueueSnapshot>();
  const [selected, setSelected] = useState<number>();
  const [runtime, setRuntime] = useState<Runtime>();
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!session || !fixtureUsername) return;
    let live = true;
    const canAccess = (id: string, tripId?: string) => repository.canAccessAssignment(session, id, tripId);
    const isLive = () => live && isCurrent(session) && canAccess(queueFixtureAssignmentId);
    let coordinator: QueueCoordinator | undefined;
    const client = createLocalQueueClient(session, fixtureUsername, isLive, canAccess);
    const actor = client.sessionAdapter;
    async function refreshRows() {
      if (!coordinator) return;
      const result = await queueProjection(await coordinator.entries(actor), digest);
      if (isLive()) setRows(result);
    }
    void openDriverQueue().then(async store => {
      if (!isLive()) return;
      coordinator = new QueueCoordinator(store, client.transport, digest, Date.now, connection.isOnline,
        command => isLive() && command.assignmentId === queueFixtureAssignmentId &&
          canAccess(command.assignmentId, command.tripId));
      coordinator.activate(actor);
      await refreshRows();
      try {
        const projection = await client.signIn();
        if (!isLive()) return;
        setSnapshot(projection);
      } catch {
        if (isLive()) setNotice("Chưa kết nối máy chủ fixture. Lệnh đã lưu vẫn có thể xem.");
      }
      if (isLive()) setRuntime({ client, coordinator, refreshRows });
    }).catch(() => { if (isLive()) setNotice("Không mở được SQLite. Chưa thể lưu hay gửi lệnh."); });
    const resume = async () => {
      if (!coordinator || !isLive() || !connection.isOnline()) return;
      try {
        const status = await coordinator.sync(actor);
        await refreshRows();
        if (status === "DONE") {
          const projection = await client.refresh();
          if (isLive()) setSnapshot(projection);
        }
      } catch {
        if (isLive()) setNotice("Chưa thể đối chiếu hàng đợi.");
      }
    };
    const sub = AppState.addEventListener("change", state => {
      if (state === "active") void resume();
    });
    const unsubscribe = connection.subscribe(() => { if (connection.isOnline()) void resume(); });
    return () => { live = false; coordinator?.deactivate(actor); sub.remove(); unsubscribe(); };
  }, [connection, fixtureUsername, isCurrent, repository, session]);

  async function act(job: () => Promise<void>, fallback: string) {
    if (running.current || !session) return;
    running.current = true;
    setBusy(true);
    setNotice(undefined);
    try { await job(); }
    catch (error) {
      if (mounted.current && isCurrent(session)) {
        setNotice(error instanceof Error && error.message === "CHAIN_BLOCKED" ?
          "Có lệnh chưa xử lý trong chuyến này." : fallback);
      }
    } finally {
      running.current = false;
      if (mounted.current && isCurrent(session)) setBusy(false);
    }
  }
  const updateSnapshot = (next: QueueSnapshot) => {
    if (session && mounted.current && isCurrent(session)) setSnapshot(next);
  };
  const pending = rows?.items.some(item => item.status !== "CONFIRMED") ?? false;
  return <Screen title="Đồng bộ thực thi DV4">
    <Action label="Quay lại" onPress={() => router.canGoBack() ? router.back() : router.replace("/driver-v2")} />
    <Card>
      <Text style={styles.meta}>FIXTURE QA · SQLite thiết bị · Máy chủ kiểm thử riêng</Text>
      <Text style={styles.body}>{online ? "Fixture đang có kết nối" : "Fixture đang ngoại tuyến"}</Text>
      <Action label={online ? "Giả lập mất kết nối" : "Khôi phục kết nối fixture"} disabled={busy} onPress={() => {
        connection.setOnline(!online);
        setOnline(!online);
      }} />
      <Action label="Đồng bộ đúng lệnh" disabled={!online || !runtime || busy} primary onPress={() => {
        if (!runtime) return;
        void act(async () => {
          await runtime.coordinator.sync(runtime.client.sessionAdapter, true);
          await runtime.refreshRows();
          updateSnapshot(await runtime.client.refresh());
        }, "Chưa thể đồng bộ. Lệnh vẫn giữ nguyên.");
      }} />
      <Action label="Tải trạng thái fixture" disabled={!online || !runtime || busy} onPress={() => {
        if (runtime) void act(async () => { updateSnapshot(await runtime.client.signIn()); }, "Chưa tải được fixture.");
      }} />
      <Action label="Ghi đối chiếu SQLite QA" disabled={!runtime || busy} onPress={() => {
        if (!runtime) return;
        void act(async () => {
          const entries = await runtime.coordinator.entries(runtime.client.sessionAdapter);
          await runtime.client.recordDeviceRead(entries);
          if (session && mounted.current && isCurrent(session)) setNotice("Đã ghi bằng chứng đọc SQLite QA.");
        }, "Chưa ghi được bằng chứng SQLite.");
      }} />
      {notice && <Text accessibilityRole="alert" style={styles.body}>{notice}</Text>}
    </Card>
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>Lệnh trên thiết bị</Text>
      <Text style={styles.body}>Chờ gửi: {rows?.pending ?? 0} · Chưa rõ: {rows?.uncertain ?? 0} · Xung đột: {rows?.conflicts ?? 0}</Text>
      {rows?.lastConfirmedAt !== undefined && <Text style={styles.meta}>
        Đồng bộ gần nhất · {new Date(rows.lastConfirmedAt).toLocaleTimeString("vi-VN")}
      </Text>}
      {!rows ? <Text style={styles.meta}>Đang đọc SQLite…</Text> :
        !rows.items.length ? <Text style={styles.meta}>Tài khoản này chưa có lệnh.</Text> :
          rows.items.map(item => <Card key={item.sequence}>
            <Action label={"Lệnh " + item.sequence + " · " + (item.type ? labels[item.type] : "Cần kiểm tra")}
              onPress={() => setSelected(value => value === item.sequence ? undefined : item.sequence)} />
            <Text style={styles.body}>{item.label}{item.uncertain ? " · Chưa rõ kết quả" : ""}</Text>
            {selected === item.sequence && <>
              {item.stopId && <Text style={styles.meta}>Điểm · {item.stopId}</Text>}
              {item.taskId && <Text style={styles.meta}>Nhiệm vụ · {item.taskId}</Text>}
              {item.packageId && <Text style={styles.meta}>Kiện · {item.packageId}</Text>}
              {item.issue && <Text style={styles.meta}>Đối chiếu · {issues[item.issue]}</Text>}
            </>}
          </Card>)}
    </Card>
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>Trạng thái đã xác nhận</Text>
      {!snapshot ? <Text style={styles.meta}>Tài khoản chưa có chuyến fixture DV4.</Text> : <>
        <Text style={styles.body}>Chuyến v{snapshot.tripVersion} · Revision {snapshot.revision ?? "—"}</Text>
        {snapshot.currentStop && <Text style={styles.body}>{snapshot.currentStop.address} · {snapshot.currentStop.arrived ? "Đã đến" : "Chưa đến"}</Text>}
        {(snapshot.status === "ASSIGNED" || snapshot.status === "ACCEPTED") &&
          <Action label={snapshot.status === "ASSIGNED" ? "Nhận chuyến QA" : "Bắt đầu chuyến QA"}
            disabled={!online || !runtime || busy || pending} primary onPress={() => {
              if (!runtime) return;
              void act(async () => { updateSnapshot(await runtime.client.onlineCommand(
                snapshot.status === "ASSIGNED" ? "ACCEPT" : "START",
              )); }, "Chưa xác nhận được lệnh online.");
            }} />}
        {snapshot.targets.map(target => <Action key={target.type + ":" + (target.taskId ?? target.stopId)}
          label={"Lưu " + labels[target.type] + (target.packageId ? " " + target.packageId : "")}
          disabled={!runtime || busy || pending} onPress={() => {
            if (!runtime) return;
            void act(async () => {
              await runtime.coordinator.enqueue(runtime.client.sessionAdapter, runtime.client.draft(target, randomUUID()));
              await runtime.refreshRows();
              if (session && mounted.current && isCurrent(session)) setNotice("Đã lưu trên thiết bị.");
            }, "Chưa lưu được lệnh. Không gửi thao tác.");
          }} />)}
      </>}
    </Card>
  </Screen>;
}
