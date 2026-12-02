const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
require('ts-node').register({
  transpileOnly: true,
  project: path.resolve(__dirname, '../tsconfig.json'),
});
const { PrismaClient } = require('@prisma/client');
const { MapboxService } = require('../src/mapbox/mapbox.service');

const prisma = new PrismaClient();

function recoverUniqueCoordinates(payload) {
  const indexes = payload.matrix_node_indexes;
  const expectedCount =
    payload.matrixSummary?.uniqueCoordinateCount ??
    (Array.isArray(indexes) && indexes.length > 0 ? Math.max(...indexes) + 1 : 0);

  if (!Array.isArray(indexes) || indexes.length === 0 || expectedCount <= 0) {
    throw new Error('Snapshot missing matrix_node_indexes; cannot recover compact coordinates');
  }

  const coordsByIdx = new Map();
  const vehicles = payload.vehicles || [];
  const orders = payload.orders || [];
  const relayHubs = payload.relay_hubs || [];

  for (let i = 0; i < vehicles.length; i++) {
    const dep = vehicles[i]?.depot;
    if (dep && indexes[i] !== undefined) {
      coordsByIdx.set(indexes[i], [dep.longitude, dep.latitude]);
    }
  }
  const nv = vehicles.length;
  for (let i = 0; i < orders.length; i++) {
    const pLoc = orders[i]?.pickup_location;
    const dLoc = orders[i]?.delivery_location;
    if (pLoc && indexes[nv + 2 * i] !== undefined) {
      coordsByIdx.set(indexes[nv + 2 * i], [pLoc.longitude, pLoc.latitude]);
    }
    if (dLoc && indexes[nv + 2 * i + 1] !== undefined) {
      coordsByIdx.set(indexes[nv + 2 * i + 1], [dLoc.longitude, dLoc.latitude]);
    }
  }
  for (const hub of relayHubs) {
    const mIdx = hub?.matrix_index;
    if (mIdx !== undefined && indexes[mIdx] !== undefined) {
      coordsByIdx.set(indexes[mIdx], [hub.longitude, hub.latitude]);
    }
  }
  for (const veh of vehicles) {
    const endDep = veh?.end_depot;
    if (!endDep) continue;
    // Any unmapped index belonging to end_depot is matched by coordinate key if absent
    for (let k = 0; k < expectedCount; k++) {
      if (!coordsByIdx.has(k)) {
        // Check if already mapped elsewhere
      }
    }
  }

  const coordinates = [];
  for (let k = 0; k < expectedCount; k++) {
    const coord = coordsByIdx.get(k);
    if (!coord) {
      throw new Error(`Missing coordinate mapping for compact index ${k}`);
    }
    coordinates.push(coord);
  }
  return coordinates;
}

