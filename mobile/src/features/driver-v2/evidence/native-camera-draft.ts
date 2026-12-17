import { File, Paths } from "expo-file-system";
import { EvidenceError } from "./model";

export function cameraDraftFile(uri: string) {
  const root = Paths.cache.uri.replace(/\/$/, "") + "/";
  const relative = uri.startsWith(root) ? uri.slice(root.length) : "";
  if (!/^(?:Camera|ImagePicker)\/[A-Za-z0-9_-]+\.(?:jpe?g|png)$/i.test(relative)) throw new EvidenceError("INVALID");
  return new File(Paths.cache, ...relative.split("/"));
}

export function deleteCameraDraft(uri: string) {
  try {
    const file = cameraDraftFile(uri);
    if (file.exists) file.delete();
  } catch {
    // Camera cache cleanup is best effort and never touches persisted evidence.
  }
}
