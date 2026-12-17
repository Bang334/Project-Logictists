import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createHubTransport, HubHttpError } from "../features/hub-live/transport";
import { CredentialsForm, validateCredentials } from "../features/shop/credentials-form";
import { ShopLoginScreen } from "../features/shop/shop-screens";
import { ShopFixtureProvider } from "../features/shop/shop-session";
import { createShopProductRepository } from "../features/shop/product-repository";

jest.mock("expo-router", () => ({
  useRouter: () => ({}),
  useFocusEffect: (fn: () => void) => jest.requireActual("react").useEffect(fn, [fn]),
}));
jest.mock("expo-crypto", () => { let i = 0; return { randomUUID: () => "register-test-key-" + ++i }; });

const password = " 1234567890 ";
const dto = { username: "shop_test", fullName: "Đỗ Ánh", phone: "+84900000000", password };
const fields = { ...dto, current: "", confirm: password };
const url = "http://127.0.0.1:4018";
function response(status: number, body: object) {
  return { status, ok: status < 400, json: async () => body };
}
it("mirrors character, byte and Vietnamese input rules without stripping secrets", () => {
  expect(validateCredentials(fields, false)).toEqual({});
  expect(validateCredentials({ ...fields, username: "_abc", phone: "0000000000", fullName: "a\nb", confirm: password.trim() }, false))
    .toMatchObject({ username: expect.any(String), phone: expect.any(String), fullName: expect.any(String), confirm: expect.any(String) });
  for (const value of ["á".repeat(37), "á".repeat(11), " ".repeat(12)]) {
    expect(validateCredentials({ ...fields, password: value }, false).password).toBeTruthy();
  }
  expect(validateCredentials({ ...fields, current: "old", password: "á".repeat(6), confirm: "á".repeat(6) }, true)).toEqual({});
});
it("whitelists the body, omits Authorization and requires an explicit 201 with the same username", async () => {
  const request = jest.fn().mockResolvedValueOnce(response(201, { username: dto.username, loginRequired: true }))
    .mockResolvedValueOnce(response(200, { username: dto.username, loginRequired: true }))
    .mockResolvedValueOnce(response(201, { username: "other", loginRequired: true }));
  const t = createHubTransport(url, request);
  const extra = { ...fields, role: "ADMIN", branchId: "bad" };
  await t.registerShop(extra, "key");
  const [path, wire] = request.mock.calls[0];
  expect(path).toBe(url + "/auth/register/customer");
  expect(JSON.parse(wire.body)).toEqual(dto);
  expect(wire.headers.Authorization).toBeUndefined();
  expect(wire.headers["Idempotency-Key"]).toBe("key");
  await expect(t.registerShop(dto, "key")).rejects.toBeDefined();
  await expect(t.registerShop(dto, "key")).rejects.toBeDefined();
});
it("changes only the signed-in customer's password", async () => {
  const request = jest.fn().mockResolvedValue(response(200, { changed: true, loginRequired: true }));
  const t = createHubTransport(url, request);
  const auth = { user: { id: "u", role: "CUSTOMER", grants: [] }, accessToken: "test", expiresAt: new Date(Date.now()+60000).toISOString() };
  await t.changeShopPassword(auth, "old", password);
  expect(request.mock.calls[0][1].headers.Authorization).toBe("Bearer test");
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ currentPassword: "old", newPassword: password });
  await expect(t.changeShopPassword({ ...auth, user: { ...auth.user, role: "DRIVER" } }, "old", password)).rejects.toBeDefined();
  expect(request).toHaveBeenCalledTimes(1);
});
const enter = (label: string, value: string) => fireEvent.changeText(screen.getByLabelText(label), value);
function fill() {
  enter("Họ và tên", " Đỗ Ánh ");
  enter("Số điện thoại", dto.phone);
  enter("Tên đăng nhập", " shop_test ");
  enter("Mật khẩu", password);
  enter("Xác nhận mật khẩu", password);
}
const submit = () => fireEvent.press(screen.getByLabelText("Tạo tài khoản"));
it("blocks mismatch and double presses, preserves key on response loss and rotates on edit", async () => {
  const repo = createShopProductRepository(createHubTransport(url, jest.fn()));
  let reject!: (e: Error) => void;
  const send = jest.fn().mockImplementationOnce(() => new Promise((_, r) => { reject = r; }))
    .mockRejectedValueOnce(new HubHttpError(409, "USERNAME_EXISTS")).mockResolvedValueOnce(undefined);
  const done = jest.fn();
  render(<ShopFixtureProvider repository={{ ...repo, registerShop: send, restore: undefined }}>
    <CredentialsForm onBack={jest.fn()} onRegistered={done} />
  </ShopFixtureProvider>);
  fill();
  enter("Xác nhận mật khẩu", "oops");
  submit();
  expect(send).not.toHaveBeenCalled();
  enter("Xác nhận mật khẩu", password);
  const button = screen.getByLabelText("Tạo tài khoản");
  act(() => { fireEvent.press(button); fireEvent.press(button); });
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => reject(new Error("offline")));
  expect(screen.getByText(/Chưa rõ tài khoản/)).toBeTruthy();
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => { submit(); });
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send.mock.calls[0][0]).toEqual(dto);
  enter("Tên đăng nhập", "shop_new");
  await act(async () => { submit(); });
  expect(send.mock.calls[2][1]).not.toBe(send.mock.calls[0][1]);
  expect(done).toHaveBeenCalledWith("shop_new", password);
});
it("sends login once after creation and keeps the username on login failure", async () => {
  const request = jest.fn().mockResolvedValueOnce(response(201, { username: dto.username, loginRequired: true }))
    .mockResolvedValueOnce(response(401, { code: "ACCOUNT_DISABLED" }));
  const repo = createShopProductRepository(createHubTransport(url, request));
  render(<ShopFixtureProvider repository={{ ...repo, restore: undefined }}><ShopLoginScreen /></ShopFixtureProvider>);
  fireEvent.press(screen.getByText(/Đăng ký ngay/));
  fill();
  await act(async () => { submit(); });
  expect(request.mock.calls.map(c => c[0])).toEqual([url + "/auth/register/customer", url + "/auth/login"]);
  expect(screen.getByText(/Tài khoản đã tạo/)).toBeTruthy();
  expect(screen.getByDisplayValue(dto.username)).toBeTruthy();
  expect(screen.queryByDisplayValue(password)).toBeNull();
});
it("times out an unresponsive registration without retrying", async () => {
  jest.useFakeTimers();
  try {
    const request = jest.fn(() => new Promise<Response>(() => {}));
    const pending = createHubTransport(url, request).registerShop(dto, "same");
    const check = expect(pending).rejects.toMatchObject({ status: 408 });
    jest.advanceTimersByTime(12001);
    await check;
    expect(request).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); }
});
it("binds the verified profile, then revokes access on password change", async () => {
  const user = { id: "u", role: "CUSTOMER", fullName: "Shop", grants: [],
    customers: [{ id: "12345678-1234-1234-1234-123456789abc", name: "Shop", code: "SHOP" }] };
  const request = jest.fn(async (path: string) => {
    if (path.endsWith("/login")) return response(200, { accessToken: "test", expiresAt: new Date(Date.now()+60000).toISOString(), user });
    if (path.endsWith("/profile")) return response(200, user);
    if (path.endsWith("/change-password")) return response(200, { changed: true, loginRequired: true });
    return response(503, {});
  });
  const repo = createShopProductRepository(createHubTransport(url, request as unknown as typeof fetch));
  const session = await repo.signIn(dto.username, password);
  if ("choose" in session) throw Error("Unexpected selection");
  expect(session.member.shop.id).toBe(user.customers[0].id);
  await repo.changeShopPassword!(session, password, "another password");
  repo.logout(session);
  await expect(repo.changeShopPassword!(session, password, "another password")).rejects.toBeDefined();
  expect(request.mock.calls.filter(([path]) => path.endsWith("/change-password"))).toHaveLength(1);
});
