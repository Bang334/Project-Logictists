import { routeTitle } from "./task-first";
import { operationalTask, type OperationalTask } from "./operational-task";
import { teamSession, type SavedSession } from "../hub-live/team-session";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Redirect, Stack, useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { AppState, Text, TextInput, View } from "react-native";
import type { AssignmentDetail, AssignmentList } from "../../contracts";
import type { DriverViewState } from "../../driver-readonly/screens";
import { PayrollCard, incomeView } from "./payroll";
import { AccountScreen, HomeScreen, LoginScreen, ScheduleScreen } from "../../driver-readonly/screens";
import { Action, Screen, styles } from "../../driver-readonly/ui";
import { assignmentWire, createDriverHubAdapter } from "../hub-live/driver-adapter";
import { createHubTransport, loginFailure, HubHttpError, type HubSession, type HubTransport } from "../hub-live/transport";
import { DriverGpsProvider } from "./driver-gps-provider";
import { DriverGpsAlerts } from "./gps-alerts";
import { ProductTripExecution } from "./product-execution";
import { ProductTripOverview } from "./product-overview";
import { DriverSection, DriverWorkspaceNav, type WorkspaceTab } from "./product-ui";
import { object, integer, time } from "../hub-live/checks";
import { projectPublishedPlan } from "./loading-plan/product-plan";
import { projectLiveGps, projectLiveStops, projectRoute } from "./map/model";
import { productBackgroundEnabled } from "./gps/background-mode";
import { sendLiveAssignment } from "../hub-live/assignment-recovery";
import type { CommandScope } from "../hub-live/command-journal";
import type { ExecutionKind } from "../hub-live/execution-recovery";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { ShiftStatus } from "./shift-status";
import { useForegroundRefresh } from "./use-foreground-refresh";
import { readAssignmentPages } from "./assignment-pages";
import { projectPublishedJourney, type PublishedJourney } from "./journey-schedule";

type Adapter = ReturnType<typeof createDriverHubAdapter>;
type Listed = Awaited<ReturnType<Adapter["list"]>>["items"][number];
type Detail = Awaited<ReturnType<Adapter["detail"]>>;
const initial: DriverViewState = { authenticated: false, busy: false, restoring: false, loadingList: false, loadingDetail: false,
  profile: null, list: null, detail: null, error: null, notice: null, intent: null };
const visiblePageSize = 25;
const readPageSize = 100;
async function openExecutionJournal(kind: ExecutionKind) {
  return (await import("../hub-live/native-command-journal")).liveCommandStore(kind);
}

function projectAssignment({ trip, assignment }: Listed): AssignmentList["data"][number] {
  if (!trip.vehicle || !assignment.startTime || !assignment.endTime ||
      !["DISPATCHED", "IN_PROGRESS", "COMPLETED"].includes(trip.status)) {
    throw new Error("DRIVER_ASSIGNMENT_UNAVAILABLE");
  }
  return { ...assignment, role: "PRIMARY", startTime: assignment.startTime, endTime: assignment.endTime,
    trip: { ...trip, vehicle: trip.vehicle, status: trip.status as AssignmentDetail["trip"]["status"], start: null, end: null } };
}

export function projectDriverDetail(detail: Detail): AssignmentDetail & { operation: OperationalTask; liveStops: Detail["stops"] } {
  const assignment = projectAssignment(detail);
  return { ...assignment, liveStops: detail.stops, operation: { ...operationalTask(detail), route: routeTitle(detail.stops) }, trip: { ...assignment.trip, stops: detail.stops.map(stop => {
    if (!stop.address || stop.latitude === undefined || stop.longitude === undefined) throw new Error("DRIVER_STOP_UNAVAILABLE");
    return { ...stop, actualArrivalTime: stop.arrivedAt, actualDepartureTime: stop.departedAt,
      address: stop.address, latitude: stop.latitude, longitude: stop.longitude,
      contactName: null, contactPhone: null, tasks: stop.tasks.map(task => ({ ...task, description: null,
        allocationId: task.allocation?.id ?? null, windowStart: null, windowEnd: null, windowBasis: null, retainedOnVehicle: false,
        package: task.package && { ...task.package, packageCode: task.package.code } })) };
  }) } };
}

