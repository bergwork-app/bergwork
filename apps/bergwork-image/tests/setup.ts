// The app takes its language from the system. The tests read English texts on every computer; a test for German says so.
Object.defineProperty(globalThis.navigator, 'language', { value: 'en-US', configurable: true });
