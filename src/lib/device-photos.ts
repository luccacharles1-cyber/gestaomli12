import { supabase } from "@/integrations/supabase/client";
import { BUCKET } from "./storage";

/** Envia fotos do aparelho; devolve quantas entraram e os arquivos recusados. */
export async function uploadDevicePhotos(storeId: string, deviceId: string, files: File[], firstPosition: number) {
  const refused: string[] = [];
  let sent = 0;
  for (const file of files) {
    if (!file.type.startsWith("image/")) { refused.push(`${file.name} não é uma imagem.`); continue; }
    if (file.size > 10 * 1024 * 1024) { refused.push(`${file.name} passa de 10 MB.`); continue; }
    const ext = file.name.split(".").pop()?.toLowerCase() || "jpg";
    const path = `${storeId}/devices/${deviceId}/${crypto.randomUUID()}.${ext}`;
    const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type });
    if (up.error) throw up.error;
    const ins = await supabase.from("device_photos").insert({ store_id: storeId, device_id: deviceId, path, position: firstPosition + sent });
    if (ins.error) { await supabase.storage.from(BUCKET).remove([path]); throw ins.error; }
    sent++;
  }
  return { sent, refused };
}

export async function removeDevicePhoto(photo: { id: string; path: string }) {
  const { error } = await supabase.from("device_photos").delete().eq("id", photo.id);
  if (error) throw error;
  await supabase.storage.from(BUCKET).remove([photo.path]);
}