function useProductController(transport: HubTransport) {
  const adapter = useMemo(() => createDriverHubAdapter(transport), [transport]);
  const vault = useMemo(() => teamSession("DRIVER", transport.authority), [transport]);
  const [state, setState] = useState<DriverViewState>({ ...initial, restoring: true });
  const failures = useRef(0);
  const [retryDelay, setRetryDelay] = useState<{ ms: number }>();
  const retryLater = useCallback(() => {
    // A repeated capped delay must still re-arm the effect after batched state updates.
    setRetryDelay({ ms: Math.min(30_000, 2_000 * 2 ** Math.min(4, failures.current++)) });
  }, []);
  type Identity = { auth: HubSession; driverId: string };
  const active = useRef<Identity | null>(null);
  const [owner, setOwner] = useState<Identity | null>(null);
  const loginAttempt = useRef<symbol | null>(null);
  const pendingList = useRef(0);
  const readingList = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const [assignments, setAssignments] = useState<AssignmentList["data"]>();
  const [loadedAt, setLoadedAt] = useState<string>();

  const logout = useCallback((message: string | null = null) => {
    if (!mounted.current) return;
    const auth = active.current?.auth;
    setOwner(null);
    loginAttempt.current = null;
    setRetryDelay(undefined);
    failures.current = 0;
    active.current = null;
    readingList.current?.abort();
    readingList.current = null;
    if (mounted.current) {
      setState({ ...initial, error: message });
      setAssignments(undefined);
      setLoadedAt(undefined);
    }
    if (auth) {
      vault.clear();
      void transport.logout(auth).catch(() => undefined);
    }
  }, [transport, vault]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      // Android can recreate the Activity. Detach this controller, never revoke the saved session.
      mounted.current = false;
      active.current = null;
      readingList.current?.abort();
      readingList.current = null;
      loginAttempt.current = null;
    };
  }, []);

  const refreshAssignments = useCallback(async (seed?: Awaited<ReturnType<Adapter["list"]>>, automatic = false, focus?: AbortSignal) => {
    const current = active.current;
    if (!current || focus?.aborted || (readingList.current && !readingList.current.signal.aborted)) return;
    const ticket = ++pendingList.current;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    focus?.addEventListener("abort", cancel);
    readingList.current = controller;
    const isLatest = () => !controller.signal.aborted && active.current === current && pendingList.current === ticket;
    if (!automatic) setState(old => ({ ...old, loadingList: true, error: null }));
    try {
      const first = seed ?? await adapter.list(current.auth, 0, readPageSize, controller.signal);
      if (!isLatest()) return;
      if (first.driver.id !== current.driverId) throw new Error("WRONG_DRIVER_SCOPE");
      const rows = await readAssignmentPages(first, offset => adapter.list(current.auth, offset, readPageSize, controller.signal), isLatest);
      if (!rows || !isLatest()) return;
      const result = rows.map(projectAssignment);
      setAssignments(result);
      setLoadedAt(String(ticket));
      setState(old => ({ ...old, list: assignmentPage(result, old.list?.page ?? 1), loadingList: false, error: null }));
    } catch (error) {
      if (!isLatest()) return;
      if (error instanceof HubHttpError && error.status === 401) logout("Phiên đã hết hạn. Đăng nhập lại.");
      else {
        const denied = error instanceof HubHttpError && [403, 404].includes(error.status);
        const keepList = !denied && !(error instanceof Error && error.message === "WRONG_DRIVER_SCOPE");
        if (!keepList) {
          setAssignments(undefined);
          setLoadedAt(undefined);
        }
        setState(old => ({ ...old, list: keepList ? old.list : null,
          error: "Chưa tải được danh sách phân công.", loadingList: false }));
      }
    } finally {
      focus?.removeEventListener("abort", cancel);
      if (pendingList.current === ticket) readingList.current = null;
    }
  }, [adapter, logout]);

  const showPage = (page: number) => {
    if (assignments && page > 0) setState(old => ({ ...old, list: assignmentPage(assignments, page) }));
  };

  const connect = useCallback(async (input: SavedSession | { username: string; password: string }) => {
    if (!mounted.current || loginAttempt.current || active.current) return;
    const attempt = Symbol();
    loginAttempt.current = attempt;
    const current = () => mounted.current && loginAttempt.current === attempt;
    let auth: HubSession | undefined;
    setRetryDelay(undefined);
    setState({ ...initial, restoring: "accessToken" in input, busy: true });
    try {
      if ("accessToken" in input) auth = (await transport.resume(input)).auth;
      else {
        vault.clear();
        auth = await transport.login(input.username.trim(), input.password);
      }
      if (!current()) return;
      if (auth.user.role !== "DRIVER") throw new Error("WRONG_DRIVER_SCOPE");
      const result = await adapter.list(auth, 0, readPageSize);
      if (!current()) return;
      if (!result.driver.homeBranch) throw new Error("DRIVER_PROFILE_UNAVAILABLE");
      if ("scopeId" in input && input.scopeId !== result.driver.id) throw new Error("WRONG_DRIVER_SCOPE");
      if (Date.parse(auth.expiresAt) <= Date.now()) throw new HubHttpError(401, "SESSION_EXPIRED");
      failures.current = 0;
      if (!("accessToken" in input)) vault.save(auth, result.driver.id);
      const identity = { auth, driverId: result.driver.id };
      active.current = identity;
      setOwner(identity);
      setState({ ...initial, authenticated: true, loadingList: true,
        profile: { id: result.driver.id, fullName: result.driver.fullName, phone: "",
          homeBranch: result.driver.homeBranch, homeBranchId: result.driver.homeBranch.id } });
      void refreshAssignments(result);
    } catch (error) {
      if (!current()) return;
      const failure = loginFailure(error, !!auth || "accessToken" in input);
      const restoring = "accessToken" in input && failure !== "SESSION_EXPIRED" &&
        !(error instanceof Error && ["WRONG_DRIVER_SCOPE", "WRONG_OWNER"].includes(error.message));
      if ("accessToken" in input) {
        if (!restoring) vault.clear();
        else if (["NETWORK", "SERVER", "RATE_LIMIT"].includes(failure)) retryLater();
      } else if (auth) void transport.logout(auth).catch(() => undefined);
      const messages = {
        INVALID_CREDENTIALS: "Sai tên đăng nhập hoặc mật khẩu.",
        SESSION_EXPIRED: "Phiên đã hết hạn. Đăng nhập lại.",
        NO_ACCESS: "Tài khoản chưa có quyền đọc phân công tài xế.",
        RATE_LIMIT: "Bạn đã thử đăng nhập nhiều lần. Vui lòng chờ rồi thử lại.",
        NETWORK: "Không kết nối được máy chủ. Kiểm tra kết nối và thử lại.",
        SERVER: "Máy chủ đang gặp lỗi. Vui lòng thử lại sau.",
        INVALID_PROFILE: "Không đọc được hồ sơ hoặc danh sách phân công tài xế.",
      };
      if (mounted.current) setState({ ...initial, restoring, error: messages[failure] });
    } finally {
      if (current()) loginAttempt.current = null;
    }
  }, [adapter, refreshAssignments, transport, vault, retryLater]);

  const restore = useCallback(() => {
    if (!mounted.current || active.current || loginAttempt.current) return;
    setRetryDelay(undefined);
    try {
      const saved = vault.read(true);
      if (saved) void connect(saved);
      else setState(initial);
    } catch {
      setState({ ...initial, restoring: true, error: "Chưa đọc được phiên bảo mật. Hãy mở khóa thiết bị và thử lại." });
      retryLater();
    }
  }, [connect, vault, retryLater]);
  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => { if (alive) restore(); });
    return () => { alive = false; };
  }, [restore]);
  useEffect(() => {
    if (!state.restoring || state.busy || retryDelay === undefined) return;
    const timer = setTimeout(() => { if (AppState.currentState === "active") restore(); }, retryDelay.ms);
    const sub = AppState.addEventListener("change", next => { if (next === "active") restore(); });
    return () => { clearTimeout(timer); sub.remove(); };
  }, [restore, retryDelay, state.restoring, state.busy]);
  const switchAccount = () => {
    if (active.current || loginAttempt.current) return;
    vault.clear();
    logout();
  };

  useEffect(() => {
    const current = active.current;
    if (!state.authenticated || !current) return;
    const expires = Date.parse(current.auth.expiresAt);
    const check = () => {
      if (active.current === current && Date.now() >= expires) logout("Phiên đã hết hạn. Đăng nhập lại.");
    };
    const timer = setTimeout(check, Math.max(0, expires - Date.now()));
    const sub = AppState.addEventListener("change", status => { if (status === "active") check(); });
    return () => { clearTimeout(timer); sub.remove(); };
  }, [logout, state.authenticated]);

  async function login(username: string, password: string) {
    if (username.trim() && password) await connect({ username, password });
  }

  const read = useCallback(async (id: string, signal?: AbortSignal) => {
    const current = active.current;
    if (!current) return null;
    try {
      const detail = await adapter.detail(current.auth, id, current.driverId, signal);
      return active.current === current && !signal?.aborted ? projectDriverDetail(detail) : null;
    } catch (error) {
      if (signal?.aborted) return null;
      if (active.current === current && error instanceof HubHttpError && error.status === 401) logout("Phiên đã hết hạn. Đăng nhập lại.");
      throw error;
    }
  }, [adapter, logout]);

  const assignmentOperation = useCallback(async (tripId: string, assignmentId: string,
    input?: { decision: "ACCEPT" | "REJECT"; reason?: string; tripVersion: number; assignmentVersion: number } | "RETRY") => {
    const current = active.current;
    if (!current || !current.auth.user.grants.some(grant => grant.permissions.includes("driver.assignments.respond"))) {
      return { allowed: false, pending: false };
    }
    const { auth, driverId } = current;
    const scope: CommandScope = { authority: transport.authority, ownerId: auth.user.id, driverId, tripId, assignmentId };
    const { liveCommandStore } = await import("../hub-live/native-command-journal");
    const store = await liveCommandStore();
    const prior = await store.pending(scope);
    if (active.current !== current) return { allowed: false, pending: false };
    if (!input) return { allowed: true, pending: Boolean(prior) };
    if ((prior && input !== "RETRY") || (!prior && input === "RETRY")) throw new Error("LIVE_COMMAND_REVIEW_REQUIRED");
    const command = input === "RETRY" ? prior! : assignmentWire({ ...scope, key: randomUUID(),
      decision: input.decision, reason: input.reason, expectedTripVersion: input.tripVersion,
      expectedAssignmentVersion: input.assignmentVersion });
    try {
      await sendLiveAssignment(scope, command, {
        store, fingerprint: bytes => digestStringAsync(CryptoDigestAlgorithm.SHA256, bytes),
        async verifyCurrent() {
          await transport.profile(auth);
          const fresh = await adapter.detail(auth, tripId, driverId);
          if (fresh.assignment.id !== assignmentId) throw new Error("WRONG_LIVE_COMMAND_SCOPE");
          return { expectedTripVersion: fresh.trip.version, expectedAssignmentVersion: fresh.assignment.version };
        },
        request: wire => adapter.respond(auth, wire), isCurrent: () => active.current === current, now: Date.now,
      });
      return { allowed: true, pending: false };
    } catch (error) {
      if (active.current === current && error instanceof HubHttpError && error.status === 401) logout("Phiên đã hết hạn. Đăng nhập lại.");
      throw error;
    }
  }, [adapter, logout, transport]);

  const readPlan = useCallback(async (id: string) => {
    const current = active.current;
    if (!current) return null;
    try {
      const detail = await adapter.detail(current.auth, id, current.driverId);
      const dto = await transport.get(current.auth, "/hub/driver/assignments/" + encodeURIComponent(id) + "/published-plan");
      return active.current === current ? projectPublishedPlan(dto, detail) : null;
    } catch (error) {
      if (active.current === current && error instanceof HubHttpError && error.status === 401) logout("Phiên đã hết hạn. Đăng nhập lại.");
      throw error;
    }
  }, [adapter, logout, transport]);

  const readJourney = useCallback(async (trip: Pick<AssignmentDetail["trip"], "id" | "version"> & { stops: readonly { sequence: number }[] }) => {
    const current = active.current;
    if (!current) return null;
    try {
      const dto = await transport.get(current.auth, "/hub/driver/assignments/" + encodeURIComponent(trip.id) + "/published-plan");
      return active.current === current ? projectPublishedJourney(dto, trip) : null;
    } catch (error) {
      if (active.current === current && error instanceof HubHttpError && error.status === 401) logout("Phiên đã hết hạn. Đăng nhập lại.");
      return null;
    }
  }, [logout, transport]);

  // A manual departure can happen while Home (and its list polling) is out of focus.
  const listed = useRef(assignments);
  useEffect(() => { listed.current = assignments; }, [assignments]);
  const readExecution = useCallback(async (tripId: string) => {
    const current = active.current;
    if (!current) throw new HubHttpError(401, "SESSION_EXPIRED");
    const detail = await adapter.detail(current.auth, tripId, current.driverId);
    if (active.current !== current) throw new HubHttpError(401, "SESSION_EXPIRED");
    const prior = listed.current?.find(a => a.trip.id === tripId);
    if ((prior?.trip.status === "IN_PROGRESS" || detail.trip.status === "IN_PROGRESS") &&
        (prior?.id !== detail.assignment.id || prior.status !== detail.assignment.status ||
         prior.trip.status !== detail.trip.status || (detail.trip.vehicle && prior.trip.vehicle.id !== detail.trip.vehicle.id))) {
      void refreshAssignments(undefined, true);
    }
    return { detail, session: current.auth };
  }, [adapter, refreshAssignments]);

  // On focus, route geometry and position mount together. Share the read, never a mutation preflight.
  const mapReads = useRef(new Map<string, ReturnType<typeof readExecution>>());
  const mapDetail = useCallback((id:string) => {
    const user = active.current;
    if (!user) return Promise.reject(new HubHttpError(401,"SESSION_EXPIRED"));
    const key = JSON.stringify([user.auth.user.id,user.driverId,id]);
    const previous = mapReads.current.get(key);
    if (previous) return previous.then(result => {
      if (result.session !== user.auth || active.current !== user) throw new Error("STALE_MAP");
      return result;
    });
    const request = readExecution(id).finally(()=>mapReads.current.delete(key));
    mapReads.current.set(key,request);
    return request;
  },[readExecution]);
  const readMap = useCallback(async (id: string) => {
    const { detail, session } = await mapDetail(id);
    const dto = object(await transport.get(session, "/hub/driver/assignments/" + encodeURIComponent(id) + "/published-plan"));
    if (active.current?.auth !== session || dto.tripId !== detail.trip.id) throw new Error("WRONG_MAP_SCOPE");
    const plan = dto.plan === null ? null : object(dto.plan);
    const revision = plan ? integer(plan.revision, 1) : 0;
    const scope = { assignmentId: detail.assignment.id, tripId: id, tripVersion: detail.trip.version };
    const route = projectRoute(scope, plan?.route ? { ...scope, publication: "PUBLISHED", routeId: String(plan.id), revision,
      snapshotAt: Date.parse(time(plan.publishedAt)), geometry: plan.route } : undefined, revision);
    const stops = projectLiveStops(detail.stops, detail.trip.status, operationalTask(detail).current?.id);
    return { ...scope, tripNumber: detail.trip.tripNumber, revision, route, stops, gps: { state: "MISSING" as const } };
  }, [mapDetail, transport]);

  const readMapPosition = useCallback(async (id: string) => {
    const { detail, session } = await mapDetail(id);
    const latest = detail.tracking ? await adapter.latestGps(session, detail.tracking) : null;
    if (active.current?.auth !== session) throw new HubHttpError(401, "SESSION_EXPIRED");
    return { tripId: detail.trip.id, assignmentId: detail.assignment.id, tripVersion: detail.trip.version, gps: projectLiveGps(latest, Date.now()),
      stops: projectLiveStops(detail.stops, detail.trip.status, operationalTask(detail).current?.id) };
  }, [adapter, mapDetail]);

  const isCurrent = useCallback((session: HubSession) => active.current?.auth === session, []);
  const handleExecutionError = useCallback((error: unknown) => {
    if (owner && active.current === owner && error instanceof HubHttpError && error.status === 401)
      logout("Phiên đã hết hạn. Đăng nhập lại.");
  }, [logout, owner]);

  const readIncome = useCallback(async (month: string, signal: AbortSignal) => {
    const current = active.current;
    if (!current) throw new HubHttpError(401, "SESSION_EXPIRED");
    try {
      const result = await adapter.payrollSummary(current.auth, month, signal);
      if (active.current !== current) throw new HubHttpError(401, "SESSION_EXPIRED");
      return incomeView(result, month);
    } catch (error) {
      if (!signal.aborted && active.current === current) handleExecutionError(error);
      throw error;
    }
  }, [adapter, handleExecutionError]);

  const readShift = useCallback(async (signal: AbortSignal) => {
    const current = active.current;
    if (!current) throw new HubHttpError(401, "SESSION_EXPIRED");
    try {
      const result = await adapter.shiftStatus(current.auth, signal);
      if (active.current !== current) throw new HubHttpError(401, "SESSION_EXPIRED");
      return result;
    } catch (error) {
      if (active.current === current) handleExecutionError(error);
      throw error;
    }
  }, [adapter, handleExecutionError]);

  return { state, session: owner?.auth, login, logout, restore, switchAccount, showPage, assignments, loadedAt, refreshAssignments, read, readPlan, assignmentOperation, readExecution,
    adapter, authority: transport.authority, isCurrent, handleExecutionError, readMap, readMapPosition, readShift, readIncome, readJourney };
}

