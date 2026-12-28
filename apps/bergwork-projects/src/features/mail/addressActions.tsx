// Adressen als Objekt (#301, Rückmeldung 03.12.2026: Mailadressen aus einem Entwurf lassen sich weder zu den Kontakten
// ziehen noch kopieren) – wie Outlook: Empfänger-Chips im Entwurf und Namen in gelesenen Mails lassen
// sich kopieren (`Name <adresse>`, mehrere durch „; “), per Rechtsklick zu Kontakten hinzufügen und ziehen: auf den
// Reiter Kontakte (legt an, features/dnd/targets.tsx `addressesToContacts`), zwischen An/Cc/Bcc (verschiebt) und nach
// außen (`text/plain`).

import type { DragEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { Address } from "../../domain/types";
import { formatAddressList } from "../../domain/address-list";
import { beginNative, endNative, type DragPayload } from "../../ui/dnd";
import { menuEntriesTaken, offerMenuEntries, useMenu, type MenuEntry } from "../../ui/menu";
import { Copy, UserPlus } from "../../ui/icons";
import { t as tr } from "../../i18n";
import "../../i18n/adressen";

/** Gezogene Adressen als Nutzlast des gemeinsamen Ziehens (ui/dnd.ts): Kennung = Adresse, Titel = Name */
export const addressPayload = (list: readonly Address[]): DragPayload => ({ kind: "address", items: list.map((a) => ({ kind: "address", id: a.email, title: a.name || a.email })) });

/** Adressen aus der Nutzlast zurück */
export const addressesOf = (p: DragPayload): Address[] => p.items.map((i) => ({ name: i.title, email: i.id }));

/** Herkunft eines gezogenen Chips (Feld im Entwurf): ein anderes Feld nimmt ihn dort weg (Verschieben) */
export interface AddressOrigin {
  field: symbol;
  remove: (emails: readonly string[]) => void;
}
let origin: AddressOrigin | null = null;
export const draggedFrom = (): AddressOrigin | null => origin;

/** In die Zwischenablage, still wie in Outlook (kein Hinweis) */
export const copyAddresses = (list: readonly Address[]) => void navigator.clipboard?.writeText(formatAddressList(list)).catch(() => undefined);

/** Ziehen beginnen: nach außen als Text, in der App als Adressen (Kontakte, andere Empfängerfelder) */
export function startAddressDrag(e: DragEvent, list: readonly Address[], from?: AddressOrigin) {
  e.stopPropagation();
  e.dataTransfer.setData("text/plain", formatAddressList(list));
  e.dataTransfer.effectAllowed = "copyMove";
  origin = from ?? null;
  beginNative(e, addressPayload(list));
}

export function endAddressDrag() {
  origin = null;
  endNative();
}

/** Kontextmenü einer oder mehrerer Adressen */
export function addressMenu(list: readonly Address[]): MenuEntry[] {
  return [
    { label: tr("adr.copy", { count: list.length }), icon: <Copy size={16} />, onSelect: () => copyAddresses(list) },
    { label: tr("adr.addToContacts"), icon: <UserPlus size={16} />, onSelect: () => void import("../dnd/targets").then((m) => m.addressesToContacts(list, { open: true })) },
  ];
}

/**
 * Name einer Adresse in einer gelesenen Mail (Absender, Empfänger): Rechtsklick „Kopieren“/„Zu Kontakten hinzufügen“,
 * ziehbar; der Text bleibt markierbar.
 */
export function AddressName({ a, className, children, tag = "span", tip }: { a: Address; className?: string; children: ReactNode; tag?: "span" | "strong"; tip?: string }) {
  const menu = useMenu();
  const Tag = tag;
  return (
    <>
      <Tag
        className={className}
        data-tip={tip}
        data-address={a.email}
        draggable
        onDragStart={(e) => startAddressDrag(e, [a])}
        onDragEnd={endAddressDrag}
        onContextMenu={(e: ReactMouseEvent) => {
          // oben im Menü des umgebenden Bereichs (Nachricht: Antworten, Weiterleiten …); sonst ein eigenes
          const native = e.nativeEvent;
          const at = { clientX: e.clientX, clientY: e.clientY };
          offerMenuEntries(native, addressMenu([a]));
          e.preventDefault();
          setTimeout(() => void (menuEntriesTaken(native) || menu.openAt(at, addressMenu([a]), a.name || a.email)), 0);
        }}
      >
        {children}
      </Tag>
      {menu.element}
    </>
  );
}
