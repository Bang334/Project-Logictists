export function qaAllowsEarlyDeparture(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TMS_QA_ALLOW_EARLY_DEPARTURE !== 'true' || !env.DATABASE_URL) return false;
  try {
    const target = new URL(env.DATABASE_URL);
    return target.protocol === 'postgresql:' && target.hostname === 'demo-db' && target.pathname === '/tms_thesis_demo';
  } catch {
    return false;
  }
}
