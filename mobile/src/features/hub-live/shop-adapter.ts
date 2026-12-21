import type { IntakeCommand } from "./shop-intake";
import type { HubSession, HubTransport } from "./transport";
import { directedRoute, hub, order, orderBody, orderPage, tracking } from "./shop";
import { ensure, integer, page } from "./checks";

export function createShopHubAdapter(transport: HubTransport) {
  function requireCustomer(session: HubSession) {
    ensure(session.user.role === "CUSTOMER", "WRONG_SHOP_SCOPE");
  }
  const path = (id: string) => "/hub/orders/" + encodeURIComponent(id);
  const query = (pageNumber: number, pageSize: number) =>
    "?page=" + integer(pageNumber, 1, 100000) + "&pageSize=" + integer(pageSize, 1, 100);
  return {
    catalog(session: HubSession, pageNumber = 1, pageSize = 25) {
      requireCustomer(session);
      return transport.get(session, "/warehouses/network" + query(pageNumber, pageSize)).then(data => page(data, hub));
    },
    routes(session: HubSession, observedAt: string, pageNumber = 1, pageSize = 25) {
      requireCustomer(session);
      return transport.get(session, "/warehouses/service-routes" + query(pageNumber, pageSize))
        .then(data => page(data, value => directedRoute(value, observedAt)));
    },
    async create(session: HubSession, customerId: string, draft: Parameters<typeof orderBody>[0], key: string) {
      requireCustomer(session);
      ensure(customerId === draft.customerId, "WRONG_ORDER_SCOPE");
      return order(await transport.command(session, { method: "POST", path: "/hub/orders", key, body: JSON.stringify(orderBody(draft)) }), customerId);
    },
    async list(session: HubSession, customerId: string, pageNumber = 1, pageSize = 25,
      filter?: { search?: string; status?: "IN_TRANSIT" | "COMPLETED" }) {
      requireCustomer(session);
      const url = "/hub/orders" + query(pageNumber, pageSize) + "&customerId=" + encodeURIComponent(customerId) +
        (filter?.search ? "&search=" + encodeURIComponent(filter.search) : "") +
        (filter?.status ? "&status=" + filter.status : "");
      const result = orderPage(await transport.get(session, url), customerId);
      ensure(result.page === pageNumber && result.pageSize === pageSize, "WRONG_ORDER_PAGE");
      return result;
    },
    async detail(session: HubSession, customerId: string, id: string) {
      requireCustomer(session);
      const result = order(await transport.get(session, path(id)), customerId);
      ensure(result.id === id, "WRONG_ORDER_SCOPE");
      return result;
    },
    async tracking(session: HubSession, customerId: string, id: string) {
      requireCustomer(session);
      return tracking(await transport.get(session, path(id) + "/tracking"), { id, customerId }, customerId);
    },
    async patch(session: HubSession, original: ReturnType<typeof order>, draft: Parameters<typeof orderBody>[0],
      lineIds: string[], key: string) {
      requireCustomer(session);
      ensure(original.customerId === draft.customerId && original.status === "DRAFT" &&
        original.review === "NEEDS_INFORMATION", "WRONG_ORDER_SCOPE");
      const data = orderBody(draft, original.version);
      const items: (typeof data.items[number] & { id?: string; sku?: string })[] = [];
      data.items.forEach((item, i) => {
        const previous = original.items.find(row => row.packages.some(pkg => pkg.id === lineIds[i]));
        if (!previous) { items.push(item); return; }
        const first = previous.packages.find(pkg => pkg.id === lineIds[i])!;
        const group = previous.packages.filter(p => p.lengthMm === first.lengthMm && p.widthMm === first.widthMm &&
          p.heightMm === first.heightMm && p.weightG === first.weightG);
        const packages = item.packages.map((pkg, j) => ({ ...(group[j] ?? first).options, ...pkg, id: group[j]?.id }));
        const same = items.find(row => row.id === previous.id);
        if (same) {
          ensure(same.description === item.description && same.packageType === item.packageType, "INCONSISTENT_LINE");
          same.packages.push(...packages);
        } else items.push({ ...item, id: previous.id, sku: previous.sku, packages });
      });
      const result = order(await transport.command(session, { method: "PATCH", path: path(original.id), key,
        body: JSON.stringify({ ...data, items }) }), original.customerId);
      ensure(result.id === original.id && result.orderNumber === original.orderNumber && result.version === original.version + 1 &&
        result.status === "DRAFT" && result.review === null, "UNCONFIRMED_ORDER_MUTATION");
      return result;
    },
    async submit(session: HubSession, customerId: string, id: string, version: number, key: string) {
      requireCustomer(session);
      const result = order(await transport.command(session, { method: "POST", path: path(id) + "/submit",
        body: JSON.stringify({ version }), key }), customerId);
      ensure(result.id === id && result.version === version + 1, "UNCONFIRMED_ORDER_MUTATION");
      return result;
    },
    async decideIntake(session: HubSession, customerId: string, id: string, input: IntakeCommand, key: string) {
      requireCustomer(session);
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const data = await Promise.race([
          transport.command(session, { method: "POST", path: path(id) + "/intake/decision",
            body: JSON.stringify(input), key }, controller.signal),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new Error("INTAKE_TIMEOUT")); }, 15000);
          }),
        ]);
        const result = order(data, customerId);
        const expected = { ACCEPT: "ACCEPTED", ACCEPT_REMAINING: "ACCEPTED", CANCEL: "CANCELLED", SUPPLEMENT: "AWAITING_SUPPLEMENT" };
        ensure(result.id === id && result.version === input.version + 1 &&
          result.status === (input.decision === "CANCEL" ? "CANCELLED" : "CONFIRMED") &&
          result.intake?.state === expected[input.decision] &&
          (input.decision !== "ACCEPT" || result.intake.amount === input.acceptedAmountVnd), "UNCONFIRMED_ORDER_MUTATION");
        return result;
      } finally { clearTimeout(timer); }
    },
    async cancelDraft(session: HubSession, customerId:string, id:string, version:number, reason:string, key:string) {
      requireCustomer(session);
      const result = order(await transport.command(session, {method:"POST",path:path(id)+"/cancel",
        body:JSON.stringify({version, reason}),key}), customerId);
      ensure(result.id === id && result.version > version && result.status === "CANCELLED", "UNCONFIRMED_ORDER_MUTATION");
      return result;
    },
    async confirmService(session: HubSession, customerId: string, id: string, version: number, acceptedProtectionFeeVnd: number, key: string, estimate?: number | null) {
      requireCustomer(session);
      const result = order(await transport.command(session, { method: "POST", path: path(id) + "/confirm-service",
        body: JSON.stringify({ version, acceptedProtectionFeeVnd, acceptedEstimatedAmountVnd: estimate ?? undefined }), key }), customerId);
      ensure(result.id === id && result.version === version + 1, "UNCONFIRMED_ORDER_MUTATION");
      return result;
    },
  };
}