async function main() {
  const argJobIdx = process.argv.indexOf('--job');
  const explicitJobId = argJobIdx >= 0 ? process.argv[argJobIdx + 1] : null;
  const outName = explicitJobId ? `deploy_${explicitJobId.slice(0, 8)}_orders.json` : 'deploy_267_orders.json';
  const outPath = path.resolve(
    __dirname,
    `../../optimizer/benchmarks/cases/${outName}`,
  );

  let payload;
  let targetJobId = explicitJobId || '541aeaff-68a6-481b-8659-2c74eb4e2faa';

  if (fs.existsSync(outPath) && !explicitJobId) {
    console.log('1) Reading existing downloaded payload & fetching deployed comparison results...');
    payload = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    if (payload.job_id) targetJobId = payload.job_id;
  } else if (explicitJobId) {
    console.log(`1) Downloading explicit job ${explicitJobId} from DB...`);
    const job = await prisma.optimizationJob.findUnique({
      where: { id: explicitJobId },
      select: { id: true, requestSnapshot: true },
    });
    payload = job?.requestSnapshot?.optimizerPayload;
  } else {
    console.log('1) Querying latest 267-order job from DB...');
    const metaRows = await prisma.$queryRawUnsafe(`
      SELECT id, status, "createdAt",
        COALESCE(jsonb_array_length("requestSnapshot"->'optimizerPayload'->'orders'), 0) AS order_count,
        COALESCE(jsonb_array_length("requestSnapshot"->'optimizerPayload'->'relay_hubs'), 0) AS hub_count
      FROM "optimization_jobs"
      ORDER BY "createdAt" DESC
      LIMIT 30
    `);
    const match = metaRows.find((r) => Number(r.order_count || 0) === 267) || metaRows[0];
    if (!match) throw new Error('No optimization job found');
    targetJobId = match.id;
    const job = await prisma.optimizationJob.findUnique({
      where: { id: targetJobId },
      select: { id: true, requestSnapshot: true },
    });
    payload = job?.requestSnapshot?.optimizerPayload;
  }

  console.log('2) Fetching stored results on DB for relay ON vs relay OFF 267-order jobs...');
  const deployedResults = await prisma.optimizationResult.findMany({
    where: {
      optimizationJobId: {
        in: [targetJobId, 'f64aefbc-ff67-4f00-b593-52ef00e07af6', '50444b2b-700b-4ce8-8471-5ea1429757a8'],
      },
    },
    orderBy: [{ optimizationJobId: 'asc' }, { candidateNumber: 'asc' }],
    select: {
      optimizationJobId: true,
      candidateNumber: true,
      feasibilityStatus: true,
      objectiveBreakdown: true,
      diagnostics: true,
      resultSnapshot: true,
    },
  });

  for (const row of deployedResults) {
    const snap = row.resultSnapshot || {};
    const inner = snap.result || snap;
    console.log(
      '   [DB result]',
      JSON.stringify({
        jobId: row.optimizationJobId,
        candidate: row.candidateNumber,
        strategy: snap.search_strategy ?? null,
        status: inner.status ?? row.feasibilityStatus,
        score: snap.solver_objective ?? inner.planning_objective?.selection_score_vnd ?? null,
        totalCost: inner.total_cost_vnd ?? null,
        routes: Array.isArray(inner.routes) ? inner.routes.length : null,
        unassigned: Array.isArray(inner.unassigned_orders) ? inner.unassigned_orders.length : null,
        relays: Array.isArray(inner.relay_transfers) ? inner.relay_transfers.length : 0,
        objective: row.objectiveBreakdown,
      }),
    );
  }

  if (!Array.isArray(payload.distance_matrix_meters) || !Array.isArray(payload.duration_matrix_seconds)) {
    const coords = recoverUniqueCoordinates(payload);
    console.log(`3) Building real road matrix for ${coords.length} unique coordinates...`);
    let matrix;
    try {
      const mapbox = new MapboxService();
      console.log('   Routing provider:', mapbox.routingSource);
      matrix = await mapbox.getRoadMatrix(coords);
    } catch (err) {
      if (process.env.VALHALLA_URL && process.env.MAPBOX_ACCESS_TOKEN) {
        console.log('   Valhalla unavailable, falling back to Mapbox Matrix API...');
        delete process.env.VALHALLA_URL;
        const mapboxFallback = new MapboxService();
        console.log('   Routing provider:', mapboxFallback.routingSource);
        matrix = await mapboxFallback.getRoadMatrix(coords);
      } else {
        throw err;
      }
    }
    payload.distance_matrix_meters = matrix.distancesMeters;
    payload.duration_matrix_seconds = matrix.durationsSeconds;
  }

  delete payload.matrixSummary;
  fs.writeFileSync(outPath, JSON.stringify(payload), 'utf8');
  console.log(
    `4) Ready: ${outPath} (orders=${payload.orders.length}, vehicles=${payload.vehicles.length}, hubs=${(payload.relay_hubs || []).length}, matrix=${payload.distance_matrix_meters.length}x${payload.distance_matrix_meters[0].length})`,
  );
}

main()
  .catch((err) => {
    console.error(err?.stack || err?.message || String(err));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