function assignmentPage(rows: AssignmentList["data"], requestedPage: number) {
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(rows.length / visiblePageSize)));
  return { data: rows.slice((page - 1) * visiblePageSize, page * visiblePageSize), page,
    limit: visiblePageSize, hasNext: page * visiblePageSize < rows.length, total: rows.length };
}

const Context = createContext<ReturnType<typeof useProductController> | null>(null);
export function useDriverProduct() { return useContext(Context); }

function ProductRoutes({ transport }: { transport: HubTransport }) {
  const controller = useProductController(transport);
  useEffect(() => {
    if (!productBackgroundEnabled()) return;
    void import("./gps/native-background").then(({ backgroundLocation }) => backgroundLocation.initializeForeground())
      .catch(() => undefined);
  }, []);
  return <Context.Provider value={controller}>
    <DriverGpsProvider session={controller.session} assignments={controller.assignments}
      denied={!controller.assignments && !!controller.state.error}>
    <Stack screenOptions={{ headerShown: false, animation: "none" }}>
      <Stack.Protected guard={!controller.state.authenticated}><Stack.Screen name="login" /></Stack.Protected>
      <Stack.Protected guard={controller.state.authenticated}>
        <Stack.Screen name="index" /><Stack.Screen name="schedule" /><Stack.Screen name="account" />
        <Stack.Screen name="assignments/[id]" /><Stack.Screen name="execution/[id]" />
        <Stack.Screen name="loading-plan/[id]" /><Stack.Screen name="map/[id]" />
      </Stack.Protected>
      <Stack.Protected guard={false}>
        <Stack.Screen name="queue" />
        <Stack.Screen name="evidence/[id]" /><Stack.Screen name="incidents/[id]" />
      </Stack.Protected>
    </Stack>
    </DriverGpsProvider>
  </Context.Provider>;
}

