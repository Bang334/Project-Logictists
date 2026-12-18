import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState,
  type ComponentProps, type ReactNode } from "react";
import { LiveGps, useGpsRuntime } from "../hub-live/live-gps";
import type { AssignmentList } from "../../contracts";
import type { HubSession } from "../hub-live/transport";

type Props = ComponentProps<typeof LiveGps>;
type Panel = { props: Props; render(view: ReactNode): void };
type Binding = { props: Props; panel?: Panel };
type Stop = (session: HubSession, tripId: string) => void;
const Owner = createContext<{ attach(panel: Panel): () => void; stop: Stop } | null>(null);
export const useStopDriverGps = () => useContext(Owner)?.stop;

// A route subscribes to the controls. Only the authenticated root owns the effects.
export function DriverGpsProvider({ session, children, assignments, denied }: { session?: HubSession; children: ReactNode;
  assignments?: AssignmentList["data"]; denied?: boolean }) {
  const [binding, bind] = useState<Binding>();
  const owner = useMemo(() => ({
    attach(panel: Panel) {
      const props = panel.props;
      if (!session || props.session !== session || !props.isCurrent(session)) return () => {};
      bind({ props, panel });
      return () => bind(old => old?.panel === panel ? { props: old.props } : old);
    },
    stop(auth: HubSession, tripId: string) {
      bind(old => old?.props.session === auth && old.props.execution.tripId === tripId ? undefined : old);
    },
  }), [session]);
  const match = binding && assignments?.find(row =>
    row.trip.id === binding.props.execution.tripId && row.id === binding.props.execution.assignmentId);
  const invalid = binding && (binding.props.session !== session || denied ||
    (assignments && (!match || (match.version >= binding.props.assignmentVersion &&
      (match.status !== "ACCEPTED" || ("actualEndTime" in match && match.actualEndTime) ||
        !["DISPATCHED", "IN_PROGRESS"].includes(match.trip.status))))));
  if (invalid) bind(undefined);
  return <Owner.Provider value={owner}>
    {children}
    {binding && binding.props.session === session &&
      <Runtime key={binding.props.execution.id} binding={binding} />}
  </Owner.Provider>;
}

function Runtime({ binding }: { binding: Binding }) {
  const { panel, props } = binding;
  const [renewed, setRenewed] = useState<Props["execution"]>();
  const [expired, setExpired] = useState(false);
  const refreshed = useRef(false);
  const expire = useCallback(() => setExpired(true), []);
  const execution = renewed && Date.parse(renewed.expiresAt) > Date.parse(props.execution.expiresAt)
    ? renewed : props.execution;
  const view = useGpsRuntime({ ...props, execution, visible: !!panel, onRenew: setRenewed, onExpired: expire });
  useLayoutEffect(() => {
    if (!panel) return;
    if (expired) {
      if (!refreshed.current) {
        refreshed.current = true;
        panel.props.onExpired();
      }
    } else if (execution !== props.execution) panel.props.onRenew(execution);
  }, [execution, expired, panel, props.execution]);
  useLayoutEffect(() => { panel?.render(expired ? null : view); }, [panel, expired, view]);
  return null;
}

export function DriverGpsPanel(props: Props) {
  const owner = useContext(Owner);
  const [view, render] = useState<ReactNode>();
  const { api, authority, session, execution, assignmentVersion, isCurrent, onError, onExpired, onRenew,
    legStart, serverGap, summaryOnly, canControl, allowBackground, visible = true } = props;
  useLayoutEffect(() => {
    if (!owner || !visible) return;
    return owner.attach({ render, props: { api, authority, session, execution, assignmentVersion, isCurrent,
      onError, onExpired, onRenew, legStart, serverGap, summaryOnly, canControl, allowBackground, visible } });
  }, [owner, api, authority, session, execution, assignmentVersion, isCurrent, onError, onExpired, onRenew,
    legStart, serverGap, summaryOnly, canControl, allowBackground, visible]);
  if (!owner) return <LiveGps {...props} />;
  return visible ? view : null;
}
