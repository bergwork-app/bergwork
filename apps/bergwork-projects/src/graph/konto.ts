// Wer ist angemeldet? Eigenes Modul ohne Texte: Anmeldung und Mailansicht vergleichen Konten schon beim Start (#440).

export interface AccountId {
  email: string;
  tenantId: string;
  userId?: string;
}

/** Schlüssel eines Kontos: Mandant + Objekt-ID; Stände ohne Objekt-ID (bis 0.1.11) über die Adresse */
export function accountKey(a: AccountId): string {
  return (a.userId ? `${a.tenantId}:${a.userId}` : `mail:${a.email}`).toLowerCase();
}

/** Dasselbe Konto (Objekt-ID + Mandant; ohne Objekt-ID die Adresse) */
export function sameAccount(a: AccountId, b: AccountId): boolean {
  if (a.userId && b.userId) return a.userId.toLowerCase() === b.userId.toLowerCase() && a.tenantId.toLowerCase() === b.tenantId.toLowerCase();
  return a.email.toLowerCase() === b.email.toLowerCase();
}
