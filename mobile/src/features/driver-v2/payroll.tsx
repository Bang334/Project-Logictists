import { Row, ux } from "./compact";
import { SafeAreaView } from "react-native-safe-area-context";
import { ensure, object, choices, time } from "../hub-live/checks";
import { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Action, Card, styles } from "../../driver-readonly/ui";

export function formatVnd(value: string | null) {
  if (value === null) return "Chưa có số liệu";
  if (!/^-?\d+(?:\.\d{1,4})?$/.test(value)) throw new Error("INVALID_VND");
  const [digits, fraction] = value.replace(/^-/, "").replace(/^0+(?=\d)/, "").split(".");
  return (value.startsWith("-") && (digits !== "0" || !!fraction?.match(/[1-9]/)) ? "-" : "") +
    digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + (fraction ? "," + fraction : "") + " ₫";
}

export function payrollMonth(now: Date) {
  return new Date(now.getTime() + 7 * 3600000).toISOString().slice(0,7);
}

function adjacent(month: string, step: number) {
  const [y,m] = month.split("-").map(Number);
  return new Date(Date.UTC(y,m-1+step,1)).toISOString().slice(0,7);
}

export type IncomeView = null | {
  estimate: boolean;
  status?: string;
  calculatedAt?: string;
  total?: string;
  lines: { label: string; value: string }[];
};

export function incomeView(raw: unknown, month: string): IncomeView {
  const body = object(raw);
  ensure(body.month === month, "PAYROLL_MONTH");
  if (body.payroll === null) return null;
  const payroll = object(body.payroll);
  ensure(payroll.currency === "VND" && typeof payroll.isEstimate === "boolean", "PAYROLL_FORMAT");
  const amounts = object(payroll.amounts);
  const money = (name: string) => {
    const amount = amounts[name];
    ensure(amount === null || typeof amount === "string", "PAYROLL_AMOUNT");
    return formatVnd(amount);
  };
  const lines = [
    ["base","Lương cơ bản"], ["trip","Tiền chuyến"], ["meals","Tiền ăn"],
    ["overtime","Làm thêm giờ"], ["gross","Trước khấu trừ"], ["deductions","Khấu trừ"],
  ].map(([name,label]) => ({ label, value: money(name) }));
  if (typeof payroll.reviewIssueCount === "number" && payroll.reviewIssueCount > 0)
    lines.push({ label: "Cần đối soát", value: String(payroll.reviewIssueCount) });
  return { estimate: payroll.isEstimate,
    status: payroll.status == null ? undefined : choices(payroll.status, ["DRAFT","CALCULATED","APPROVED","PAID"]),
    calculatedAt: payroll.calculatedAt == null ? undefined : time(payroll.calculatedAt), total: money("net"), lines };
}

type Reader = (month: string, signal: AbortSignal) => Promise<IncomeView>;

function Query({ month, read }: { month: string; read: Reader }) {
  const [result, set] = useState<IncomeView | "error" | "loading">("loading");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    read(month, abort.signal).then(data => {
      if (!abort.signal.aborted) set(data);
    }, () => { if (!abort.signal.aborted) set("error"); });
    return () => abort.abort();
  }, [month, read, attempt]);
  if (result === "loading") return <ActivityIndicator accessibilityLabel="Đang tải thu nhập" />;
  if (result === "error") return <>
    <Text style={styles.body}>Chưa tải được thu nhập. Kiểm tra kết nối rồi thử lại.</Text>
    <Action label="Thử lại" onPress={() => { set("loading"); retry(n => n+1); }} />
  </>;
  if (result === null) return <Text style={styles.body}>Chưa có bảng lương tháng này</Text>;
  const state = result.status === "CALCULATED" ? "Đã tính" : result.status === "APPROVED" ? "Đã duyệt" :
    result.status === "PAID" ? "Đã thanh toán" : "";
  const badge = [state, result.estimate ? "Tạm tính" : ""].filter(Boolean).join(" · ");
  const review = result.lines.find(row => row.label === "Cần đối soát");
  return <>
    <View style={local.hero}>
      {!!badge && <Text style={ux.flag}>{badge}</Text>}
      <Text style={local.white}>Thu nhập sau khấu trừ</Text>
      <Text style={[local.white, local.amount]}>{result.total}</Text>
      {result.calculatedAt && <Text style={local.white}>Tính lúc {new Date(result.calculatedAt).toLocaleString("vi-VN",
        { timeZone:"Asia/Ho_Chi_Minh", hour:"2-digit", minute:"2-digit", day:"2-digit", month:"2-digit", year:"numeric" })}</Text>}
    </View>
    {review && <Text style={local.warning}>Có {review.value} mục cần đối soát.{result.estimate ? " Số tiền có thể thay đổi." : ""}</Text>}
    <Card>
      <Text style={styles.heading}>Chi tiết thu nhập</Text>
      {result.lines.filter(row => row !== review).concat([{ label:"Sau khấu trừ", value:result.total ?? "Chưa có số liệu" }]).map(row =>
        <View key={row.label} style={local.row}>
          <Text style={ux.body}>{row.label}</Text><Text style={[ux.bold,local.value]}>{row.value}</Text>
        </View>)}
    </Card>
  </>;
}

