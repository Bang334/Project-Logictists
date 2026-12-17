import { submissionCheck } from "../features/shop/create-order/submission-check";
import * as SecureStore from "expo-secure-store";
jest.mock("expo-constants", () => ({expoConfig:{extra:{androidQaChannel:"team"},android:{package:"com.smarttms.shop"}}}));
jest.mock("expo-secure-store", () => {
  const records = new Map<string,string>();
  return {getItem: (key:string) => records.get(key),setItem:jest.fn((key:string,v:string) => records.set(key,v))};
});

test("restart before or after create prompts for review under the exact account and API only", () => {
  const open = () => submissionCheck("team","owner","customer");
  open().mark("one");
  expect(open().read()).toEqual({attempt:"one"});
  open().mark("one","ORDER-A");
  expect(open().read()?.orderId).toBe("ORDER-A");
  expect(submissionCheck("team","other","customer").read()).toBeUndefined();
  expect(submissionCheck("team","owner","another").read()).toBeUndefined();
  expect(submissionCheck("other","owner","customer").read()).toBeUndefined();
  expect(() => open().mark("two")).toThrow("UNRESOLVED_SUBMISSION");
  open().clear("stale");
  expect(open().read()?.orderId).toBe("ORDER-A");
  open().clear("one");
  expect(open().read()).toBeUndefined();
  expect(SecureStore.setItem).toHaveBeenCalledTimes(3);
});
