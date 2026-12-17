import { useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { Action, Card, styles } from "../../../driver-readonly/ui";
import { Row, ux } from "../compact";

const kinds = {
  VEHICLE_BREAKDOWN: "Hỏng phương tiện",
  ROAD_BLOCKED: "Đường bị chặn hoặc ngập",
  ACCIDENT: "Tai nạn giao thông",
  DRIVER_ASSISTANCE: "Tài xế cần hỗ trợ",
  OTHER: "Sự cố khác",
};
const options = {
  CAN_CONTINUE: "Có thể đi tiếp",
  STOP_REQUIRED: "Phải dừng",
  UNKNOWN: "Chưa xác định",
};
const labels = {
  OPEN: "Máy chủ đã ghi nhận · Chờ điều phối",
  ACKNOWLEDGED: "Điều phối đã tiếp nhận",
  RESOLVED: "Đã xử lý",
};
export type Draft = {
  kind: keyof typeof kinds;
  continuation: keyof typeof options;
  note: string;
  locationNote?: string;
};
export type Report = Draft & {
  id: string;
  observedLabel: string;
  receivedLabel?: string;
  acknowledgedLabel?: string;
  resolvedLabel?: string;
  status: keyof typeof labels;
  driverMessage?: string;
};


export type TripReports = {
  tripId: string;
  assignmentId: string;
  ownerId: string;
  executionId?: string;
  reports?: readonly Report[];
  error?: string;
  refresh(): void;
  more?(): void;
  history?(): void;
  recorded?: string;
  receiptId?: string;
  command: "READY" | "SENDING" | "UNCERTAIN";
  reconcile(): void;
  submit(draft: Draft): Promise<"RECORDED" | "RETAIN">;
};

export function TripReportPanel({ model, canSend, mode }: { mode?: "form" | "history"; model: TripReports; canSend: () => boolean }) {
  const [kind, setKind] = useState<Draft["kind"]>();
  const [continuation, setContinuation] = useState<Draft["continuation"]>();
  const [note, setNote] = useState("");
  const [location, setLocation] = useState("");
  const [feedback, setFeedback] = useState("");
  const [sending, setSending] = useState(false);
  const running = useRef(false);
  const locked = sending || model.command !== "READY";
  const valid = !!kind && !!continuation && !!note.trim();
  async function send() {
    if (!kind || !continuation || !valid || locked || running.current) return;
    if (!canSend()) {
      setFeedback("Chưa xác minh được phiên. Hãy làm mới chuyến hoặc liên hệ điều phối.");
      return;
    }
    running.current = true;
    setSending(true);
    setFeedback("");
    try {
      const result = await model.submit({ kind, continuation, note: note.trim(),
        ...(location.trim() ? { locationNote: location.trim() } : {}) });
      if (result === "RECORDED") {
        setNote(""); setLocation(""); setKind(undefined); setContinuation(undefined);
        setFeedback("Máy chủ đã ghi nhận báo cáo.");
      }
    } catch {
      setFeedback("Chưa xác nhận được kết quả. Kiểm tra lịch sử trước khi gửi thêm.");
    } finally {
      running.current = false;
      setSending(false);
    }
  }
  return <>
    {mode !== "history" && <Card>
      <Text style={ux.flag}>Sự cố trong chuyến</Text>
      <Text style={ux.body}>Chỉ thao tác khi đã dừng xe an toàn. Nếu khẩn cấp, hãy gọi hỗ trợ ngay.</Text>
      {model.executionId ? <>
        <Text style={ux.bold}>Loại sự cố</Text>
        {(Object.keys(kinds) as Draft["kind"][]).map(k =>
          <Row key={k} title={kinds[k]} selected={kind === k} disabled={locked} press={() => setKind(k)}
            end={<Text style={ux.bold}>{kind === k ? "●" : "○"}</Text>} />)}
        <Text style={ux.bold}>Khả năng tiếp tục</Text>
        {(Object.keys(options) as Draft["continuation"][]).map(v =>
          <Row key={v} title={options[v]} selected={continuation === v} disabled={locked} press={() => setContinuation(v)}
            end={<Text style={ux.bold}>{continuation === v ? "●" : "○"}</Text>} />)}
        {(kind === "ACCIDENT" || continuation === "STOP_REQUIRED") && <Text style={[ux.bold,{color:"#B45309"}]}>Ưu tiên cao · Báo cáo không tự thay đổi trạng thái chuyến.</Text>}
        <Text style={ux.bold}>Mô tả sự cố</Text>
        <TextInput accessibilityLabel="Mô tả sự cố" style={styles.input} value={note} onChangeText={setNote}
          multiline editable={!locked} maxLength={2000} placeholder="Điều gì đã xảy ra?" />
        <Text style={ux.meta}>{note.length} / 2.000 · Không nhập thông tin y tế</Text>
        <Text style={ux.bold}>Vị trí xảy ra (tùy chọn)</Text>
        <TextInput accessibilityLabel="Vị trí xảy ra" style={styles.input} value={location} onChangeText={setLocation}
          editable={!locked} maxLength={250} placeholder="Tên đường hoặc mốc gần nhất" />
        <Action primary label={sending || model.command === "SENDING" ? "Đang gửi…" : "Gửi báo cáo sự cố"}
          disabled={!valid || locked} onPress={() => void send()} />
      </> : <Text style={ux.meta}>Cần nhận chuyến và mở phiên thực hiện để gửi báo cáo.</Text>}
      {!!model.error && <Text accessibilityRole="alert" style={ux.body}>{model.error}</Text>}
      {!!model.recorded && !feedback && <Text style={ux.bold}>{model.recorded}</Text>}
      {!!feedback && <Text accessibilityRole="alert" style={ux.body}>{feedback}</Text>}
      {model.command === "UNCERTAIN" && <Action label="Đối soát báo cáo chưa rõ kết quả" onPress={model.reconcile} />}
      {model.history && <Row title="Lịch sử và phản hồi điều phối" press={model.history} />}
    </Card>}
    {mode !== "form" && <Card>
      <Text style={ux.bold}>Báo cáo và phản hồi</Text>
      {!!model.error && <Text accessibilityRole="alert" style={ux.body}>{model.error}</Text>}
      {!model.error && !model.reports && <Text style={ux.meta}>Đang tải báo cáo…</Text>}
      {!model.error && model.reports?.length === 0 && <Text style={ux.meta}>Chưa có báo cáo trong chuyến này.</Text>}
      {model.reports?.map(report => <View key={report.id} style={ux.group}>
        {(report.kind === "ACCIDENT" || report.continuation === "STOP_REQUIRED") && <Text style={ux.flag}>Ưu tiên cao</Text>}
        <Text style={ux.bold}>{kinds[report.kind]} · {report.observedLabel}</Text>
        <Text style={ux.body}>{options[report.continuation]} · {report.note}</Text>
        {!!report.locationNote && <Text style={ux.meta}>{report.locationNote}</Text>}
        <Text style={ux.bold}>{labels[report.status]}</Text>
        {!!report.receivedLabel && <Text style={ux.meta}>Ghi nhận · {report.receivedLabel}</Text>}
        {!!report.acknowledgedLabel && <Text style={ux.meta}>Tiếp nhận · {report.acknowledgedLabel}</Text>}
        {!!report.resolvedLabel && <Text style={ux.meta}>Xử lý · {report.resolvedLabel}</Text>}
        {!!report.driverMessage && <Text style={ux.body}>Điều phối phản hồi · {report.driverMessage}</Text>}
      </View>)}
      {model.more && <Action label="Xem thêm" onPress={model.more} />}
      <Action label="Tải lại phản hồi" onPress={model.refresh} />
    </Card>}
  </>;
}
