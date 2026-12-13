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
    async submit(session: HubSession, customerId: string, id: string, version: number, key: string) {
      requireCustomer(session);
      const result = order(await transport.command(session, { method: "POST", path: path(id) + "/submit",
        body: JSON.stringify({ version }), key }), customerId);
      ensure(result.id === id && result.version === version + 1, "UNCONFIRMED_ORDER_MUTATION");
      return result;
    },
    async confirmService(session: HubSession, customerId: string, id: string, version: number, acceptedProtectionFeeVnd: number, key: string) {
      requireCustomer(session);
      const result = order(await transport.command(session, { method: "POST", path: path(id) + "/confirm-service",
        body: JSON.stringify({ version, acceptedProtectionFeeVnd }), key }), customerId);
      ensure(result.id === id && result.version === version + 1, "UNCONFIRMED_ORDER_MUTATION");
      return result;
    },
  };
}
