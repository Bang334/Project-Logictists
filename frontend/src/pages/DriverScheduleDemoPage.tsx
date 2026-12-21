import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Empty, Modal, Space, Tag } from 'antd';
import {
  ArrowRightOutlined, CalendarOutlined, CheckCircleOutlined, ClockCircleOutlined,
  HistoryOutlined, NodeIndexOutlined, PlusOutlined, ReloadOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { isAxiosError, isCancel } from 'axios';
import { tripsApi } from '../api/client';
import DriverScheduleDemoTimeline, { type DriverFilterMode } from '../components/DriverScheduleDemoTimeline';
import DriverScheduleTransferredOrders from '../components/DriverScheduleTransferredOrders';
import ScheduleDemoSimulationPanel from '../components/ScheduleDemoSimulationPanel';
import ScheduleDemoProgressCard from '../components/ScheduleDemoProgressCard';
import {
  demoCostLabels,
  parseScheduleDemo,
  type ScheduleDemoDatasetOption,
  type ScheduleDemoInput,
  type ScheduleDemoJob,
  type ScheduleDemoPlan,
  type ScheduleDemoReplanJob,
  type ScheduleDemoResult,
} from '../types/scheduleDemo';
import { formatDayClock, formatDuration, formatVnd } from '../utils/scheduleDemoFormat';
import { buildTransferredOrdersSummary } from '../utils/scheduleDemoTransfers';
import './DriverScheduleDemoPage.css';

const LAST_DAY = 7;
const DEFAULT_DATASET_ID = '500';
const FILE_DATASET_IDS = new Set(['500', '200', 'rolling_500_20_30', 'lk200']);
const EMPTY_STATE: DemoState = { days: [], selected: [], jobId: null, replanJobId: null, closedThrough: 0 };

function storageKeyFor(source: 'file' | 'database', userId: string, datasetId: string) {
  if (source === 'database') return `tms.database-schedule-demo.v1.${userId}`;
  return datasetId === DEFAULT_DATASET_ID
    ? `tms.driver-schedule-demo.v4.${userId}`
    : `tms.driver-schedule-demo.v4.${datasetId}.${userId}`;
}

function readDatasetPreference(source: 'file' | 'database', userId: string, initialDatasetId?: string): string {
  if (source === 'database') return DEFAULT_DATASET_ID;
  if (initialDatasetId && FILE_DATASET_IDS.has(initialDatasetId)) return initialDatasetId;
  try {
    const saved = localStorage.getItem(`tms.driver-schedule-demo.dataset.${userId}`);
    return saved && FILE_DATASET_IDS.has(saved) ? saved : DEFAULT_DATASET_ID;
  } catch {
    return DEFAULT_DATASET_ID;
  }
}

type DemoState = { days: ScheduleDemoResult[]; selected: string[]; jobId: string | null; replanJobId: string | null; closedThrough: number };
export type RollingDemoProgress = Pick<DemoState, 'days' | 'closedThrough'> & { sourceJobId: string; candidateNumber?: number };
const savedJobId = (id: unknown) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
type DeliverySlot = { driverIds: string[]; at: number; finished: number; signature: string };

function readProgress(key: string): DemoState | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const saved: { days?: unknown; selected?: unknown; jobId?: unknown; replanJobId?: unknown; closedThrough?: unknown } = JSON.parse(raw);
    if (!Array.isArray(saved.days) || saved.days.length > LAST_DAY) return null;
    const days = (saved.days as unknown[]).map(parseScheduleDemo);
    const jobId = savedJobId(saved.jobId);
    if ((!days.length && !jobId) || days.some((day, index) => day.day !== index + 1)) return null;
    const available = new Set([...(days[0]?.catalog ?? []), ...(days[0]?.demo_new_orders ?? [])].map(order => order.id));
    const selected = Array.isArray(saved.selected)
      ? [...new Set(saved.selected.filter((id): id is string => typeof id === 'string' && available.has(id)))] : [];
    const closedThrough = typeof saved.closedThrough === 'number' && Number.isInteger(saved.closedThrough)
      ? Math.min(days.length, Math.max(0, saved.closedThrough)) : 0;
    const replanJobId = days.length > 0 && closedThrough === days.length ? savedJobId(saved.replanJobId) : null;
    return { days, selected, jobId, replanJobId, closedThrough };
  } catch {
    return null;
  }
}

const shortTime = formatDayClock;

function deliveryIndex(plan?: ScheduleDemoPlan | null) {
  const visits = new Map<string, { driverId: string; at: number; finished: number; packages: number }[]>();
  const inboundByOrder = new Map<string, { driverId: string; receivedSec: number; warehouseId: string }[]>();
  for (const handoff of plan?.handoffs ?? []) {
    const list = inboundByOrder.get(handoff.order_id) ?? [];
    list.push({
      driverId: handoff.inbound_driver_id,
      receivedSec: handoff.received_sec,
      warehouseId: handoff.warehouse_id,
    });
    inboundByOrder.set(handoff.order_id, list);
  }
  for (const shift of plan?.shifts ?? []) {
    for (const delivery of shift.deliveries) {
      const entry = visits.get(delivery.order_id) ?? [];
      entry.push({ driverId: shift.driver_id, at: delivery.at_sec, finished: delivery.finished_sec, packages: delivery.package_count });
      visits.set(delivery.order_id, entry);
    }
  }
  const map = new Map<string, DeliverySlot>();
  for (const [orderId, deliveries] of visits) {
    const ordered = deliveries.sort((a, b) => a.at - b.at || a.driverId.localeCompare(b.driverId) || a.packages - b.packages);
    const handoffLegs = inboundByOrder.get(orderId) ?? [];
    const allDrivers = [
      ...new Set([
        ...handoffLegs.map(leg => leg.driverId),
        ...ordered.map(visit => visit.driverId),
      ]),
    ];
    map.set(orderId, {
      driverIds: allDrivers,
      at: Math.max(...ordered.map(visit => visit.at)),
      finished: Math.max(...ordered.map(visit => visit.finished)),
      signature: JSON.stringify({ ordered, handoffLegs }),
    });
  }
  return map;
}

function differs(before: DeliverySlot | undefined, after: DeliverySlot | undefined) {
  return !!before && !!after && before.signature !== after.signature;
}

const changedDriver = (before?: DeliverySlot, after?: DeliverySlot) => before?.driverIds.join('|') !== after?.driverIds.join('|');

export interface DriverScheduleDemoPageProps {
  continuation?: RollingDemoProgress;
  onContinuationChange?: (progress: RollingDemoProgress) => void;
  userId: string;
  embedded?: boolean;
  source?: 'file' | 'database';
  initialDatasetId?: string;
}

