import { searchController, type Suggestion, type AddressProvider } from "./address-provider";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { ShopButton, styles } from "../shop-ui";
import { locateSender, type Side } from "./shop-location";
import type { Place } from "./place-picker";

const Picker = lazy(() => import("./location-picker-map"));

export function AddressLocation({ side, address, point, onChange, provider, onText, children }: {
  children?: React.ReactNode;
  provider?: AddressProvider; onText?(text:string):void;
  side: Side; address: string; point?: Place; onChange: (point?: Place) => void;
}) {
  const request = useRef(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [proposal, setProposal] = useState<{text: string; pin: Place}>();
  const pending = proposal?.text === address ? proposal.pin : undefined;
  // Cancel only when the input identity changes, not when a second GPS attempt clears a pin.
  const [open, setOpen] = useState(false);
  const [search] = useState(searchController);
  const [results,setResults] = useState<Suggestion[]>([]);
  const [lookup,setLookup] = useState(false);
  const [extra,setExtra] = useState("");
  const [resolving,setResolving] = useState(false);
  const latestText = useRef(onText);
  useLayoutEffect(() => { latestText.current = onText; });
  const input = JSON.stringify([side, address]);
  const [previousInput, setPreviousInput] = useState(input);
  if (previousInput !== input) {
    setPreviousInput(input);
    setExtra("");
    setResolving(lookup && (proposal?.text === address || address.trim().length >= 3));
    if (proposal?.text !== address) setProposal(undefined);
    setBusy(false);
    setOpen(false);
    setMessage("");
    setResults([]);
  }
  useLayoutEffect(() => {
    const invalidate = () => { request.current++; search.cancel(); };
    return invalidate;
  }, [input, search]);
  useEffect(() => {
    if (!lookup || !provider || busy || open || (!pending && address.trim().length < 3)) return;
    if (pending) {
      search.schedule(signal => provider.reverse(pending, signal), rows => {
        if (!rows[0]) return failed();
        acceptLabel(pending, rows[0].label);
      }, failed);
    } else {
      search.schedule(signal => provider.forward(address, signal), rows => {
        setResolving(false);
        setResults(rows);
        if (!rows.length) failed();
      }, failed);
    }
    return () => search.cancel();
  }, [address, lookup, pending, provider, search, busy, open]);

  function failed() {
    setResolving(false);
    setMessage("Chưa tìm được địa chỉ. Bạn có thể nhập tay.");
  }
  function acceptLabel(pin:Place, text:string) {
    setResolving(false);
    setResults([]);
    setMessage("");
    setLookup(false);
    setProposal({pin,text});
    latestText.current?.(text);
  }
  function select(row:Suggestion) {
    Keyboard.dismiss();
    search.cancel();
    setResults([]);
    setMessage("");
    onChange();
    if (!("handle" in row)) return acceptLabel(row,row.label);
    const resolve = provider?.resolve;
    if (!resolve) return failed();
    setResolving(true);
    search.schedule(signal => resolve(row.handle,signal), rows => {
      if (rows[0]) acceptLabel(rows[0],rows[0].label);
      else failed();
    },failed);
  }
  function propose(pin:Place) {
    request.current++;
    search.cancel();
    setBusy(false);
    setMessage("");
    setOpen(false);
    setResults([]);
    setExtra("");
    // A replacement pin cannot inherit a previously confirmed or unrelated address.
    const previous = point ?? pending;
    setResolving(lookup);
    const replace = lookup || !!previous && (previous.latitude !== pin.latitude || previous.longitude !== pin.longitude);
    setProposal({pin,text:replace ? "" : address});
    if (point) onChange();
    if (replace && address) onText?.("");
  }

  async function locate() {
    Keyboard.dismiss();
    const id = ++request.current;
    search.cancel();
    setResults([]);
    if (point) onChange();
    setProposal(undefined);
    setBusy(true);
    setMessage("");
    try {
      const pin = await locateSender();
      if (id === request.current) propose(pin);
    } catch (error) {
      if (id === request.current) setMessage(error instanceof Error && error.message === "permission"
        ? "Chưa cấp quyền vị trí. Bạn có thể đặt ghim hoặc chọn kho thủ công."
        : "Không lấy được GPS. Hãy thử lại, đặt ghim hoặc chọn kho thủ công.");
    } finally {
      if (id === request.current) setBusy(false);
    }
  }
  function confirm(pin: Place) {
    Keyboard.dismiss();
    request.current++;
    search.cancel();
    setLookup(false);
    setResults([]);
    setOpen(false);
    setProposal(undefined);
    setMessage("");
    if (extra.trim()) onText?.(combined);
    onChange(pin);
  }
  if (point) return <View style={ui.summary}>
    <View style={ui.description}>
      <Text style={[ui.link,{textAlign:"left"}]}>Đã xác nhận</Text>
      <Text style={styles.body}>{address.trim() || point.label}</Text>
    </View>
    <Pressable accessibilityRole="button" accessibilityHint="Giữ địa chỉ và bỏ ghim để chọn lại"
      style={ui.edit} onPress={() => { setProposal(undefined); onChange(); }}>
      <Text style={ui.link}>Chỉnh sửa</Text>
    </Pressable>
  </View>;

  function toggleLookup() {
    if (busy) { request.current++; setBusy(false); }
    search.cancel();
    setResolving(!lookup && (!!pending || address.trim().length >= 3));
    setResults([]);
    setMessage("");
    setLookup(!lookup);
  }
  function discardPin() {
    search.cancel();
    setExtra("");
    setLookup(false);
    setResolving(false);
    setResults([]);
    setMessage("");
    setProposal(undefined);
  }
  function showMap() {
    Keyboard.dismiss();
    request.current++;
    search.cancel();
    setResults([]);
    setResolving(false);
    setOpen(true);
  }
  const combined = [extra.trim(),address.trim()].filter(Boolean).join(", ");
  return <View style={ui.group}>
    {(!pending || !!address.trim()) && children}
    {resolving && <Text accessibilityLiveRegion="polite" style={styles.meta}>Đang tìm địa chỉ…</Text>}
    {results.length > 0 && <View style={ui.suggestions}>
      {results.map((row,i) => <Pressable accessibilityRole="button" key={i} style={ui.option} onPress={() => select(row)}>
        <Text style={styles.body}>{row.label}</Text>
      </Pressable>)}
    </View>}
    {!!message && <Text accessibilityLiveRegion="polite" style={styles.meta}>{message}</Text>}
    {provider && (!pending || lookup || (!address.trim() && !extra.trim())) && <Pressable accessibilityRole="switch"
      accessibilityState={{checked:lookup}} onPress={toggleLookup} style={ui.consent}>
      <View style={[ui.track, lookup && ui.active]}><View style={ui.knob}/></View>
      <Text style={[styles.meta,ui.description]}>
        <Text style={ui.link}>{lookup ? "Dừng tra cứu" : "Cho phép tra cứu địa chỉ và ghim"}</Text>
        {" qua VIETMAP"}
      </Text>
    </Pressable>}
    <View style={ui.actions}>
      {side === "sender" && (!pending || pending.label.startsWith("GPS")) &&
        <Pressable accessibilityRole="button" disabled={busy} style={ui.action} onPress={() => void locate()}>
          <Text style={ui.link}>{busy ? "Đang lấy vị trí…" : "Sử dụng vị trí hiện tại"}</Text>
        </Pressable>}
      <Pressable accessibilityRole="button" disabled={busy} style={ui.action} onPress={showMap}>
        <Text style={ui.link}>{pending ? "Chỉnh ghim trên bản đồ" : "Chọn trên bản đồ"}</Text>
      </Pressable>
    </View>
    {pending && !resolving && <>
      <Text style={styles.meta}>{pending.label.startsWith("GPS") ? pending.label + " · " : ""}Chỉ xác nhận nếu ghim khớp địa chỉ.</Text>
      <TextInput style={styles.input} accessibilityLabel={address.trim() ? "Bổ sung địa chỉ" : "Địa chỉ cho ghim"}
        value={extra} onChangeText={setExtra} maxLength={address.trim() ? Math.max(0,158-address.length) : 160}
        placeholder={address.trim() ? "Số nhà, tầng, phòng" : "Địa chỉ cho ghim"} />
      <ShopButton primary disabled={combined.length < 5 || combined.length > 160} label={pending.label.startsWith("GPS") ? "Xác nhận vị trí GPS" : "Xác nhận ghim khớp địa chỉ"} onPress={() => confirm(pending)} />
      <Pressable accessibilityRole="button" style={ui.edit} onPress={discardPin}>
        <Text style={ui.link}>Bỏ ghim</Text>
      </Pressable>
    </>}
    {open && <Suspense fallback={<Text style={styles.meta}>Đang mở bản đồ…</Text>}>
      <Picker address={address} initial={pending ?? point} close={() => setOpen(false)} confirm={propose} />
    </Suspense>}
  </View>;
}

const ui = StyleSheet.create({
  group: { gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  action: { flexGrow: 1, flexBasis: 116, minHeight: 48, justifyContent: "center", padding: 8, borderRadius: 12, backgroundColor: "#EFF6FF" },
  link: { color: "#1E3A8A", fontSize: 14, fontWeight: "600", textAlign: "center" },
  edit: { minHeight: 48, justifyContent: "center", paddingHorizontal: 8 },
  consent: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 48 },
  track: { width: 36, borderRadius: 12, padding: 3, backgroundColor: "#64748B" },
  active: { alignItems: "flex-end", backgroundColor: "#1E3A8A" },
  knob: { width: 16, height: 16, borderRadius: 8, backgroundColor: "white" },
  description: { flexGrow: 1, flexBasis: 120, gap: 4 },
  summary: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", backgroundColor: "#EFF6FF", padding: 12, borderRadius: 12, gap: 8 },
  suggestions: { borderColor: "#CBD5E1", borderWidth: 1, borderRadius: 12, overflow: "hidden" },
  option: { minHeight: 48, justifyContent: "center", padding: 12, borderBottomColor: "#E2E8F0", borderBottomWidth: StyleSheet.hairlineWidth },
});
