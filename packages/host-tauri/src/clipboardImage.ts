/** Called only from a user's paste action, never to decide whether to show a menu. */
export async function clipboardImage(invoke: <T>(command: string) => Promise<T>): Promise<File | null> {
  const bytes = await invoke<ArrayBuffer>('clipboard_image').catch(() => null);
  return bytes?.byteLength ? new File([bytes], 'image.png', { type: 'image/png' }) : null;
}