export default function DriverScheduleDemoPage({
  userId,
  embedded = false,
  source = 'file',
  initialDatasetId,
  continuation,
  onContinuationChange,
}: DriverScheduleDemoPageProps) {
  const isContinuation = Boolean(continuation);
  const continuationJobId = continuation?.sourceJobId;
  const sourceCandidate = continuation?.candidateNumber;
  const [datasetId, setDatasetId] = useState<string>(() => readDatasetPreference(source, userId, initialDatasetId));
  const storageKey = storageKeyFor(source, userId, datasetId);
  const inputError = source === 'database' ? 'Chưa tải được bộ đơn demo từ database.' : 'Chưa đọc được tệp đầu vào demo.';
  const initialProgress = useMemo(() => isContinuation ? null : readProgress(storageKey), [isContinuation, storageKey]);
  const [state, setState] = useState<DemoState>(() =>
    continuation ? { ...EMPTY_STATE, ...continuation } :
      initialProgress && !initialProgress.days.length && initialProgress.jobId ? initialProgress : EMPTY_STATE,
  );
  const [resume, setResume] = useState<DemoState | null>(() =>
    initialProgress && initialProgress.days.length > 0 ? initialProgress : null,
  );
  const [input, setInput] = useState<ScheduleDemoInput | null>(null);
  const [availableDatasets, setAvailableDatasets] = useState<ScheduleDemoDatasetOption[]>([]);
  const [inputAttempt, retryInput] = useState(0);
  const [job, setJob] = useState<ScheduleDemoJob | null>(null);
  const [pollAttempt, retryPoll] = useState(0);
  const [pollFailed, setPollFailed] = useState(false);
  const [proposal, setProposal] = useState<ScheduleDemoResult | null>(null);
  const [demoNewOrdersOpen, setDemoNewOrdersOpen] = useState(false);
  const [replanJob, setReplanJob] = useState<ScheduleDemoReplanJob>();
  const [replanNotice, setReplanNotice] = useState<string | null>(null);
  const [sendingReplanStop, setSendingReplanStop] = useState(false);
  const stoppingReplan = useRef(false);
  const [sendingReplanCancel, setSendingReplanCancel] = useState(false);
  const cancelingReplan = useRef(false);
  const requestId = useRef<{ id: string; all: boolean } | null>(null);
  const replanRequest = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState<'start' | 'stop' | 'cancel' | 'apply' | 'advance' | 'refresh' | 'apply-day' | null>(null);
  const [applyingCandidate, setApplyingCandidate] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewDay, setViewDay] = useState<number | null>(null);
  const [compareDays, setCompareDays] = useState<{ older: number; newer: number } | null>(null);
  const [focusedOrderId, setFocusedOrderId] = useState<string | null>(null);
  const [selectedHubId, setSelectedHubId] = useState<string | null>(null);
  const [fleetMapOpen, setFleetMapOpen] = useState(false);
  const [timelineFilterReq, setTimelineFilterReq] = useState<{ mode: DriverFilterMode; seq: number } | null>(null);
  const scheduleSectionRef = useRef<HTMLElement>(null);
  const transfersSectionRef = useRef<HTMLDivElement>(null);

  const handleFilterTransferTimeline = useCallback(() => {
    setTimelineFilterReq((prev) => ({ mode: 'TRANSFER', seq: (prev?.seq ?? 0) + 1 }));
    scheduleSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const handleInspectTransfers = useCallback((warehouseId?: string | null) => {
    setSelectedHubId(warehouseId ?? null);
    transfersSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  const { days, selected, jobId, closedThrough } = state;
  const current = days[days.length - 1];
  const viewed = days.find(item => item.day === viewDay) ?? current;
  const lastDay = current?.daily_dispatch ? LAST_DAY : 5;
  const nextDay = current && current.day < lastDay ? current.day + 1 : null;
  const liveDayTwo = nextDay === 2 && !!sourceCandidate && !!continuationJobId && !current?.demo_new_orders?.length;
  const incoming = liveDayTwo ? current?.orders.filter(order => order.is_new) ?? [] : [];
  const demoNewOrders = nextDay === 2 ? current?.demo_new_orders ?? [] : [];
  const demoNewOrderCount = demoNewOrders.filter(order => selected.includes(order.id)).length;
  const stagedDemoCount = proposal ? 0 : demoNewOrderCount;
  const canEditAddedOrders = !busy && (!state.replanJobId || !!proposal);
  const older = compareDays && days.find(item => item.day === compareDays.older);
  const newer = compareDays && days.find(item => item.day === compareDays.newer);
  const isProposalCompare = Boolean(proposal && current);
  const beforeResult = isProposalCompare ? current : (older && newer ? older : viewed);
  const afterResult = isProposalCompare ? proposal : (older && newer ? newer : null);
  const compare = Boolean(beforeResult && afterResult);
  const completed = Boolean(viewed && viewed.day <= closedThrough);
  const jobRunning = Boolean(jobId && (!job || job.status === 'RUNNING' || job.status === 'STOP_REQUESTED' || job.status === 'CANCEL_REQUESTED'));

  useEffect(() => () => replanRequest.current?.abort(), []);

  useEffect(() => {
    if (isContinuation) return;
    const controller = new AbortController();
    void (datasetId !== DEFAULT_DATASET_ID && source !== 'database'
      ? tripsApi.getDriverScheduleDemo(controller.signal, source, datasetId)
      : tripsApi.getDriverScheduleDemo(controller.signal, source))
      .then(loaded => {
        setInput(loaded);
        if (loaded.available_datasets?.length) setAvailableDatasets(loaded.available_datasets);
        setError(prev => (prev === inputError ? null : prev));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(inputError);
      });
    return () => controller.abort();
  }, [inputAttempt, inputError, source, datasetId, isContinuation]);

  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function poll(id: string) {
      try {
        const result = await tripsApi.getDriverScheduleDemoJob(id, controller.signal);
        if (controller.signal.aborted) return;
        setJob(result);
        setPollFailed(false);
        if (result.status === 'RUNNING' || result.status === 'STOP_REQUESTED' || result.status === 'CANCEL_REQUESTED') {
          timer = window.setTimeout(() => { void poll(id); }, 1800);
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (isAxiosError(cause) && cause.response?.status === 404) {
          setState(previous => ({ ...previous, jobId: null }));
          setJob(null);
          setError('Lượt tối ưu trước không còn. Bạn có thể chạy lại từ tệp gốc.');
        } else {
          setPollFailed(true);
        }
      }
    }
    void poll(jobId);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [jobId, pollAttempt]);

  useEffect(() => {
    if (continuationJobId) {
      onContinuationChange?.({ days: state.days, closedThrough: state.closedThrough, sourceJobId: continuationJobId, candidateNumber: sourceCandidate });
      return;
    }
    try {
      if (state.days.length || state.jobId) localStorage.setItem(storageKey, JSON.stringify(state));
    } catch {
      // The demo also works for the current tab while browser storage is disabled.
    }
  }, [state, storageKey, continuationJobId, sourceCandidate, onContinuationChange]);

  const beforePlan = beforeResult?.plan;
  const afterPlan = afterResult?.plan;
  const before = useMemo(() => deliveryIndex(beforePlan), [beforePlan]);
  const after = useMemo(() => deliveryIndex(afterPlan), [afterPlan]);
  const orders = useMemo(
    () => new Map((afterResult?.orders ?? viewed?.orders)?.map(order => [order.id, order])),
    [afterResult, viewed],
  );
  const drivers = useMemo(() => afterResult?.drivers ?? viewed?.drivers ?? [], [afterResult, viewed]);
  const names = useMemo(() => new Map(drivers.map(driver => [driver.id, driver.name])), [drivers]);
  const showDriverNames = (slot: DeliverySlot) => slot.driverIds.map(id => names.get(id) ?? id).join(', ');
  const previousDayCompleted = new Set(days[(viewed?.day ?? 1) - 2]?.completed_order_ids);
  const dayCompletedCount = (viewed?.completed_order_ids ?? []).filter(id => !previousDayCompleted.has(id)).length;
  const changes = useMemo(
    () =>
      afterResult?.orders.filter(
        order =>
          (!before.has(order.id) && after.has(order.id)) ||
          (before.has(order.id) && !after.has(order.id)) ||
          differs(before.get(order.id), after.get(order.id)),
      ) ?? [],
    [afterResult, before, after],
  );
  const emphasized = useMemo(() => {
    const ids = new Set(changes.map(order => order.id));
    if (focusedOrderId) ids.add(focusedOrderId);
    return ids;
  }, [changes, focusedOrderId]);
  const activeInspectResult = afterResult ?? viewed;
  const versionTimeline = useMemo(() => {
    if (!activeInspectResult) return [];
    if (isProposalCompare && proposal) {
      return [...days, proposal];
    }
    return days.filter(item => item.day <= activeInspectResult.day);
  }, [activeInspectResult, days, isProposalCompare, proposal]);
  const transferredSummary = useMemo(
    () =>
      activeInspectResult
        ? buildTransferredOrdersSummary({
          activeResult: activeInspectResult,
          versionTimeline,
          isProposalPreview: isProposalCompare,
          driverNames: names,
          ordersById: orders,
        })
        : null,
    [activeInspectResult, versionTimeline, isProposalCompare, names, orders],
  );

  const handleFocusOrder = useCallback((orderId: string | null) => {
    setFocusedOrderId(orderId);
    if (orderId) {
      scheduleSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const handleClearFocus = useCallback(() => setFocusedOrderId(null), []);

  function openDay(day: number) {
    setViewDay(day);
    setCompareDays(null);
    setFocusedOrderId(null);
  }

  function advanceTo(result: ScheduleDemoResult) {
    setState(previous => ({ ...previous, days: [...previous.days, result], selected: [], jobId: null, replanJobId: null }));
    openDay(result.day);
    if (result.day > 1) setCompareDays({ older: result.day - 1, newer: result.day });
  }

  function reset() {
    replanRequest.current?.abort();
    replanRequest.current = null;
    setState(EMPTY_STATE);
    setResume(null);
    setError(null);
    setReplanNotice(null);
    setJob(null);
    setProposal(null);
    setPollFailed(false);
    setFocusedOrderId(null);
    setBusy(null);
    setApplyingCandidate(null);
    requestId.current = null;
    openDay(1);
    try { localStorage.removeItem(storageKey); } catch { /* unavailable storage */ }
  }

  function selectDataset(nextId: string) {
    if (nextId === datasetId || busy || jobRunning) return;
    const nextKey = storageKeyFor(source, userId, nextId);
    const saved = readProgress(nextKey);
    try {
      if (source === 'file') localStorage.setItem(`tms.driver-schedule-demo.dataset.${userId}`, nextId);
    } catch {
      /* unavailable storage */
    }
    setDatasetId(nextId);
    setInput(null);
    setError(null);
    setReplanNotice(null);
    setJob(null);
    setProposal(null);
    setPollFailed(false);
    setFocusedOrderId(null);
    requestId.current = null;
    setState(saved && !saved.days.length && saved.jobId ? saved : EMPTY_STATE);
    setResume(saved && saved.days.length > 0 ? saved : null);
  }

  async function stopReplan() {
    const controller = replanRequest.current;
    if (!controller || replanJob?.status !== 'RUNNING' || stoppingReplan.current) return;
    stoppingReplan.current = true;
    setSendingReplanStop(true);
    setError(null);
    try {
      const updated = await tripsApi.stopDriverScheduleDemoReplan(
        replanJob.id, controller.signal, ...(continuationJobId ? [continuationJobId] as const : []),
      );
      if (replanRequest.current === controller) setReplanJob(updated);
    } catch (cause) {
      if (!isCancel(cause) && replanRequest.current === controller) {
        const msg = isAxiosError<{ message?: unknown; detail?: unknown }>(cause)
          ? (cause.response?.data?.message ?? cause.response?.data?.detail)
          : undefined;
        setError(typeof msg === 'string' ? msg : 'Chưa có phương án hợp lệ để dừng sớm. Bộ giải đang tiếp tục chạy.');
      }
    } finally {
      if (replanRequest.current === controller) {
        stoppingReplan.current = false;
        setSendingReplanStop(false);
      }
    }
  }

  async function cancelReplan() {
    const controller = replanRequest.current;
    if (!controller || replanJob?.status !== 'RUNNING' || cancelingReplan.current) return;
    cancelingReplan.current = true;
    setSendingReplanCancel(true);
    setError(null);
    try {
      const updated = await tripsApi.cancelDriverScheduleDemoReplan(
        replanJob.id, controller.signal, ...(continuationJobId ? [continuationJobId] as const : []),
      );
      if (replanRequest.current === controller) setReplanJob(updated);
    } catch (cause) {
      if (!isCancel(cause) && replanRequest.current === controller) {
        setError('Chưa gửi được yêu cầu dừng. Hệ thống đang tiếp tục theo dõi lượt tính.');
      }
    } finally {
      if (replanRequest.current === controller) {
        cancelingReplan.current = false;
        setSendingReplanCancel(false);
      }
    }
  }

  async function run(action: 'start' | 'stop' | 'cancel' | 'apply' | 'advance' | 'refresh' | 'apply-day', candidateNumber?: number, progress = state, all = false) {
    if (busy || (action === 'advance' && replanRequest.current)) return;
    setBusy(action);
    if (action === 'apply' && candidateNumber !== undefined) {
      setApplyingCandidate(candidateNumber);
    }
    setError(null);
    setReplanNotice(null);
    const activeDatasetId = current?.dataset_id ?? (datasetId !== DEFAULT_DATASET_ID ? datasetId : undefined);
    try {
      if (action === 'start') {
        if (requestId.current?.all !== all) requestId.current = { id: crypto.randomUUID(), all };
        const id = requestId.current.id;
        const started = await (all
          ? tripsApi.startDriverScheduleDemo(id, source, datasetId, true)
          : datasetId !== DEFAULT_DATASET_ID && source !== 'database'
            ? tripsApi.startDriverScheduleDemo(id, source, datasetId)
            : tripsApi.startDriverScheduleDemo(id, source));
        requestId.current = null;
        setResume(null);
        setJob(started);
        setPollFailed(false);
        setState({ ...EMPTY_STATE, jobId: started.id });
      } else if (action === 'stop' && jobId) {
        setJob(await tripsApi.stopDriverScheduleDemo(jobId));
      } else if (action === 'cancel' && jobId) {
        setJob(await tripsApi.cancelDriverScheduleDemo(jobId));
      } else if (action === 'apply' && job && candidateNumber !== undefined) {
        advanceTo(await (datasetId !== DEFAULT_DATASET_ID && source !== 'database'
          ? tripsApi.applyDriverScheduleDemo(job.id, candidateNumber, datasetId)
          : tripsApi.applyDriverScheduleDemo(job.id, candidateNumber)));
        setJob(null);
      } else if (action === 'advance' || action === 'refresh') {
        let previous = progress.days[progress.days.length - 1];
        if (!previous || progress.closedThrough < previous.day || previous.day >= (previous.daily_dispatch ? LAST_DAY : 5)) return;
        const day = previous.day + 1;
        setReplanJob(undefined);
        const controller = new AbortController();
        replanRequest.current = controller;
        if (liveDayTwo && continuationJobId && sourceCandidate && !progress.replanJobId) {
          previous = await tripsApi.openRollingScheduleDemo(continuationJobId, sourceCandidate, controller.signal);
          if (controller.signal.aborted) return;
          const refreshed = previous;
          setState(saved => ({ ...saved, days: [refreshed], selected: [] }));
        }
        if (action === 'refresh') return;
        const onJob = (update: ScheduleDemoReplanJob) => {
          if (controller.signal.aborted) return;
          setState(saved => saved.replanJobId === update.id ? saved : { ...saved, replanJobId: update.id });
          setReplanJob(shown => shown?.id === update.id &&
            ((shown.status === 'CANCEL_REQUESTED' && update.status === 'RUNNING') ||
             (shown.status === 'STOP_REQUESTED' && update.status === 'RUNNING')) ? shown : update);
        };
        const result = progress.replanJobId
          ? await tripsApi.resumeDriverScheduleDemoReplan(
            progress.replanJobId, controller.signal, onJob, ...(continuationJobId ? [continuationJobId] as const : []),
          )
          : await tripsApi.replanDriverScheduleDemo({
            day, previousSnapshotId: previous.snapshot_id, addedOrderIds: progress.selected,
            ...(continuationJobId ? { sourceJobId: continuationJobId } : {}),
            ...(activeDatasetId && activeDatasetId !== DEFAULT_DATASET_ID ? { datasetId: activeDatasetId } : {}),
          }, controller.signal, onJob);
        if (controller.signal.aborted) return;
        if (result === null) {
          setState(saved => ({ ...saved, replanJobId: null }));
          setReplanNotice(`Đã dừng tính lịch ngày ${day}.`);
          return;
        }
        if (result.day !== day) {
          setState(saved => ({ ...saved, replanJobId: null }));
          throw new Error('Lịch trả về sai ngày demo.');
        }
        if (progress.selected.length || result.daily_dispatch) setProposal(result);
        else advanceTo(result);
      } else if (action === 'apply-day' && proposal) {
        const proposalDatasetId = proposal.dataset_id ?? activeDatasetId;
        advanceTo(await (continuationJobId
          ? tripsApi.applyDriverScheduleDemoDay(proposal.snapshot_id, undefined, continuationJobId)
          : proposalDatasetId && proposalDatasetId !== DEFAULT_DATASET_ID
            ? tripsApi.applyDriverScheduleDemoDay(proposal.snapshot_id, proposalDatasetId)
            : tripsApi.applyDriverScheduleDemoDay(proposal.snapshot_id)));
        setProposal(null);
      }
    } catch (cause) {
      if (isCancel(cause)) return;
      if (action === 'advance' && isAxiosError(cause) && [404, 409].includes(cause.response?.status ?? 0)) {
        setState(saved => ({ ...saved, replanJobId: null }));
      }
      const message = isAxiosError<{ message?: unknown }>(cause) ? cause.response?.data?.message : undefined;
      setError(typeof message === 'string' ? message : 'Không thể tính lịch demo. Bạn có thể thử lại.');
    } finally {
      if (action === 'advance' || action === 'refresh') {
        replanRequest.current = null;
        setReplanJob(undefined);
        stoppingReplan.current = false;
        setSendingReplanStop(false);
        cancelingReplan.current = false;
        setSendingReplanCancel(false);
      }
      setApplyingCandidate(null);
      setBusy(null);
    }
  }

  function toggleOrder(id: string) {
    setError(null);
    setProposal(null);
    setState(previous => ({
      ...previous, replanJobId: null, selected: previous.selected.includes(id)
        ? previous.selected.filter(code => code !== id) : [...previous.selected, id]
    }));
  }

  function stageDemoNewOrders(add: boolean) {
    setError(null);
    setProposal(null);
    const ids = new Set(demoNewOrders.map(order => order.id));
    setState(previous => ({
      ...previous,
      replanJobId: null,
      selected: add ? [...new Set([...previous.selected, ...ids])] : previous.selected.filter(id => !ids.has(id)),
    }));
    setDemoNewOrdersOpen(false);
  }

  const dayOptions = days.map(day => ({ value: day.day, label: `Ngày ${day.day}` }));
  const beforeHeaderLabel = `Lịch ngày ${beforeResult?.day ?? viewed?.day ?? 1}`;
  const afterHeaderLabel = isProposalCompare
    ? `Đề xuất ngày ${afterResult?.day}`
    : `Lịch ngày ${afterResult?.day}`;
  const economyCandidate = job?.candidates.find(candidate => candidate.comparison_role === 'ECONOMY');
  const initialBatchOrderCount = job?.progress?.pool_order_count ?? input?.order_count;
  const RootTag = embedded ? 'section' : 'main';

  return (
    <RootTag
      id={embedded ? undefined : 'main-content'}
      className={`driver-demo${embedded ? ' driver-demo--embedded' : ''}`}
      aria-labelledby="driver-demo-title"
    >
      <header className="driver-demo__hero">
        <div>
          <span className="driver-demo__eyebrow"><CalendarOutlined /> MÔ PHỎNG ĐIỀU PHỐI CUỐN CHIẾU</span>
          {embedded ? (
            <h2 id="driver-demo-title" className="driver-demo__heading">
              {isContinuation ? 'Tiếp tục lịch từ ngày 1'
                : source === 'database' ? (input ? `Bộ ${input.order_count} đơn demo từ database` : 'Bộ đơn demo từ database') : 'Demo lịch tài xế nhiều ngày'}
            </h2>
          ) : (
            <h1 id="driver-demo-title">Demo lịch tài xế</h1>
          )}
          <p>Phân đơn theo năng lực từng ca, đưa đơn còn chờ và đơn mới vào đợt tiếp theo, rồi đối chiếu lịch trước khi áp dụng.</p>
        </div>
        {current && !isContinuation && <Button ghost icon={<ReloadOutlined />} disabled={!!busy} onClick={reset}>Lượt demo mới</Button>}
      </header>

      {replanNotice && <Alert type="info" showIcon message={replanNotice} />}
      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          className="driver-demo__alert"
          action={
            error === inputError ? (
              <Button size="small" icon={<ReloadOutlined />} onClick={() => { setError(null); retryInput(v => v + 1); }}>
                Tải lại
              </Button>
            ) : state.replanJobId && !busy && !proposal ? (
              <Button size="small" onClick={() => void run('advance', undefined, { ...state, replanJobId: null })}>
                Gửi lại yêu cầu tính lịch
              </Button>
            ) : undefined
          }
        />
      )}
      {!current || !viewed ? (
        <section className="driver-demo__start demo-panel" aria-busy={jobRunning || !!busy}>
          <div className="driver-demo__start-icon"><CalendarOutlined /></div>
          <h2>{job?.status === 'SUCCEEDED' ? 'Chọn phương án cho ngày 1' : 'Đơn chờ điều phối'}</h2>
          {source === 'file' && availableDatasets.length > 1 && (
            <div className="driver-demo__dataset-picker">
              <label htmlFor="driver-demo-dataset-select">Bộ dữ liệu</label>
              <select
                id="driver-demo-dataset-select"
                value={datasetId}
                disabled={jobRunning || !!busy || job?.status === 'SUCCEEDED'}
                onChange={event => selectDataset(event.target.value)}
              >
                {availableDatasets.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {input && (
            <div className="driver-demo__input-meta">
              <p>{input.order_count} đơn · {input.package_count.toLocaleString('vi-VN')} kiện · {input.dataset_name}</p>
              <div className="driver-demo__meta-tags">
                <Tag icon={<ClockCircleOutlined />} color="blue">
                  {input.stop_mode === 'CONVERGENCE'
                    ? 'Hội tụ tự động'
                    : `Ngân sách tìm kiếm ~${input.search_budget_sec}s${input.max_time_sec ? ` · Trần tối đa ${input.max_time_sec}s` : ''}`}
                </Tag>
                {job?.status === 'SUCCEEDED' && job.progress?.duration_sec !== undefined && (
                  <Tag color="success">
                    Hoàn tất trong {job.progress.duration_sec.toLocaleString('vi-VN')}s · {job.candidates.length} phương án
                  </Tag>
                )}
              </div>
            </div>
          )}
          {!jobId && <p>Bắt đầu với ca ngày 1. Đơn chưa xếp sẽ được xét lại ở các ngày sau.</p>}
          {jobRunning && (
            <div className="demo-initial-progress">
              <ScheduleDemoProgressCard
                mode="initial"
                day={1}
                status={job?.status}
                progress={job?.progress}
                fallbackStopMode={
                  input?.stop_mode ??
                  (input?.search_budget_sec && input.search_budget_sec > 0
                    ? 'FIXED_CEILING'
                    : 'CONVERGENCE')
                }
                fallbackSearchBudgetSec={input?.search_budget_sec}
                fallbackMaxTimeSec={input?.max_time_sec}
                totalOrderCount={input?.order_count}
                onStopAndTakeBest={jobRunning ? () => void run('stop') : undefined}
                isStopping={busy === 'stop' || job?.status === 'STOP_REQUESTED'}
                isCanceling={job?.status === 'CANCEL_REQUESTED'}
                pollFailed={pollFailed}
              />
            </div>
          )}
          {job?.status === 'SUCCEEDED' && <ul className="demo-initial-candidates">
            {job.candidates.map(candidate => <li key={candidate.number}>
              <div><strong>Phương án #{candidate.number}
                {candidate.comparison_role === 'ECONOMY' && ' · Mốc tiết kiệm'}
                {candidate.comparison_role === 'BALANCED' && ' · Cân bằng giờ lái'}
              </strong><small>{candidate.trip_count} chuyến · {candidate.driver_count} tài xế · dự kiến giao {candidate.orders_day_one} đơn trong ngày 1{candidate.transfer_order_count ? ` · ${candidate.transfer_order_count} đơn trung chuyển kho` : ''}</small>
                {candidate.scheduled_order_count !== undefined && <small>Đã lên lịch {candidate.scheduled_order_count}{initialBatchOrderCount != null ? `/${initialBatchOrderCount}` : ''} đơn của đợt ngày 1</small>}
                {candidate.peak_driving_sec !== undefined && candidate.p90_driving_sec !== undefined && (
                  <small>Giờ lái cao nhất {formatDuration(candidate.peak_driving_sec)} · P90 {formatDuration(candidate.p90_driving_sec)}</small>
                )}
                {candidate.delivered_p90_sec !== undefined && <small>Giao xong 90% số đơn đã phân vào {formatDayClock(candidate.delivered_p90_sec)}</small>}
                <small>{formatVnd(candidate.cost_vnd)} chi phí vận hành dự kiến</small>
                {candidate.comparison_role === 'BALANCED' && economyCandidate && (
                  <small>Chênh chi phí so với mốc {candidate.cost_vnd >= economyCandidate.cost_vnd ? '+' : '−'}
                    {formatVnd(Math.abs(candidate.cost_vnd - economyCandidate.cost_vnd))}</small>
                )}
              </div>
              <Button
                type={candidate.number === 1 ? 'primary' : 'default'}
                loading={busy === 'apply' && applyingCandidate === candidate.number}
                disabled={busy === 'apply' && applyingCandidate !== candidate.number}
                onClick={() => void run('apply', candidate.number)}
              >Áp dụng #{candidate.number}</Button>
              <details className="demo-candidate-cost">
                <summary>Chi tiết chi phí<span className="demo-candidate-sr"> phương án #{candidate.number}</span></summary>
                {candidate.cost_breakdown ? <dl>
                  {(Object.keys(demoCostLabels) as (keyof typeof demoCostLabels)[]).map(key => {
                    const amount = candidate.cost_breakdown?.[key];
                    return amount === undefined ? null : <div key={key}><dt>{demoCostLabels[key]}</dt><dd>{formatVnd(amount)}</dd></div>;
                  })}
                  <div className="demo-candidate-cost__total"><dt>Tổng chi phí vận hành</dt><dd>{formatVnd(candidate.cost_vnd)}</dd></div>
                </dl> : <small>Lượt này chỉ có tổng chi phí vận hành. Lượt tối ưu mới sẽ cung cấp các khoản chi tiết.</small>}
                {candidate.planning_objective && <dl>
                  <div><dt>Lương tài xế chờ lịch</dt><dd>{formatVnd(candidate.planning_objective.driver_idle_salary_allocation_vnd)}</dd></div>
                  <div><dt>Điểm phạt trễ vận hành quy đổi</dt><dd>{formatVnd(candidate.planning_objective.operational_late_penalty_vnd)}</dd></div>
                  <div className="demo-candidate-cost__total"><dt>Điểm xếp hạng quy đổi</dt><dd>{formatVnd(candidate.planning_objective.selection_score_vnd)}</dd></div>
                </dl>}
              </details>
            </li>)}
          </ul>}
          {job?.status === 'SUCCEEDED' && economyCandidate?.peak_driving_sec !== undefined &&
            !job.candidates.some(candidate => candidate.comparison_role === 'BALANCED') && (
              <Alert showIcon type="info"
                message="Lượt tìm kiếm này chưa có phương án giảm tải đáp ứng cùng tập giao, mức trễ và trần chi phí." />
            )}
          {job && !jobRunning && job.status !== 'SUCCEEDED' && <Alert showIcon type="warning" message={
            job.status === 'TIMEOUT' ? 'Hết thời gian tìm phương án cho ca ngày 1.' : job.status === 'CANCELLED' ? 'Lượt tối ưu đã dừng.' :
              job.status === 'NO_COMPLETE_PLAN' ? 'Chưa tìm được phương án khả thi cho ca ngày 1.' : 'Lượt tối ưu gặp lỗi.'
          } />}
          <div className="demo-initial-actions">
            {!jobRunning && job?.status !== 'SUCCEEDED' && <>
              <Button disabled={!!busy} onClick={() => void run('start')}>Tối ưu ngày 1</Button>
              <Button type="primary" icon={<ThunderboltOutlined />} disabled={!!busy} loading={busy === 'start'}
                onClick={() => void run('start', undefined, state, true)}>Tối ưu tất cả</Button>
            </>}
            {job?.status === 'SUCCEEDED' && <Button disabled={!!busy} onClick={reset}>Lượt demo mới</Button>}
            {jobRunning && <Button disabled={job?.status === 'CANCEL_REQUESTED'} loading={busy === 'cancel'} onClick={() => void run('cancel')}>Hủy tối ưu</Button>}
            {jobRunning && pollFailed && <Button onClick={() => retryPoll(value => value + 1)}>Kiểm tra trạng thái</Button>}
            {!jobId && resume && <Button disabled={!!busy} onClick={() => {
              setState(resume); setResume(null); setError(null);
              if (resume.replanJobId) void run('advance', undefined, resume);
            }}>Tiếp tục lượt trước</Button>}
          </div>
        </section>
      ) : <>
        <section className="demo-calendar-bar demo-panel" aria-label="Các ngày trong lượt demo">
          <div className="demo-calendar-days">
            {Array.from({ length: lastDay }, (_, index) => index + 1).map(day => (
              <Button key={day} type={day === viewed.day && !compare ? 'primary' : 'default'} disabled={day > current.day}
                aria-pressed={day === viewed.day && !compare} onClick={() => openDay(day)}>
                Ngày {day}
              </Button>
            ))}
          </div>
          {days.length > 1 && !isProposalCompare && (
            <Button icon={<HistoryOutlined />} aria-pressed={Boolean(compareDays)} onClick={() => {
              if (compareDays) {
                setCompareDays(null);
              } else {
                setCompareDays({ older: current.day - 1, newer: current.day });
                setViewDay(current.day);
              }
            }}>{compareDays ? 'Xem 1 phiên bản' : 'So sánh hai ngày'}</Button>
          )}
        </section>

        <section className="driver-demo__stats" aria-label="Tổng quan đơn và lịch demo">
          <div><span><CheckCircleOutlined /> {completed ? 'Đã giao' : 'Dự kiến giao'} ngày {viewed.day}</span><strong>{dayCompletedCount}</strong><small>{viewed.completed_order_ids.length} đơn {completed ? 'đã giao' : 'dự kiến giao'} lũy kế</small></div>
          {viewed.daily_dispatch ? <div><span><CalendarOutlined /> Đơn chờ phân</span><strong>{(viewed.pending_order_ids?.length ?? 0) + (viewed === current ? stagedDemoCount : 0)}</strong><small>{viewed.orders.length - viewed.completed_order_ids.length - (viewed.pending_order_ids?.length ?? 0)} đơn đã phân, chờ giao</small></div>
            : <div><span><CalendarOutlined /> {completed ? 'Đơn còn lại cuối ngày' : 'Dự kiến còn cuối ngày'}</span><strong>{viewed.orders.length - viewed.completed_order_ids.length}</strong><small>trong {viewed.orders.length} đơn của lượt</small></div>}
          <div><span><PlusOutlined /> Đơn mới ngày {viewed.day}</span><strong>{viewed.orders.length - (days[viewed.day - 2]?.orders.length ?? viewed.orders.length)}</strong><small>{viewed.orders.filter(order => !order.is_new).length} đơn · {viewed.package_count.toLocaleString('vi-VN')} kiện gốc</small></div>
          <div><span><HistoryOutlined /> {compare ? 'Đơn đổi lịch' : 'Chuyến chuyển tiếp'}</span><strong>{compare ? changes.filter(order => before.has(order.id)).length : viewed.plan.shifts.filter(shift => shift.locked).length}</strong><small>{compare ? `So sánh ${beforeHeaderLabel.toLowerCase()} và ${afterHeaderLabel.toLowerCase()}` : 'còn chạy ở đầu ngày'}</small></div>
          <div className="driver-demo__stat-transfer">
            <span><NodeIndexOutlined /> Trung chuyển qua kho</span>
            <strong>{transferredSummary?.counts.transfer ?? 0}</strong>
            <small>
              {transferredSummary && transferredSummary.counts.transfer > 0
                ? `${transferredSummary.transferPackageCount} kiện qua ${transferredSummary.hubSummaries.length} kho đầu mối`
                : 'Chưa phát sinh đơn sang xe tại kho'}
            </small>
            {transferredSummary && transferredSummary.counts.transfer > 0 && (
              <div className="driver-demo__stat-actions">
                <Button size="small" type="link" style={{ paddingInline: 0, height: 'auto' }} onClick={handleFilterTransferTimeline}>
                  Lọc trên sơ đồ
                </Button>
                <Button size="small" type="link" style={{ paddingInline: 0, height: 'auto' }} onClick={() => handleInspectTransfers(null)}>
                  Xem bảng ({transferredSummary.counts.transfer})
                </Button>
              </div>
            )}
          </div>
        </section>

        <section ref={scheduleSectionRef} className="demo-panel driver-demo__schedule" aria-labelledby="driver-demo-schedule" aria-busy={busy === 'advance'}>
          <div className="driver-demo__section-head">
            <div>
              <h2 id="driver-demo-schedule">Sơ đồ lịch theo tài xế</h2>
              <p>
                {isProposalCompare
                  ? `Xem trước đối chiếu 2 phần giữa ${beforeHeaderLabel.toLowerCase()} (đã chốt) và ${afterHeaderLabel.toLowerCase()}`
                  : compare
                    ? `Đối chiếu 2 phần trên cùng trục thời gian giữa ${beforeHeaderLabel.toLowerCase()} và ${afterHeaderLabel.toLowerCase()}`
                    : `Toàn bộ hành trình nhiều ngày của từng tài xế (đang xem Ngày ${viewed.day})`}
              </p>
              {closedThrough < current.day && (
                <p className="driver-demo__stage-note">
                  Phương án đã áp dụng · Chốt ngày để ghi nhận giao hàng theo lịch mô phỏng và mở bước tiếp theo.
                </p>
              )}
            </div>
            <Space wrap className="driver-demo__section-actions">
              {compare && <Tag color={changes.length ? 'blue' : 'default'}>{changes.length} đơn mới hoặc đổi lịch</Tag>}
              {activeInspectResult && activeInspectResult.plan.shifts.length > 0 && (
                <Button
                  icon={<NodeIndexOutlined />}
                  onClick={() => setFleetMapOpen(true)}
                >
                  Xem bản đồ đội xe &amp; 3D
                </Button>
              )}
              {closedThrough < current.day ? (
                <Button
                  type="primary"
                  icon={<CheckCircleOutlined />}
                  onClick={() => setState(previous => ({ ...previous, closedThrough: current.day }))}
                >
                  Chốt kết quả ngày {current.day}
                </Button>
              ) : nextDay ? (
                proposal ? (
                  <Button
                    type="primary"
                    icon={<CheckCircleOutlined />}
                    loading={busy === 'apply-day'}
                    onClick={() => void run('apply-day')}
                  >
                    Áp dụng lịch ngày {nextDay}
                  </Button>
                ) : (
                  <Button
                    type="primary"
                    icon={<ThunderboltOutlined />}
                    loading={busy === 'advance'}
                    disabled={!!busy}
                    onClick={() => void run('advance')}
                  >
                    {state.replanJobId ? `Kiểm tra trạng thái ngày ${nextDay}` : selected.length
                      ? `Tối ưu ngày ${nextDay} (${selected.length} đơn mới)` : current.daily_dispatch ? `Tối ưu ngày ${nextDay}` : `Giữ lịch sang ngày ${nextDay}`}
                  </Button>
                )
              ) : (
                <Tag color="default">Đã đến hết kỳ demo</Tag>
              )}
            </Space>
          </div>

          {closedThrough >= current.day && nextDay && (
            <div className="driver-demo__dispatch-bar">
              <div className="driver-demo__dispatch-summary">
                <h3>{isContinuation || current.catalog.length === 0 ? `Đơn chờ ngày ${nextDay}` : `Thêm đơn ngày ${nextDay}`}</h3>
                <p>
                  {stagedDemoCount > 0
                    ? `${(current.pending_order_ids?.length ?? 0) + stagedDemoCount} đơn chờ xếp, gồm ${stagedDemoCount} đơn demo mới.`
                    : liveDayTwo
                    ? `${current.pending_order_ids?.length ?? 0} đơn chờ xếp, gồm ${incoming.length} đơn mới đủ điều kiện sau khi bắt đầu tối ưu ngày 1.`
                    : isContinuation
                    ? `${current.pending_order_ids?.length ?? 0} đơn còn chờ từ đợt điều phối đã chọn.`
                    : current.daily_dispatch && current.catalog.length === 0
                    ? `${current.pending_order_ids?.length ?? 0} đơn đang chờ phân cho đợt ngày ${nextDay}.`
                    : current.daily_dispatch
                    ? `${current.pending_order_ids?.length ?? 0} đơn đang chờ phân. Bạn có thể thêm đơn mẫu cho đợt này.`
                    : `Mỗi mẫu tạo một đơn mới với mã riêng của ngày ${nextDay}.`}
                </p>
                {incoming.length > 0 && (
                  <details>
                    <summary>Đơn mới từ hệ thống ({incoming.length})</summary>
                    {incoming.map(order => <p key={order.id}>{order.code} · {order.destination} · {order.package_count} kiện</p>)}
                  </details>
                )}
                {proposal && (
                  <div className="driver-demo__proposal-note">
                    {proposal.daily_dispatch ? (
                      <>
                        <p>Đã có lịch cho {proposal.orders.length - (proposal.pending_order_ids?.length ?? 0)}/{proposal.orders.length} đơn. Còn {proposal.pending_order_ids?.length ?? 0} đơn chờ phân.</p>
                        {proposal.dispatch_status && <Alert type="warning" showIcon message={proposal.dispatch_status === 'TIMEOUT'
                          ? 'Hết thời gian tìm phương án cho đơn chờ. Phần chưa xếp được chuyển sang đợt sau.'
                          : 'Chưa xếp được thêm chuyến cho ca này. Đơn chưa xếp tiếp tục chờ điều phối.'} />}
                      </>
                    ) : (
                      <p>Ngày {proposal.day} có phương án giao đủ {proposal.orders.length} đơn của lượt.</p>
                    )}
                  </div>
                )}
              </div>
              {liveDayTwo && !proposal && (
                <Button icon={<ReloadOutlined />} loading={busy === 'refresh'} disabled={!!busy || !!state.replanJobId}
                  onClick={() => void run('refresh')}>Cập nhật đơn mới</Button>
              )}
              {demoNewOrders.length > 0 && (
                <Button icon={<PlusOutlined />} onClick={() => setDemoNewOrdersOpen(true)}>
                  Demo đơn mới
                </Button>
              )}
              {current.catalog.length > 0 && (
                <ul className="demo-order-list demo-order-list--inline">
                  {current.catalog.map(order => {
                    const staged = selected.includes(order.id);
                    const weightLabel = order.total_weight_kg && order.total_weight_kg > 15_000
                      ? ` · ${(order.total_weight_kg / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tấn (tách xe)`
                      : '';
                    return <li key={order.id} className={staged ? 'is-staged' : undefined}>
                      <span className="demo-order-list__item"><strong>{order.code}</strong><span>{order.destination}</span><small>{order.package_count} kiện{weightLabel}</small></span>
                      <Button size="small" type={staged ? 'default' : 'primary'} disabled={!!busy || (!!state.replanJobId && !proposal)} aria-label={`${staged ? 'Bỏ' : 'Thêm'} ${order.code}`} onClick={() => toggleOrder(order.id)}>
                        {staged ? 'Bỏ' : 'Thêm'}
                      </Button>
                    </li>;
                  })}
                </ul>
              )}
            </div>
          )}

          {demoNewOrders.length > 0 && (
            <Modal open={demoNewOrdersOpen} title="Demo đơn mới · Ngày 2"
              onCancel={() => setDemoNewOrdersOpen(false)} width={680}
              footer={[
                ...(demoNewOrderCount > 0 ? [
                  <Button key="remove" disabled={!canEditAddedOrders} onClick={() => stageDemoNewOrders(false)}>Bỏ đơn demo</Button>,
                ] : []),
                <Button key="add" type="primary" disabled={!canEditAddedOrders || demoNewOrderCount === demoNewOrders.length}
                  onClick={() => stageDemoNewOrders(true)}>
                  {demoNewOrderCount === demoNewOrders.length ? 'Đã thêm' : `Thêm ${demoNewOrders.length} đơn`}
                </Button>,
              ]}>
              <p>Thêm vào danh sách chờ để xếp cùng các đơn của ngày 2.</p>
              <ul className="demo-order-catalog" aria-label="Các đơn phát sinh mẫu">
                {demoNewOrders.map((order, orderIndex) => (
                  <li key={order.id}>
                    <details open={orderIndex === 0}>
                      <summary><strong>{order.code}</strong> · {order.package_count} kiện · {order.total_weight_kg?.toLocaleString('vi-VN')} kg</summary>
                      <p>Lấy tại {order.pickup} · Giao đến {order.destination}</p>
                      <ul>
                        {order.packages.map((pkg, index) => (
                          <li key={pkg.id}>
                            Kiện {index + 1} · {pkg.description} · {pkg.length_cm} × {pkg.width_cm} × {pkg.height_cm} cm · {pkg.weight_kg} kg
                          </li>
                        ))}
                      </ul>
                    </details>
                  </li>
                ))}
              </ul>
            </Modal>
          )}

            {compareDays && !isProposalCompare && <div className="demo-compare-picker">
              <label>Phiên bản trước <select value={compareDays.older} onChange={event => {
                setCompareDays({ older: Number(event.target.value), newer: compareDays.newer });
              }}>{dayOptions.filter(day => day.value < compareDays.newer).map(day => <option key={day.value} value={day.value}>{day.label}</option>)}</select></label>
              <label>Phiên bản sau <select value={compareDays.newer} onChange={event => {
                const day = Number(event.target.value);
                setCompareDays({ older: compareDays.older, newer: day });
                setViewDay(day);
              }}>{dayOptions.filter(day => day.value > compareDays.older).map(day => <option key={day.value} value={day.value}>{day.label}</option>)}</select></label>
            </div>}

            {busy === 'advance' && nextDay && (
              <div className="driver-demo__loading">
                <ScheduleDemoProgressCard
                  mode="replan"
                  day={nextDay}
                  status={replanJob?.status}
                  progress={replanJob?.progress}
                  fallbackStopMode={
                    input?.stop_mode ??
                    (input?.search_budget_sec && input.search_budget_sec > 0
                      ? 'FIXED_CEILING'
                      : 'CONVERGENCE')
                  }
                  fallbackSearchBudgetSec={input?.search_budget_sec}
                  fallbackMaxTimeSec={input?.max_time_sec}
                  onStopAndTakeBest={replanJob ? () => void stopReplan() : undefined}
                  isStopping={sendingReplanStop || replanJob?.status === 'STOP_REQUESTED'}
                  onCancel={replanJob ? () => void cancelReplan() : undefined}
                  isCanceling={sendingReplanCancel || replanJob?.status === 'CANCEL_REQUESTED' || replanJob?.status === 'CANCELLED'}
                />
              </div>
            )}

            {beforeResult && (
              <DriverScheduleDemoTimeline
                drivers={drivers}
                orders={orders}
                primaryPlan={beforeResult.plan}
                primaryDay={beforeResult.day}
                primaryLabel={beforeHeaderLabel}
                comparePlan={afterResult?.plan}
                compareDay={afterResult?.day}
                compareLabel={afterResult ? afterHeaderLabel : undefined}
                isPreview={isProposalCompare}
                focusDay={afterResult?.day ?? viewed.day}
                closedThrough={closedThrough}
                emphasizedOrderIds={emphasized}
                focusedOrderId={focusedOrderId}
                focusedOrderCode={focusedOrderId ? (orders.get(focusedOrderId)?.code ?? focusedOrderId) : null}
                onClearFocus={handleClearFocus}
                filterRequest={timelineFilterReq}
              />
          )}
        </section>

        {transferredSummary && activeInspectResult && (
          <div ref={transfersSectionRef}>
            <DriverScheduleTransferredOrders
              summary={transferredSummary}
              plan={activeInspectResult.plan}
              dayLabel={afterResult ? afterHeaderLabel : beforeHeaderLabel}
              focusedOrderId={focusedOrderId}
              onFocusOrder={handleFocusOrder}
              selectedWarehouseId={selectedHubId}
              onSelectWarehouse={setSelectedHubId}
            />
          </div>
        )}

        {fleetMapOpen && beforeResult && activeInspectResult && (
          <Modal
            open
            onCancel={() => setFleetMapOpen(false)}
            footer={null}
            width={1280}
            destroyOnHidden
            title="Bản đồ đội xe & Mô phỏng xếp dỡ 3D"
          >
            <ScheduleDemoSimulationPanel
              activeResult={activeInspectResult}
              beforeResult={compare && beforeResult && beforeResult.snapshot_id !== activeInspectResult.snapshot_id ? beforeResult : undefined}
              beforeLabel={beforeHeaderLabel}
              afterLabel={afterHeaderLabel}
              drivers={drivers}
              orders={orders}
            />
          </Modal>
        )}

        {compare && beforeResult && afterResult && <section className="demo-panel driver-demo__changes" aria-labelledby="driver-demo-changes">
          <div className="driver-demo__section-head"><div><h2 id="driver-demo-changes">Đơn mới và đơn đổi lịch</h2><p>Tài xế và giờ giao trong {beforeHeaderLabel.toLowerCase()} và {afterHeaderLabel.toLowerCase()}.</p></div></div>
          {changes.length ? <div className="demo-change-scroll" role="region" aria-label="So sánh theo đơn" tabIndex={0}>
            <table><thead><tr><th scope="col">Đơn hàng</th><th scope="col">{beforeHeaderLabel}</th><th scope="col">{afterHeaderLabel}</th><th scope="col">Thay đổi</th></tr></thead>
              <tbody>{changes.map(order => {
                const old = before.get(order.id);
                const next = after.get(order.id);
                return <tr key={order.id}>
                  <th scope="row"><strong>{order.code}</strong><small>{order.destination}</small></th>
                  <td>{old ? <>{showDriverNames(old)}<small>{shortTime(old.at)}</small></> : 'Đơn mới'}</td>
                  <td>{next ? <>{showDriverNames(next)}<small>{shortTime(next.at)}</small></> : 'Chưa xếp lịch'}</td>
                  <td><Tag color={!old ? 'green' : changedDriver(old, next) ? 'blue' : 'gold'} icon={!old ? <PlusOutlined /> : <ArrowRightOutlined />}>
                    {!old ? 'Thêm vào lịch' : changedDriver(old, next) ? 'Đổi tài xế' : 'Đổi lịch giao'}
                  </Tag></td>
                </tr>;
              })}</tbody>
            </table></div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Lịch các đơn giữ như trước" />}
        </section>}
      </>}
    </RootTag>
  );
}
