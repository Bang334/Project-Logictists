import { useEffect, useState } from 'react';

export function useProgressClock(active = true) {
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    // Sample within each second so interval jitter does not skip a displayed integer.
    const timer = window.setInterval(() => setNowMs(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [active]);
  return nowMs;
}

export function useEarlyStopClock(
  reportedSec: number | undefined,
  nowMs: number,
  running: boolean,
  solverElapsedSec?: number,
) {
  const [sample, setSample] = useState(() => ({
    reportedSec,
    solverElapsedSec,
    running,
    startedAtMs: nowMs - (reportedSec ?? 0) * 1000,
  }));

  let { startedAtMs } = sample;
  if (reportedSec !== sample.reportedSec || running !== sample.running
    || solverElapsedSec !== sample.solverElapsedSec) {
    // An improvement can happen between samples even when the next reported count is higher.
    const solverReset = solverElapsedSec != null && sample.solverElapsedSec != null
      && reportedSec != null && sample.reportedSec != null
      && solverElapsedSec - reportedSec > sample.solverElapsedSec - sample.reportedSec + 1;
    if (!running || !sample.running || sample.reportedSec == null
      || reportedSec == null || reportedSec < sample.reportedSec || solverReset) {
      startedAtMs = nowMs - (reportedSec ?? 0) * 1000;
    }
    setSample({ reportedSec, solverElapsedSec, running, startedAtMs });
  }

  return {
    startedAtMs,
    elapsedSec: running ? Math.max(0, (nowMs - startedAtMs) / 1000) : (reportedSec ?? 0),
  };
}
