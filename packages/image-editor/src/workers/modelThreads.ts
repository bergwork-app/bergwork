/** Keep CPU inference on physical-core-sized pools; SMT adds contention to the convolution kernels. */
export function modelThreadCount(isolated: boolean, hardwareConcurrency: number, platform = globalThis.navigator?.platform ?? ''): number {
  // WebView2 can fail to start ORT's nested workers from tauri.localhost without rejecting session creation.
  if (!isolated || typeof SharedArrayBuffer === 'undefined' || /^Win/.test(platform)) return 1;
  return Math.min(4, Math.max(1, Math.ceil((Math.floor(hardwareConcurrency) || 1) / 2)));
}