export function DriverProductLayout() {
  const [transport] = useState(() => {
    try { return createHubTransport(process.env.EXPO_PUBLIC_API_URL ?? ""); }
    catch { return null; }
  });
  return transport ? <ProductRoutes transport={transport} /> : <Screen title="Smart TMS Driver">
    <ScreenMessage message="Chưa cấu hình máy chủ Smart TMS." />
  </Screen>;
}

export function DriverProductLogin({ product }: { product: NonNullable<ReturnType<typeof useDriverProduct>> }) {
  if (product.state.restoring) return <Screen title="Khôi phục phiên tài xế">
    <Text style={styles.body}>{product.state.error || "Đang xác minh tài khoản và phân công…"}</Text>
    {!product.state.busy && product.state.error && <>
      <Action primary label="Thử kết nối lại" onPress={product.restore} />
      <Action label="Dùng tài khoản khác" onPress={product.switchAccount} />
    </>}
  </Screen>;
  return <LoginScreen state={product.state} onLogin={(name, secret) => void product.login(name, secret)}
    onRestore={() => undefined} onLogout={() => product.logout()} />;
}

export function DriverProductWorkspace({ product, kind }: {
  product: NonNullable<ReturnType<typeof useDriverProduct>>; kind: WorkspaceTab;
}) {
  const router = useRouter();
  const { state, showPage, logout, assignments, loadedAt, refreshAssignments } = product;
  const focused = useIsFocused();
  const refreshList = useCallback((signal: AbortSignal) => { void refreshAssignments(undefined, true, signal); }, [refreshAssignments]);
  useForegroundRefresh(state.authenticated && kind !== "account", refreshList, true);
  const back = () => router.canGoBack() ? router.back() : router.replace("/driver-v2");
  const open = (assignmentId: string) => {
    const row = assignments?.find(item => item.id === assignmentId);
    if (row) router.push({ pathname: "/driver-v2/assignments/[id]", params: { id: row.trip.id } });
  };
  const paths = { home: "/driver-v2", schedule: "/driver-v2/schedule", account: "/driver-v2/account" } as const;
  const navigate = (tab: WorkspaceTab) => { if (tab !== kind) router.navigate(paths[tab]); };
  return <View style={styles.screen}>
    {kind === "schedule" ? <ScheduleScreen product state={state} onOpen={open} onPage={showPage} onBack={back}
      allAssignments={assignments} onRefresh={() => void refreshAssignments()} />
      : kind === "account" ? <AccountScreen product state={state} onBack={back} onLogout={() => logout()}
        income={focused && product.session && <PayrollCard key={product.session.user.id} read={product.readIncome} />} />
      : <HomeScreen product state={state} onOpen={open} onPage={showPage} onSchedule={() => navigate("schedule")}
        shiftStatus={state.error ? undefined : <ShiftStatus key={state.profile?.id} read={product.readShift} refreshedAt={loadedAt} />}
        onAccount={() => navigate("account")} onLogout={() => logout()} allAssignments={assignments} loadedAt={loadedAt}
        onRefresh={() => void refreshAssignments()} readProgress={focused ? product.read : undefined} onExecute={id => router.push({ pathname: "/driver-v2/execution/[id]", params: { id } })} />}
    <DriverWorkspaceNav selected={kind} onSelect={navigate} />
  </View>;
}

