// The next frame, or at once in a tab nobody sees: a hidden tab gets no animation frames, so an edit whose commit waited
// for one stayed unfinished (and unsaved) until the person came back to the tab (phone-back-key-rest).
export function nextFrame() {
  return new Promise(resolve => {
    if (typeof document === 'undefined' || typeof MessageChannel === 'undefined') {
      requestAnimationFrame(resolve);
      return;
    }
    const end = () => {
      document.removeEventListener('visibilitychange', check);
      resolve();
    };
    const check = () => {
      if (document.visibilityState !== 'hidden') return;
      document.removeEventListener('visibilitychange', check);
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => { port1.close(); end(); };
      port2.postMessage(0);
    };
    requestAnimationFrame(end);
    document.addEventListener('visibilitychange', check);
    check();
  });
}
