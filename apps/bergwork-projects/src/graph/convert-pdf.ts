// DOCX → PDF über die Dateikonvertierung von OneDrive (`GET …/content?format=pdf`). Die Datei wird dafür kurz im
// eigenen OneDrive unter `.bergwork/tmp` abgelegt und danach wieder gelöscht – unabhängig davon, ob ihr eigentlicher
// Ordner online oder über den Sync-Ordner geführt wird. Nur mit Microsoft-Konto („Neu aus Vorlage …“ als PDF).

import type { GraphTransport } from "./types";
import { base64ToBytes, bytesToBase64 } from "./http";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export async function docxToPdf(t: GraphTransport, bytes: Uint8Array): Promise<Uint8Array> {
  const name = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.docx`;
  const put = await t.request<{ id: string }>({ method: "PUT", path: `/me/drive/root:/.bergwork/tmp/${name}:/content`, bodyBase64: bytesToBase64(bytes), contentType: DOCX });
  if (put.status >= 300 || !put.body?.id) throw new Error(`upload ${put.status}`);
  try {
    const res = await t.request<string>({ method: "GET", path: `/me/drive/items/${put.body.id}/content?format=pdf`, responseType: "base64" });
    if (res.status >= 300) throw new Error(`convert ${res.status}`);
    return base64ToBytes(res.body);
  } finally {
    // still: Hilfsdatei aufräumen: bleibt sonst im eigenen OneDrive liegen, stört nichts
    await t.request({ method: "DELETE", path: `/me/drive/items/${put.body.id}` }).catch(() => undefined);
  }
}