export function DriverProductAssignment({ product, execution }: {
  product: NonNullable<ReturnType<typeof useDriverProduct>>; execution: boolean;
}) {
  const router = useRouter();
  const { id } = useLocalSearchParams();
  const focused = useIsFocused();
  const { read, readJourney, state: { authenticated } } = product;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ id: string; attempt: number; detail: AssignmentDetail | null; error: string | null;
    journey?: PublishedJourney | null }>();
  useFocusEffect(useCallback(() => {
    if (typeof id !== "string" || !authenticated || execution) return;
    let current = true;
    setResult(undefined);
    void read(id).then(async detail => {
      if (!current) return;
      const base = { id, attempt, detail, error: !detail ? "Không có phân công." : null };
      setResult(base);
      if (!detail || detail.status === "REJECTED") return;
      const journey = await readJourney(detail.trip);
      if (current) setResult({ ...base, journey });
    }, error => {
      if (current) setResult({ id, attempt, detail: null,
        error: error instanceof HubHttpError && [403, 404].includes(error.status)
          ? "Không có quyền xem chuyến này." : error instanceof HubHttpError && error.code === "READ_TIMEOUT"
            ? "Máy chủ phản hồi quá lâu. Kiểm tra kết nối rồi thử lại." : "Chưa tải được chi tiết chuyến." });
    });
    return () => { current = false; };
  }, [id, attempt, authenticated, execution, read, readJourney]));
  if (typeof id !== "string") return <Redirect href="/driver-v2" />;
  const outcome = result?.id === id && result.attempt === attempt ? result : undefined;
  const back = () => router.canGoBack() ? router.back() : router.replace("/driver-v2");
  if (execution) return <View style={{ flex: 1 }}>
    <DriverGpsAlerts adapter={product.adapter} session={product.session}
      assignments={focused ? product.assignments?.filter(a => a.trip.id === id) : undefined}
      isCurrent={product.isCurrent} onError={product.handleExecutionError}>
    <ProductTripExecution key={id} tripId={id} read={product.readExecution} adapter={product.adapter}
    authority={product.authority} isCurrent={product.isCurrent} onError={product.handleExecutionError} onBack={back}
    readJourney={product.readJourney} onPlan={sequence => router.push({ pathname: "/driver-v2/loading-plan/[id]", params: { id, sequence } })}
    openJournal={openExecutionJournal} onMap={() => router.push({ pathname: "/driver-v2/map/[id]", params: { id } })} />
    </DriverGpsAlerts>
  </View>;
  return <ProductTripOverview key={id} detail={outcome?.detail ?? null} loading={!outcome} error={outcome?.error}
    journey={outcome?.journey}
    onBack={back} onRetry={() => setAttempt(n => n + 1)}
    onExecution={outcome?.detail?.status === "ACCEPTED" || outcome?.detail?.status === "COMPLETED"
      ? () => router.push({ pathname: "/driver-v2/execution/[id]", params: { id } }) : undefined}
    onPlan={() => router.push({ pathname: "/driver-v2/loading-plan/[id]", params: { id } })}
    onMap={() => router.push({ pathname: "/driver-v2/map/[id]", params: { id } })}
    response={outcome?.detail && <AssignmentActions detail={outcome.detail} operate={product.assignmentOperation}
      refresh={() => setAttempt(n => n + 1)} />} />;
}



