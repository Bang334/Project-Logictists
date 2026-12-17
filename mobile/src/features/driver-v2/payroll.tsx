import { ensure, object } from "../hub-live/checks";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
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
  return { estimate: payroll.isEstimate, total: money("net"), lines };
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
  return <>
    {result.estimate && <Text style={local.badge}>Tạm tính</Text>}
    {result.total !== undefined && <View>
      <Text style={styles.meta}>Tổng thu nhập sau khấu trừ</Text>
      <Text style={styles.title}>{result.total}</Text>
    </View>}
    {result.lines.map(row => <View key={row.label} style={local.row}>
      <Text style={styles.body}>{row.label}</Text><Text style={styles.heading}>{row.value}</Text>
    </View>)}
  </>;
}

export function PayrollCard({ read }: { read: Reader }) {
  const [open, toggle] = useState(false);
  const [month, select] = useState(() => payrollMonth(new Date()));
  return <Card>
    <Action label="Thu nhập của tôi" selected={open} onPress={() => toggle(!open)} />
    {open && <>
      <Text accessibilityRole="header" style={styles.heading}>Tháng {month.slice(5)}/{month.slice(0,4)}</Text>
      <View style={local.row}>
        <Action label="Tháng trước" disabled={month === "2000-01"} onPress={() => select(m => adjacent(m,-1))} />
        <Action label="Tháng sau" disabled={month === "2099-12"} onPress={() => select(m => adjacent(m,1))} />
        <Action label="Năm trước" disabled={month.startsWith("2000")} onPress={() => select(m => adjacent(m,-12))} />
        <Action label="Năm sau" disabled={month.startsWith("2099")} onPress={() => select(m => adjacent(m,12))} />
      </View>
      <Query key={month} month={month} read={read} />
    </>}
  </Card>;
}
const local = StyleSheet.create({
  row: { flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" },
  badge: { ...styles.meta, alignSelf: "flex-start", padding: 8, backgroundColor: "#E0F2FE", color: "#1E3A8A", borderRadius: 8 },
});
