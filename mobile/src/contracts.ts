import { z } from "zod";
const nullableDate = z.string().datetime().nullable();
const assignment = z.object({
  id: z.string(),
  status: z.enum(["ASSIGNED", "ACCEPTED", "REJECTED"]),
  version: z.number().int().positive(),
  offeredAt: z.string().datetime(),
  respondedAt: nullableDate,
  rejectionReason: z.string().nullable(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  role: z.string(),
});
const trip = z.object({
  id: z.string(),
  tripNumber: z.string(),
  status: z.enum(["DISPATCHED", "IN_PROGRESS", "COMPLETED"]),
  version: z.number().int().positive(),
  plannedStartTime: z.string().datetime(),
  plannedEndTime: z.string().datetime(),
  vehicle: z.object({
    id: z.string(),
    plateNumber: z.string(),
    model: z.string(),
  }),
});
const endpoint = z
  .object({ id: z.string(), sequence: z.number(), address: z.string() })
  .nullable();
export const profileSchema = z.object({
  id: z.string(),
  fullName: z.string(),
  phone: z.string(),
  homeBranchId: z.string(),
  homeBranch: z.object({ id: z.string(), code: z.string(), name: z.string() }),
});
export const listSchema = z.object({
  data: z.array(
    assignment.extend({
      trip: trip.extend({ start: endpoint, end: endpoint }),
    }),
  ),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
});
const loadPlacementSchema = z.object({
  packageId: z.string(),
  xMm: z.number().int(),
  yMm: z.number().int(),
  zMm: z.number().int(),
  orientation: z.string(),
  effectiveLengthMm: z.number().int().positive(),
  effectiveWidthMm: z.number().int().positive(),
  effectiveHeightMm: z.number().int().positive(),
});
const loadPlanCargoBaySchema = z.object({
  lengthMm: z.number().int().positive(),
  widthMm: z.number().int().positive(),
  heightMm: z.number().int().positive(),
  doorPosition: z.string(),
});
export const loadPlanSchema = z.object({
  id: z.string(),
  revision: z.number().int().positive(),
  validatorVersion: z.string(),
  cargoBay: loadPlanCargoBaySchema.nullable(),
  steps: z.array(
    z.object({
      stepNumber: z.number().int().nonnegative(),
      operationType: z.string(),
      taskIds: z.array(z.string()),
      placements: z.array(loadPlacementSchema),
    }),
  ),
});
export const detailSchema = assignment.extend({
  trip: trip.extend({
    activeStopId: z.string().nullable().optional(),
    routeGeometry: z.string().nullable().optional(),
    loadPlan: loadPlanSchema.nullable().optional(),
    stops: z.array(
      z.object({
        id: z.string(),
        sequence: z.number(),
        stopType: z.string(),
        status: z.string().optional(),
        skipReason: z.string().nullable().optional(),
        hubLocationId: z.string().nullable().optional(),
        hubLocation: z
          .object({
            id: z.string(),
            code: z.string(),
            name: z.string(),
            address: z.string(),
          })
          .nullable()
          .optional(),
        address: z.string(),
        latitude: z.number(),
        longitude: z.number(),
        contactName: z.string().nullable(),
        contactPhone: z.string().nullable(),
        plannedArrivalTime: nullableDate,
        plannedDepartureTime: nullableDate,
        tasks: z.array(
          z.object({
            id: z.string(),
            action: z.enum(["LOAD", "UNLOAD"]),
            plannedQuantity: z.number(),
            actualQuantity: z.number().nullable().optional(),
            retainedOnVehicle: z.boolean().default(false),
            allocationId: z.string().nullable(),
            description: z.string().nullable(),
            order: z
              .object({ id: z.string(), orderNumber: z.string() })
              .nullable(),
            package: z
              .object({
                id: z.string(),
                packageCode: z.string(),
                status: z.string().optional(),
                custodyLocationId: z.string().nullable().optional(),
                deliveryAttemptCount: z.number().int().optional(),
                lengthMm: z.number().nullable(),
                widthMm: z.number().nullable(),
                heightMm: z.number().nullable(),
                weightG: z.string().nullable(),
              })
              .nullable(),
            windowStart: nullableDate,
            windowEnd: nullableDate,
            windowBasis: z.string().nullable(),
          }),
        ),
      }),
    ),
  }),
});
export const loginSchema = z.object({
  accessToken: z.string().min(1),
  expiresAt: z.string().datetime(),
});
export const responseSchema = z.object({
  id: z.string(),
  status: z.enum(["ACCEPTED", "REJECTED"]),
  version: z.number(),
  tripId: z.string(),
  tripVersion: z.number(),
  respondedAt: z.string().datetime(),
});

export const startStopResponseSchema = z.object({
  stopId: z.string(),
  tripVersion: z.number().int(),
});

export const taskConfirmResponseSchema = z.object({
  taskId: z.string(),
  packageId: z.string(),
  packageStatus: z.string(),
  tripId: z.string(),
  tripStatus: z.string(),
  tripVersion: z.number().int(),
  tripCompleted: z.boolean().optional(),
  assignmentVersion: z.number().int(),
});

export const deliveryFailureResponseSchema = z.object({
  attemptId: z.string(),
  tripVersion: z.number().int(),
  failureCategory: z.string().optional(),
  requestedRedeliveryAt: nullableDate.optional(),
  continuation: z
    .object({
      returnWarehouseId: z.string().nullable(),
      returnWarehouseName: z.string().nullable(),
      keptDeliveryStopIds: z.array(z.string()),
      returnToHubStopIds: z.array(z.string()),
      detachedOrderIds: z.array(z.string()),
      usedExactPlacements: z.boolean(),
    })
    .optional(),
});

export const returnToHubResponseSchema = z.object({
  stopId: z.string(),
  warehouse: z.object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    address: z.string(),
  }),
  returnedPackageIds: z.array(z.string()),
  returnedPackageCount: z.number().int(),
  tripId: z.string(),
  tripStatus: z.string(),
  tripVersion: z.number().int(),
  tripCompleted: z.boolean(),
});
export type Profile = z.infer<typeof profileSchema>;
export type AssignmentList = z.infer<typeof listSchema>;
export type AssignmentDetail = z.infer<typeof detailSchema>;
