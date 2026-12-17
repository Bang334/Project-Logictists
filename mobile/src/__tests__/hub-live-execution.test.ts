import { createDriverHubAdapter, type LiveExecution } from "../features/hub-live/driver-adapter";
import type { HubSession, HubTransport } from "../features/hub-live/transport";

const session = { user: { id: "owner", role: "DRIVER" } } as HubSession;
const startedAt = "2026-12-08T10:00:00.000Z";
const execution: LiveExecution = { id: "e", tripId: "trip", assignmentId: "a", tripVersion: 1,
  startedAt, expiresAt: "2026-12-08T10:05:00.000Z" };

it("checks that Explicit Start receipt was issued for the current trip and assignment", async () => {
  const command = jest.fn().mockResolvedValueOnce({ commandId: "c", execution })
    .mockResolvedValueOnce({ commandId: "c", execution: { ...execution, assignmentId: "other" } });
  const api = createDriverHubAdapter({ command } as unknown as HubTransport);
  await expect(api.explicitStart(session, "trip", "a", 1, 2, "original-key")).resolves.toEqual(execution);
  expect(command.mock.calls[0][1]).toMatchObject({ key: "original-key",
    path: "/hub/driver/assignments/trip/a/explicit-start", body: JSON.stringify({ expectedTripVersion: 1, expectedAssignmentVersion: 2 }) });
  await expect(api.explicitStart(session, "trip", "a", 1, 2, "original-key")).rejects.toThrow("WRONG_EXECUTION_SCOPE");
});

it("accepts only complete GPS acknowledgements for the same execution and persisted sequences", async () => {
  const ack = { sequence: "42", receivedAt: startedAt, outcome: "DUPLICATE" };
  const command = jest.fn().mockResolvedValueOnce({ executionId: "e", samples: [ack] })
    .mockResolvedValueOnce({ executionId: "e", samples: [{ ...ack, sequence: "9" }] })
    .mockResolvedValueOnce({ executionId: "other", samples: [ack] });
  const api = createDriverHubAdapter({ command } as unknown as HubTransport);
  const rows = [{ sequence: "42" }];
  await expect(api.uploadGps(session, execution, rows, "key")).resolves.toEqual([{ sequence: "42", receivedAt: startedAt }]);
  await expect(api.uploadGps(session, execution, rows, "key")).rejects.toThrow("BAD_GPS_RECEIPT");
  await expect(api.uploadGps(session, execution, rows, "key")).rejects.toThrow("WRONG_EXECUTION_SCOPE");
});

it("matches reordered duplicate and stored receipts per sequence and rejects duplicate input", async () => {
  const samples = [{sequence:"22",outcome:"DUPLICATE",receivedAt:startedAt},
    {sequence:"21",outcome:"STORED",receivedAt:startedAt}];
  const command = jest.fn().mockResolvedValue({executionId:execution.id,samples});
  const api = createDriverHubAdapter({command} as unknown as HubTransport);
  await expect(api.uploadGps(session,execution,[{sequence:"21"},{sequence:"22"}],"key"))
    .resolves.toEqual(samples.map(({sequence,receivedAt})=>({sequence,receivedAt})));
  await expect(api.uploadGps(session,execution,[{sequence:"22"},{sequence:"22"}],"key")).rejects.toThrow("BAD_GPS_RECEIPT");
});