export function PayrollCard({ read }: { read: Reader }) {
  const [open, toggle] = useState(false);
  const [month, select] = useState(() => payrollMonth(new Date()));
  const [year, pick] = useState<number>();
  function close() { if (year) pick(undefined); else toggle(false); }
  const period = "Tháng " + month.slice(5) + "/" + month.slice(0,4);
  return <Card>
    <Row title="Thu nhập của tôi" press={() => toggle(true)} />
    {open && <Modal onRequestClose={close} animationType="slide">
      <SafeAreaView style={styles.screen}>
        <Row title="‹   Thu nhập của tôi" label="Quay lại" press={close} end={<View/>}/>
        <ScrollView contentContainerStyle={styles.content}>
          <View style={local.nav}>
            <Pressable style={local.arrow} accessibilityLabel="Tháng trước" accessibilityRole="button" disabled={month === "2000-01"} onPress={() => select(m => adjacent(m,-1))}><Text style={local.big}>‹</Text></Pressable>
            <Pressable style={[local.arrow,{flex:1}]} accessibilityRole="button" onPress={() => pick(year ? undefined : Number(month.slice(0,4)))}><Text style={ux.bold}>{period}  ▾</Text></Pressable>
            <Pressable style={local.arrow} accessibilityLabel="Tháng sau" accessibilityRole="button" disabled={month === "2099-12"} onPress={() => select(m => adjacent(m,1))}><Text style={local.big}>›</Text></Pressable>
          </View>
          {year && <Card>
            <View style={local.row}>
              <Action label="Năm trước" disabled={year === 2000} onPress={() => pick(year-1)} />
              <Text style={ux.bold}>{year}</Text>
              <Action label="Năm sau" disabled={year === 2099} onPress={() => pick(year+1)} />
            </View>
            <View style={ux.row}>{Array.from({length:12}, (_,i) => {
              const key = year + "-" + String(i+1).padStart(2,"0");
              return <Action key={key} label={"Tháng "+(i+1)} selected={month === key} onPress={() => { select(key); pick(undefined); }} />;
            })}</View>
          </Card>}
          {!year && <Query key={month} month={month} read={read} />}
        </ScrollView>
      </SafeAreaView>
    </Modal>}
  </Card>;
}
const local = StyleSheet.create({
  nav:{flexDirection:"row",backgroundColor:"#fff",borderRadius:16},
  arrow:{minWidth:48,minHeight:48,alignItems:"center",justifyContent:"center"},
  big:{fontSize:26,color:"#1E3A8A"},
  hero:{backgroundColor:"#1E3A8A",padding:20,borderRadius:20,gap:8},
  white:{color:"white",fontSize:14},
  amount:{fontSize:28,fontWeight:"800",fontVariant:["tabular-nums"]},
  warning:{color:"#854D0E",backgroundColor:"#FEF3C7",padding:12,borderRadius:12},
  value:{marginLeft:"auto",fontVariant:["tabular-nums"],textAlign:"right"},
  row:{flexDirection:"row",justifyContent:"space-between",flexWrap:"wrap",gap:8,alignItems:"center",paddingVertical:8},
});
