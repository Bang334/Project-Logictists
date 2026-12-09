import { z } from "zod";
import { Api } from "../api";

describe("API error envelope compatibility", () => {
  it.each([
    [{ errorCode: "VERSION_CONFLICT" }, "VERSION_CONFLICT"],
    [{ code: "CURRENT_CODE", errorCode: "LEGACY_CODE" }, "CURRENT_CODE"],
    [{}, "API_ERROR"],
  ])("preserves the machine-readable error from %j", async (envelope, code) => {
    const fetcher = jest.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => envelope,
    } as Response));
    const api = new Api("http://localhost", fetcher);

    await expect(api.call("/driver/assignments", z.unknown(), null)).rejects.toMatchObject({
      status: 409,
      code,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