function AssignmentActions({ detail, operate, refresh }: {
  detail: AssignmentDetail;
  operate: NonNullable<ReturnType<typeof useDriverProduct>>["assignmentOperation"];
  refresh: () => void;
}) {
  const { id, version, status, trip } = detail;
  const [availability, setAvailability] = useState<{ allowed: boolean; pending: boolean }>();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const sending = useRef(false);
  const [showReason, setShowReason] = useState(false);

  useEffect(() => {
    let current = true;
    void operate(trip.id, id).then(value => { if (current) setAvailability(value); },
      () => { if (current) setMessage("Chưa đọc được nhật ký đồng bộ trên thiết bị."); });
    return () => { current = false; };
  }, [id, trip.id, operate]);

  async function send(decision: "ACCEPT" | "REJECT" | "RETRY") {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage("");
    try {
      await operate(trip.id, id, decision === "RETRY" ? decision : { decision, tripVersion: trip.version,
        assignmentVersion: version, ...(decision === "REJECT" ? { reason: reason.trim() } : {}) });
      refresh();
    } catch (error) {
      const conflict = error instanceof HubHttpError && error.code === "VERSION_CONFLICT";
      const current = await operate(trip.id, id).catch(() => undefined);
      setAvailability(current);
      setMessage(conflict ? "Phiên bản đã thay đổi. Tải lại chuyến trước khi thao tác mới."
        : current?.pending ? "Chưa rõ kết quả. Hãy đối soát thao tác đã lưu." : "Máy chủ chưa xác nhận thao tác.");
      if (conflict) setAvailability(undefined);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const offered = availability?.allowed && status === "ASSIGNED" && trip.status === "DISPATCHED";
  if (!offered && !availability?.pending && !message) return null;
  return <DriverSection title={availability?.pending ? "Đồng bộ phản hồi chuyến" : "Xác nhận phân công"}>
    <View style={{ padding: 12, gap: 8 }}>
    {message && <ScreenMessage message={message} />}
    {message && <Action label="Tải lại phân công" onPress={refresh} disabled={busy} />}
    {availability?.pending ? <Action label="Đối soát thao tác đã lưu" onPress={() => void send("RETRY")} disabled={busy} /> :
      offered && <>
        {showReason ? <>
          <Text style={styles.body}>Lý do từ chối chuyến</Text>
          <TextInput style={styles.input} accessibilityLabel="Lý do từ chối chuyến" value={reason} onChangeText={setReason}
            maxLength={1000} editable={!busy} multiline />
          <Action label="Xác nhận từ chối" onPress={() => void send("REJECT")} disabled={busy || !reason.trim()} danger />
          <Action label="Hủy từ chối" onPress={() => setShowReason(false)} disabled={busy} />
        </> : <>
          <Action label="Nhận chuyến" onPress={() => void send("ACCEPT")} disabled={busy} primary />
          <Action label="Từ chối chuyến" onPress={() => setShowReason(true)} disabled={busy} />
        </>}
      </>}
    </View>
  </DriverSection>;
}
