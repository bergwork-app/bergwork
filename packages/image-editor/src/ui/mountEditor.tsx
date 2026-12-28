/**
 * mountEditor (contracts.ts): mounts one independent editor into `root` and returns its handle.
 * Importing this module mounts nothing; destroy() unmounts React, releases the GPU context and
 * leaves `root` empty.
 */

import '@bergwork/ui/styles.css';
import { NumberLocale } from './numbers';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { EditorHandleV2, MountEditorV2 } from '../../contracts-v2';
import { EditorController } from './controller';
import { EditorRoot } from './EditorRoot';
import { installFeatures } from '../app/features';
import { profileFor } from '../app/profiles';
import type { CapabilityHost } from '../platform/hosts';
import { uiPerformanceAuditApi, type UiPerformanceAuditApi } from './performance';
import { setProduct } from '../product';

export const mountEditor: MountEditorV2 = async (root, options) => {
  // The product's names in the UI (src/product.ts) before anything renders text.
  setProduct(options.product);
  // Keep lazy-codec and CanvasKit requests observable in development even after
  // the expanded feature graph exceeds Chromium's default 250-resource buffer.
  if (import.meta.env.DEV) performance.setResourceTimingBufferSize(1_000);
  const profile = profileFor(options.profile ?? (options.host as CapabilityHost).defaultProfile ?? 'lite');
  const controller = new EditorController(options.host, options.locale ?? 'en', options.theme ?? 'dark', profile);
  controller.sample = options.sample ?? null;
  controller.legal = options.legal ?? null;
  controller.brand = options.product === 'fernwork' ? null : options.brand ?? null;
  controller.agents = options.agents ?? null;
  controller.appearance = options.appearance ?? null;
  installFeatures(controller, profile);
  const container = document.createElement('div');
  container.style.cssText = 'width:100%;height:100%;position:relative;overflow:hidden';
  container.dataset.editorProfile = profile.id;
  root.append(container);
  const reactRoot = createRoot(container);
  // Register before startup so OS opens are not lost. Neither host opens nor edits may spill
  // tiles until exclusive startup cleanup has finished. The recovery prompt stays asynchronous.
  const stopOpenEvents = controller.capabilities.files?.onOpenFiles((files) => {
    void controller.whenRecoveryReady().then(() => controller.openHostFiles(files));
  });
  void controller.startRecovery();
  await controller.whenRecoveryReady();
  flushSync(() => reactRoot.render(<NumberLocale.Provider value={controller.locale}><EditorRoot controller={controller} /></NumberLocale.Provider>));
  // Measurement and test hook; harmless in production (a property on the host window only in dev).
  if (import.meta.env.DEV) {
    const developmentWindow = window as unknown as { __editorForTests?: EditorController; __editorUiPerformance?: UiPerformanceAuditApi };
    developmentWindow.__editorForTests = controller;
    developmentWindow.__editorUiPerformance = uiPerformanceAuditApi(controller);
  }
  const cancelDialogs = () => controller.dialogQueue.cancelAll();
  window.addEventListener('pagehide', cancelDialogs);
  let destroyed = false;
  const handle: EditorHandleV2 = controller.handle(() => {
    if (destroyed) return;
    destroyed = true;
    window.removeEventListener('pagehide', cancelDialogs);
    stopOpenEvents?.();
    reactRoot.unmount();
    controller.destroy();
    container.remove();
  });
  return handle;
};
