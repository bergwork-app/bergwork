// Druckdialog für eine fertige Druckseite (domain/mail-tools.ts `printableHtml`): über einen unsichtbaren Rahmen. In der Mac-App
// druckt die Webview nur das ganze Fenster: Die Druckseite liegt dann im Fenster und ist nur auf dem Papier zu sehen.

import { isMac } from "../../i18n/keys";
import { isNative } from "../../platform";

export function druckeSeite(html: string) {
  if (isNative && isMac) return druckeFenster(html);
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
  frame.srcdoc = html;
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
  document.body.appendChild(frame);
}

const DRUCK = "bw-druckseite";

function druckeFenster(html: string) {
  document.getElementById(DRUCK)?.remove();
  const seite = document.createElement("div");
  seite.id = DRUCK;
  seite.setAttribute("aria-hidden", "true");
  // eigener Baum: die Formate der Mail und der App treffen sich nicht; `body` gibt es darin nicht
  const teile = new DOMParser().parseFromString(html, "text/html");
  const formate = [...teile.querySelectorAll("style")].map((s) => s.textContent ?? "").join("\n").replace(/\b(?:html|body)\b(?=[^{}]*\{)/g, ":host");
  teile.querySelectorAll("style, script").forEach((el) => el.remove());
  const baum = seite.attachShadow({ mode: "open" });
  const stil = document.createElement("style");
  stil.textContent = formate;
  baum.append(stil, ...teile.body.childNodes);
  const sicht = document.createElement("style");
  sicht.textContent = `#${DRUCK}{display:none}@media print{html,body{height:auto!important;overflow:visible!important;background:#fff!important}body>:not(#${DRUCK}){display:none!important}#${DRUCK}{display:block!important}}`;
  seite.append(sicht);
  document.body.append(seite);
  // bleibt bis zum nächsten Druck stehen: Der Dialog liest die Seite noch, wenn `print()` längst zurück ist
  window.print();
}
