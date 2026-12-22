import { detailSchema, listSchema } from "../contracts";
import { assignmentCard, assignmentOnDay, assignmentOverview, assignmentStatusLabel, driverDay, stopStatusLabel, stopTypeLabel, tripStatusLabel } from "../driver-readonly/model";
import { detail, list } from "./fixtures";

test("keeps assignment, trip, stop, task, package, vehicle and order identities separate", () => {
  const source = detail.trip.stops[0];
  const firstTask = source.tasks[0];
  const parsed = detailSchema.parse({
    ...detail,
    trip: {
      ...detail.trip,
      stops: [{
        ...source,
        status: "COMPLETED",
        tasks: [
          firstTask,
          { ...firstTask, id: "task-b", package: { ...firstTask.package, id: "parcel-b" } },
          {
            ...firstTask, id: "task-c",
            package: { ...firstTask.package, id: "parcel-c" },
            order: { id: "order-c", orderNumber: "ORDER-C" },
          },
        ],
      }],
    },
  });
  const view = assignmentOverview(parsed);
  expect(view).toMatchObject({ assignmentId: "a", tripId: "trip-a", completedStopCount: 1, vehicle: { id: "vehicle" } });
  expect(view.stops[0].stopId).toBe("s1");
  expect(view.stops[0].tasks.map(({ taskId, packageId, orderId }) => [taskId, packageId, orderId])).toEqual([
    ["task", "parcel", "order"],
    ["task-b", "parcel-b", "order"],
    ["task-c", "parcel-c", "order-c"],
  ]);
});

test("omitted stop status stays unknown rather than inferred from task quantity", () => {
  const view = assignmentOverview(detailSchema.parse(detail));
  expect(view.completedStopCount).toBe(0);
  expect(view.unknownStopCount).toBe(1);
  expect(view.stops[0].tasks[0].actualQuantity).toBeUndefined();
});

test("overnight assignments appear on both local days with an exclusive end boundary", () => {
  const item = assignmentCard(listSchema.parse(list).data[0]);
  const overnight = { ...item, startTime: "2030-01-14T16:00:00Z", endTime: "2030-01-14T21:00:00Z" };
  expect(driverDay(new Date("2030-01-14T17:00:00Z"))).toBe("2030-01-15");
  expect(assignmentOnDay(overnight, "2030-01-14")).toBe(true);
  expect(assignmentOnDay(overnight, "2030-01-15")).toBe(true);
  expect(assignmentOnDay({ ...overnight, endTime: "2030-01-14T17:00:00Z" }, "2030-01-15")).toBe(false);
  expect(assignmentOnDay(overnight, "2030-01-16")).toBe(false);
});

test("localizes recognized wire values and uses neutral labels for unknown ones", () => {
  expect(assignmentStatusLabel("ACCEPTED")).toBe("Đã phân công");
  expect(assignmentStatusLabel("ASSIGNED")).toBe("Chưa có hiệu lực");
  expect(tripStatusLabel("IN_PROGRESS")).toBe("Đang thực hiện");
  expect(stopTypeLabel("PICKUP")).toBe("Nhận hàng");
  expect(stopTypeLabel("DELIVERY")).toBe("Giao hàng");
  expect(stopStatusLabel("COMPLETED")).toBe("Hoàn thành");
  expect(stopStatusLabel("PENDING")).toBe("Chờ thực hiện");
  expect(stopStatusLabel("SKIPPED")).toBe("Đã bỏ qua");
  expect(stopStatusLabel("UNRECOGNIZED")).toBe("Chưa rõ trạng thái");
  expect(stopStatusLabel()).toBe("Chưa rõ trạng thái");
  expect(stopTypeLabel("UNRECOGNIZED")).toBe("Điểm dừng");
});
