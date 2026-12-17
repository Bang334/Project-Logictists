import React, { useEffect, useState } from "react";
import { Text } from "react-native";
import { Action, styles } from "../../driver-readonly/ui";
import type { CommandScope } from "../hub-live/command-journal";

export function QueueDiagnostics({ scope, lease }: { scope: CommandScope; lease?: { id: string; expiresAt: string } }) {
  const [open,setOpen] = useState(false);
  const [result, setResult] = useState<{ scope: CommandScope; id?: string; expiresAt?: string; lines: string[] }>();
  const id = lease?.id, expiresAt = lease?.expiresAt;
  useEffect(() => {
    let current = true;

    void import("./queue-inspect").then(module => module.inspectQueues(scope, id && expiresAt ? { id, expiresAt } : undefined))
      .catch(() => ["Chưa xác minh bộ nhớ"])
      .then(lines => { if (current) setResult({ scope, id, expiresAt, lines }); });
    return () => { current = false; };
  }, [scope, id, expiresAt]);
  return <>
    {result?.scope === scope && result.id === id && result.lines.some(line => line.includes("Phiên trước") && /chờ [1-9]/.test(line)) &&
      <Text style={styles.body}>Phiên trước còn dữ liệu chờ. Giữ trên máy để đối soát, không gửi bằng phiên mới.</Text>}
    <Action label={open ? "Thu gọn nhật ký" : "Xem nhật ký từng phiên"} onPress={() => setOpen(!open)} />
    {open && <><Text style={styles.meta}>Bộ nhớ chuyến · tại lúc mở mục này</Text>
    {result?.scope === scope && result.id === id && result.expiresAt === expiresAt ? result.lines.map((line, index) => <Text key={index} style={styles.meta}>{line}</Text>)
      : <Text style={styles.meta}>Đang kiểm tra…</Text>}
    <Text style={styles.meta}>GPS không lưu giờ thử gửi, giờ lưu ACK hoặc lỗi mạng gần nhất. Sự cố chỉ gửi trực tuyến, chưa xác minh kết quả còn chờ.</Text></>}
  </>;
}
