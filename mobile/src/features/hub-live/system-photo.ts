import * as picker from "expo-image-picker";
import { AppState } from "react-native";
import { randomUUID } from "expo-crypto";
import { openDatabaseAsync } from "expo-sqlite";
import { cameraDraftFile, deleteCameraDraft } from "../driver-v2/evidence/native-camera-draft";
import { fingerprint } from "./native-live-photo";

type Slot = { scope: string; nonce: string };
type Preview = { uri: string; capturedAt: string; fingerprint: string };
async function open() {
  const db = await openDatabaseAsync("hub-camera-draft-v1.db");
  await db.execAsync("CREATE TABLE IF NOT EXISTS camera_policy(id INTEGER PRIMARY KEY CHECK(id=1)); CREATE TABLE IF NOT EXISTS capture(id INTEGER PRIMARY KEY CHECK(id=1),scope TEXT NOT NULL,nonce TEXT NOT NULL); CREATE TABLE IF NOT EXISTS preview(scope TEXT PRIMARY KEY,uri TEXT NOT NULL,capturedAt TEXT NOT NULL,fingerprint TEXT NOT NULL)");
  return db;
}
let database: ReturnType<typeof open> | undefined;
const connect = () => database ??= open();
let launching = false;
// Expo has one untagged recovery channel. Once an activity is orphaned,
// its next pending result cannot safely be assigned to any subsequent launch.
async function retire(slot: Slot) {
  const db = await connect();
  await db.runAsync("INSERT OR IGNORE INTO camera_policy SELECT id FROM capture WHERE scope=? AND nonce=?",slot.scope,slot.nonce);
  await db.runAsync("DELETE FROM capture WHERE scope=? AND nonce=?",slot.scope,slot.nonce);
}

// Only time out while foregrounded. Taking a photo in another app has no time limit.
async function foregroundResult<T>(request: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sub: ReturnType<typeof AppState.addEventListener> | undefined;
  try {
    const timeout = new Promise<never>((_,reject) => {
      const arm = (state:string) => {
        clearTimeout(timer);
        if (state === "active") timer = setTimeout(() => reject(new Error("CAMERA_NO_CALLBACK")), 30000);
      };
      sub = AppState.addEventListener("change",arm);
      arm(AppState.currentState);
    });
    return await Promise.race([request,timeout]);
  } finally {
    clearTimeout(timer);
    sub?.remove();
  }
}
async function recover() {
  const db = await connect();
  const slot = await db.getFirstAsync<Slot>("SELECT scope,nonce FROM capture");
  if (!slot || launching) return;
  if (await db.getFirstAsync("SELECT id FROM camera_policy WHERE id=1")) return retire(slot);
  const result = await foregroundResult(picker.getPendingResultAsync()).catch(() => null);
  if (!result) return retire(slot);
  await consume(slot, result);
}
let recovering: Promise<void> | undefined;
export async function restorePreview(scope: string) {
  await (recovering ??= recover().finally(() => {recovering = undefined;}));
  const db = await connect();
  const row = await db.getFirstAsync<Preview>("SELECT * FROM preview WHERE scope=?", scope);
  if (!row) return;
  if ((await fingerprint(cameraDraftFile(row.uri))).sha256 !== row.fingerprint) throw new Error("DRAFT_CHANGED");
  return row;
}
async function consume(slot: Slot, result: Awaited<ReturnType<typeof import("expo-image-picker").getPendingResultAsync>>) {
  const db = await connect();
  const {scope,nonce} = slot;
  try {
    if (!result || "code" in result) throw new Error("CAMERA_RESULT");
    if (result.canceled) return;
    const asset = result.assets[0];
    if (!asset || result.assets.length !== 1 || (asset.mimeType && asset.mimeType !== "image/jpeg"))
      throw new Error("INVALID_CAMERA_FILE");
    const file = cameraDraftFile(asset.uri);
    const hash = (await fingerprint(file)).sha256;
    const capturedAt = new Date().toISOString();
    const saved = await db.runAsync("INSERT OR IGNORE INTO preview SELECT scope,?,?,? FROM capture WHERE scope=? AND nonce=?",
      file.uri,capturedAt,hash,scope,nonce);
    if (saved.changes) return {uri:file.uri,capturedAt,fingerprint:hash};
  } finally {
    await db.runAsync("DELETE FROM capture WHERE scope=? AND nonce=?",scope,nonce);
  }
}
export async function rememberEmbedded(scope:string, uri:string) {
  const db = await connect();
  const file = cameraDraftFile(uri);
  const hash = (await fingerprint(file)).sha256;
  const capturedAt = new Date().toISOString();
  const saved = await db.runAsync("INSERT OR IGNORE INTO preview(scope,uri,capturedAt,fingerprint) VALUES (?,?,?,?)",
    scope,file.uri,capturedAt,hash);
  if (!saved.changes) throw new Error("PREVIEW_ALREADY_EXISTS");
  return {uri:file.uri,capturedAt,fingerprint:hash};
}

export async function launchSystem(scope: string, valid: () => boolean) {
  if (launching) throw new Error("CAMERA_ALREADY_PENDING");
  const existing = await restorePreview(scope);
  if (!valid()) return;
  if (existing) return existing;
  if (launching) throw new Error("CAMERA_ALREADY_PENDING");
  launching = true;
  try {
    const db = await connect();
    const nonce = randomUUID();
    if (!valid()) return;
    const start = await db.runAsync("INSERT OR IGNORE INTO capture VALUES(1,?,?)",scope,nonce);
    if (!start.changes) throw new Error("CAMERA_ALREADY_PENDING");
    try {
      if (!valid()) return;
      const result = await foregroundResult(picker.launchCameraAsync({mediaTypes:["images"], quality:0.65, exif:false}));
      const photo = await consume({scope,nonce}, result);
      return valid() ? photo : undefined;
    } catch (error) {
      await retire({scope,nonce});
      throw error;
    } finally { await db.runAsync("DELETE FROM capture WHERE scope=? AND nonce=?",scope,nonce); }
  } finally { launching = false; }
}
export async function forgetPreview(scope:string, uri:string) {
  const db = await connect();
  const changed = await db.runAsync("DELETE FROM preview WHERE scope=? AND uri=?",scope,uri);
  if (changed.changes) deleteCameraDraft(uri);
}
