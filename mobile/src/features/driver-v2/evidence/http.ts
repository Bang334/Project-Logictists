import { fetch } from "expo/fetch";
import { randomUUID } from "expo-crypto";
import { FixtureError, type Command, type HttpProjection, type Receipt, type StopCommand } from "../repository";
import type { IncidentReceipt, IncidentRequest } from "../incidents/fixture-authority";
import { StopError } from "../stop-execution/policy";
import type { TransferIdentity } from "./model";
import { TransportError, type UploadResult } from "./upload";

const origin = "http://10.0.2.2:4010";

class FixtureHttpError extends Error {
  constructor(readonly status: number, readonly code?: string) { super(code); }
}

async function call<T>(path: string, token?: string, body?: string | ArrayBuffer) {
  const control = new AbortController();
  const timeout = setTimeout(() => control.abort(), 7000);
  try {
    const response = await fetch(origin + path, {
      method: "POST", signal: control.signal, body,
      headers: { "Content-Type": typeof body === "string" ? "application/json" : "application/octet-stream",
        ...(token ? { Authorization: "Bearer " + token } : {}) },
    });
    const data = await response.json();
    if (!response.ok) throw new FixtureHttpError(response.status, data.code);
    return data as T;
  } finally { clearTimeout(timeout); }
}

export async function connectEvidenceFixture(username: string, password: string) {
  const { token, seedTime, snapshot } = await call<{ token: string; seedTime: number; snapshot: HttpProjection }>(
    "/session", undefined, JSON.stringify({ username, password }));
  const commandPrefix = randomUUID();
  return {
    seedTime, snapshot,
    logout: () => call("/logout", token).catch(() => undefined),
    projection: () => call<HttpProjection>("/projection", token),
    async incident(request: IncidentRequest) {
      try {
        return await call<{ receipt: IncidentReceipt; snapshot: HttpProjection }>("/incident", token, JSON.stringify(request));
      } catch (error) {
        if (error instanceof FixtureHttpError) {
          if (error.status === 401 || error.status === 403) throw new TransportError("AUTH_PAUSED");
          if (error.status === 409) throw new TransportError("CONFLICT");
          if (error.status < 500) throw new TransportError("FAILED");
        }
        throw new TransportError("UNCERTAIN");
      }
    },
    async submit(command: Command | StopCommand) {
      try {
        return await call<{ receipt: Receipt; snapshot: HttpProjection }>("/execution", token,
          JSON.stringify({ ...command, submissionId: /^dv7-handover-[a-f0-9-]{36}$/.test(command.submissionId)
            ? command.submissionId : commandPrefix + ":" + command.submissionId }));
      } catch (error) {
        if (error instanceof FixtureHttpError && error.code) {
          if (error.status === 422) throw new StopError(error.code as StopError["code"]);
          throw new FixtureError(error.code as FixtureError["code"]);
        }
        throw new FixtureError("UNCERTAIN");
      }
    },
    async upload(request: TransferIdentity, bytes: Uint8Array) {
      // Binary framing: 4-byte big-endian JSON byte length, UTF-8 JSON, then original file bytes.
      const metadata = new TextEncoder().encode(JSON.stringify(request));
      const body = new Uint8Array(4 + metadata.length + bytes.length);
      new DataView(body.buffer).setUint32(0, metadata.length);
      body.set(metadata, 4);
      body.set(bytes, 4 + metadata.length);
      try {
        return await call<UploadResult>("/evidence", token, body.buffer);
      } catch (error) {
        if (error instanceof FixtureHttpError && (error.status === 401 || error.status === 403)) throw new TransportError("AUTH_PAUSED");
        if (error instanceof FixtureHttpError && error.status === 409) throw new TransportError("CONFLICT");
        if (error instanceof FixtureHttpError && error.status < 500) throw new TransportError("FAILED");
        throw new TransportError("UNCERTAIN");
      }
    },
  };
}
