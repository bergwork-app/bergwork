/**
 * Fernwork Excalidraw Shell
 *
 * This wrapper bundles Excalidraw with React/ReactDOM into a single ESM
 * module that exposes only the surface area we actually use on the site.
 *
 * Anything we do NOT want from upstream Excalidraw is disabled here:
 *  - Welcome screen (we render our own empty state)
 *  - Built-in save/load to disk and image (we own the file flows)
 *  - Theme toggle (driven by the global Fernwork theme)
 *  - Help button (the keyboard-accessible shortcut dialog remains available)
 *
 * Anything we DO want stays: the full drawing canvas, every shape tool,
 * the property panel, zoom/pan, the laser pointer, frame tool, the eraser,
 * shape locking, image import, copy/paste/duplicate and layer order controls.
 */

import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Excalidraw,
  exportToBlob,
  exportToSvg,
  restore,
  serializeAsJSON,
  MainMenu,
  DefaultSidebar,
} from '@excalidraw/excalidraw';
import { icon } from '../../../assets/icons.js';

const UI_OPTIONS = {
  canvasActions: {
    changeViewBackgroundColor: true,
    clearCanvas: true,
    export: false,
    loadScene: false,
    saveAsImage: false,
    saveToActiveFile: false,
    toggleTheme: false,
  },
  welcomeScreen: false,
  tools: { image: true },
};

const APP_DEFAULTS = {
  collaborators: new Map(),
  exportEmbedScene: false,
  exportBackground: true,
  showHelpDialog: false,
  showWelcomeScreen: false,
  zenModeEnabled: false,
  viewBackgroundColor: undefined,
};

/**
 * Custom canvas background picker — the upstream picker is locked to
 * 5 pastel swatches plus the OS native color dialog, which the user
 * called "screen color picker, viel zu eingeschränkt".
 *
 * We render a much larger curated palette plus an embedded HSV wheel. Native
 * <input type="color"> controls open the operating-system picker and expose an
 * eyedropper in Chromium, which is deliberately not the interaction we want.
 */
const PALETTE_PRESETS = [
  // Light neutrals (top row)
  '#ffffff', '#f5f5f7', '#e5e5e7', '#d4d4d8', '#a1a1aa',
  // Dark neutrals
  '#1f1f23', '#27272a', '#3f3f46', '#52525b', '#000000',
  // Brand & accent
  '#15803d', '#2fd17a', '#bbf7d0', '#f0fdf4',
  // Warm
  '#fef3c7', '#fde68a', '#facc15', '#eab308',
  // Cool
  '#dbeafe', '#bfdbfe', '#60a5fa', '#2563eb',
  // Greens
  '#dcfce7', '#bbf7d0', '#4ade80', '#16a34a',
  // Pinks / purples
  '#fce7f3', '#f9a8d4', '#a855f7', '#7c3aed',
  // Earthy
  '#fef2f2', '#fecaca', '#dc2626', '#7f1d1d',
];

let closeOpenWheelPicker = null;

function hsvToHex(hue, saturation, value) {
  const chroma = value * saturation;
  const section = hue / 60;
  const x = chroma * (1 - Math.abs(section % 2 - 1));
  const offset = value - chroma;
  const [red, green, blue] = section < 1 ? [chroma, x, 0]
    : section < 2 ? [x, chroma, 0]
      : section < 3 ? [0, chroma, x]
        : section < 4 ? [0, x, chroma]
          : section < 5 ? [x, 0, chroma]
            : [chroma, 0, x];
  return `#${[red, green, blue]
    .map((channel) => Math.round((channel + offset) * 255).toString(16).padStart(2, '0'))
    .join('')}`;
}

function hexToHsv(hex) {
  const value = String(hex || '').replace(/^#/, '');
  const parsed = /^[0-9a-f]{6}$/i.test(value) ? value : '000000';
  const [red, green, blue] = [0, 2, 4].map((index) => parseInt(parsed.slice(index, index + 2), 16) / 255);
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const chroma = max - min;
  let hue = 0;
  if (chroma) {
    if (max === red) hue = 60 * (((green - blue) / chroma) % 6);
    else if (max === green) hue = 60 * ((blue - red) / chroma + 2);
    else hue = 60 * ((red - green) / chroma + 4);
  }
  return { hue: hue < 0 ? hue + 360 : hue, saturation: max ? chroma / max : 0, value: max };
}

function openWheelPicker(anchor, initialColor, onChange) {
  closeOpenWheelPicker?.();

  const state = hexToHsv(initialColor);
  const popover = document.createElement('div');
  popover.className = 'oo-wheel-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Custom color');
  popover.innerHTML = `
    <div class="oo-wheel-picker">
      <canvas class="oo-wheel-canvas" width="160" height="160" aria-label="Hue and saturation"></canvas>
      <span class="oo-wheel-marker" aria-hidden="true"></span>
    </div>
    <label class="oo-wheel-control">
      <span>Brightness</span>
      <input class="oo-wheel-value" type="range" min="0" max="100" step="1" value="${Math.round(state.value * 100)}">
    </label>
    <label class="oo-wheel-control">
      <span>Hex</span>
      <span class="oo-wheel-hex-wrap">
        <span class="oo-wheel-preview" aria-hidden="true"></span>
        <input class="oo-wheel-hex" type="text" value="${hsvToHex(state.hue, state.saturation, state.value)}" maxlength="7" spellcheck="false">
      </span>
    </label>
  `;
  document.body.appendChild(popover);

  const canvas = popover.querySelector('.oo-wheel-canvas');
  const marker = popover.querySelector('.oo-wheel-marker');
  const brightness = popover.querySelector('.oo-wheel-value');
  const hex = popover.querySelector('.oo-wheel-hex');
  const preview = popover.querySelector('.oo-wheel-preview');
  const context = canvas.getContext('2d');

  function drawWheel() {
    const image = context.createImageData(canvas.width, canvas.height);
    const radius = canvas.width / 2;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        const dx = x - radius;
        const dy = y - radius;
        const distance = Math.sqrt(dx * dx + dy * dy);
        const index = (y * canvas.width + x) * 4;
        if (distance > radius) continue;
        const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
        const color = hsvToHex(hue, Math.min(1, distance / radius), state.value);
        image.data[index] = parseInt(color.slice(1, 3), 16);
        image.data[index + 1] = parseInt(color.slice(3, 5), 16);
        image.data[index + 2] = parseInt(color.slice(5, 7), 16);
        image.data[index + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  }

  function render(commit = false) {
    const color = hsvToHex(state.hue, state.saturation, state.value);
    const angle = state.hue * Math.PI / 180;
    const radius = canvas.width / 2;
    marker.style.left = `${radius + Math.cos(angle) * state.saturation * radius}px`;
    marker.style.top = `${radius + Math.sin(angle) * state.saturation * radius}px`;
    hex.value = color;
    preview.style.background = color;
    drawWheel();
    if (commit) onChange(color);
  }

  function pick(event) {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * canvas.width / rect.width - canvas.width / 2;
    const y = (event.clientY - rect.top) * canvas.height / rect.height - canvas.height / 2;
    const radius = canvas.width / 2;
    state.hue = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    state.saturation = Math.min(1, Math.sqrt(x * x + y * y) / radius);
    render(true);
  }

  canvas.addEventListener('pointerdown', (event) => {
    canvas.setPointerCapture(event.pointerId);
    pick(event);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (canvas.hasPointerCapture(event.pointerId)) pick(event);
  });
  brightness.addEventListener('input', () => {
    state.value = Number(brightness.value) / 100;
    render(true);
  });
  hex.addEventListener('input', () => {
    if (!/^#[0-9a-f]{6}$/i.test(hex.value)) return;
    Object.assign(state, hexToHsv(hex.value));
    brightness.value = String(Math.round(state.value * 100));
    render(true);
  });

  const rect = anchor.getBoundingClientRect();
  const width = 216;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  const top = rect.bottom + 8 + 246 <= window.innerHeight ? rect.bottom + 8 : Math.max(8, rect.top - 254);
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;

  function close() {
    popover.remove();
    document.removeEventListener('pointerdown', closeFromOutside, true);
    document.removeEventListener('keydown', closeFromKeyboard, true);
    if (closeOpenWheelPicker === close) closeOpenWheelPicker = null;
  }
  function closeFromOutside(event) {
    if (!popover.contains(event.target) && !anchor.contains(event.target)) close();
  }
  function closeFromKeyboard(event) {
    if (event.key === 'Escape') close();
  }
  requestAnimationFrame(() => {
    document.addEventListener('pointerdown', closeFromOutside, true);
    document.addEventListener('keydown', closeFromKeyboard, true);
  });
  closeOpenWheelPicker = close;
  render();
}

function CanvasBackgroundPicker({ controller }) {
  const [customColor, setCustomColor] = useState('#f5f5f7');
  const handlePreset = (color) => {
    setCustomColor(color);
    controller.invoke('set-bg', color);
  };
  return (
    <div className="oo-bg-picker">
      <div className="oo-bg-picker-label">Canvas background</div>
      <div className="oo-bg-picker-swatches">
        {PALETTE_PRESETS.map((c) => (
          <button
            key={c}
            type="button"
            className="oo-bg-picker-swatch"
            style={{ background: c }}
            aria-label={`Set background ${c}`}
            onClick={() => handlePreset(c)}
          />
        ))}
      </div>
      <button
        type="button"
        className="oo-bg-picker-custom"
        onClick={(event) => openWheelPicker(event.currentTarget, customColor, handlePreset)}
      >
        <span>Custom color</span>
        <span className="oo-bg-picker-custom-wheel" aria-hidden="true" />
      </button>
    </div>
  );
}

const LOCAL_LIBRARY_HINT = 'Select an item on canvas to add it to your local library.';
const ONLINEOFFICE_TOOL_ICONS = {
  'toolbar-lock': 'lock',
  'toolbar-hand': 'hand',
  'toolbar-selection': 'mouse-pointer-2',
  'toolbar-rectangle': 'square',
  'toolbar-diamond': 'diamond',
  'toolbar-ellipse': 'circle',
  'toolbar-arrow': 'arrow-right',
  'toolbar-line': 'minus',
  'toolbar-freedraw': 'pencil',
  'toolbar-text': 'type',
  'toolbar-image': 'image',
  'toolbar-eraser': 'eraser',
};
const ONLINEOFFICE_ACTION_ICONS = [
  ['[data-testid="main-menu-trigger"] svg', 'menu'],
  ['[data-testid="dropdown-menu-button"] svg', 'shapes'],
  ['[data-testid="search-menu-button"] svg', 'search'],
  ['button[aria-label="Search"] svg', 'search'],
  ['.zoom-out-button svg', 'minus'],
  ['.zoom-in-button svg', 'plus'],
  ['[data-testid="button-undo"] svg', 'undo-2'],
  ['[data-testid="button-redo"] svg', 'redo-2'],
  ['button[aria-label="Edit"] .ToolIcon__icon svg', 'palette'],
  ['button[aria-label="Duplicate"] .ToolIcon__icon svg', 'copy'],
  ['button[aria-label="Delete"] .ToolIcon__icon svg', 'trash-2'],
];

function installWhiteboardEnhancements() {
  const replaceSvg = (svg, name) => {
    if (!svg || svg.dataset.ooIcon === name) return;
    const template = document.createElement('template');
    template.innerHTML = icon(name, {
      className: 'oo-excalidraw-tool-icon',
      'data-oo-icon': name,
    });
    svg.replaceWith(template.content.firstElementChild);
  };
  const replaceSearchEmoji = (root) => {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (/^[\s\u{1f50d}\u{1f50e}]+$/u.test(node.textContent || '') && /[\u{1f50d}\u{1f50e}]/u.test(node.textContent || '')) {
        nodes.push(node);
      }
    }
    nodes.forEach((node) => {
      const wrapper = document.createElement('span');
      wrapper.className = 'oo-excalidraw-search-icon';
      wrapper.innerHTML = icon('search', {
        className: 'oo-excalidraw-tool-icon',
        'data-oo-icon': 'search',
      });
      node.replaceWith(wrapper);
    });
  };
  const replaceSearchIcons = () => {
    document.querySelectorAll([
      '[data-testid="search-menu-button"] svg',
      'button[aria-label="Search"] svg',
      '.excalidraw .sidebar-tab-trigger[id$="-trigger-search"] svg',
      '.excalidraw .sidebar-tab-trigger[aria-controls*="content-search"] svg',
      '.layer-ui__search-header svg',
      '.layer-ui__search .ExcTextField__icon svg',
    ].join(',')).forEach((svg) => replaceSvg(svg, 'search'));
    document.querySelectorAll([
      '.excalidraw .sidebar-tab-trigger[id$="-trigger-library"] svg',
      '.excalidraw .sidebar-tab-trigger[aria-controls*="content-library"] svg',
    ].join(',')).forEach((svg) => replaceSvg(svg, 'library'));
    document.querySelectorAll('.layer-ui__library, .library-menu').forEach((panel) => {
      const tabs = panel.querySelectorAll('.sidebar-tab-trigger');
      replaceSvg(tabs[0]?.querySelector('svg'), 'search');
      replaceSvg(tabs[1]?.querySelector('svg'), 'library');
    });
    document.querySelectorAll('.layer-ui__search button[aria-label="Close"] svg').forEach((svg) => replaceSvg(svg, 'x'));
  };

  const enhance = () => {
    Object.entries(ONLINEOFFICE_TOOL_ICONS).forEach(([testId, name]) => {
      const input = document.querySelector(`[data-testid="${testId}"]`);
      const svg = input?.closest('label')?.querySelector('.ToolIcon__icon svg');
      replaceSvg(svg, name);
    });
    ONLINEOFFICE_ACTION_ICONS.forEach(([selector, name]) => {
      document.querySelectorAll(selector).forEach((svg) => replaceSvg(svg, name));
    });

    const libraryInput = document.querySelector('input[aria-label="Library"]');
    replaceSvg(libraryInput?.closest('label')?.querySelector('.sidebar-trigger svg'), 'library');
    document.querySelectorAll('.excalidraw, .Island, .layer-ui__library, .library-menu').forEach(replaceSearchEmoji);
    replaceSearchIcons();

    document.querySelectorAll('.excalidraw-eye-dropper-trigger').forEach((trigger) => {
      if (trigger.dataset.ooColorWheel === 'true') return;

      const hexInput = trigger.closest('.color-picker__input-label')?.querySelector('.color-picker-input');
      if (!hexInput) return;

      const setColor = (color) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(hexInput, color.slice(1));
        hexInput.dispatchEvent(new Event('input', { bubbles: true }));
        hexInput.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const openPicker = (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        openWheelPicker(trigger, `#${hexInput.value || '000000'}`, setColor);
      };

      trigger.dataset.ooColorWheel = 'true';
      trigger.classList.add('oo-color-wheel-trigger');
      trigger.title = 'Choose custom color';
      trigger.setAttribute('role', 'button');
      trigger.setAttribute('tabindex', '0');
      trigger.replaceChildren();
      trigger.addEventListener('click', openPicker, true);
      trigger.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') openPicker(event);
      }, true);
    });

    // Help: Excalidraw's own links (documentation, blog, issue tracker, YouTube) are not ours. They also took the
    // dialog's first focus (a ring on "Read our blog"); without them the dialog itself gets the focus, so Escape and
    // the arrow / page keys still reach it.
    document.querySelectorAll('.HelpDialog__header').forEach((header) => {
      const content = header.closest('.Modal__content');
      header.remove();
      if (content && !content.contains(document.activeElement)) content.focus({ preventScroll: true });
    });

    // Kit wording for the empty library ("No items added yet..." with three dots in Excalidraw's copy).
    document.querySelectorAll('.library-menu-items__no-items__label').forEach((label) => {
      if (label.textContent !== 'No items yet') label.textContent = 'No items yet';
    });
    document.querySelectorAll('.library-menu-items__no-items__hint').forEach((hint) => {
      if (hint.dataset.ooLocalLibrary === 'true') return;
      hint.dataset.ooLocalLibrary = 'true';
      hint.textContent = LOCAL_LIBRARY_HINT;
    });

    document.querySelectorAll(
      '.library-menu-browse-button, .library-menu-items-container__header--excal',
    ).forEach((element) => element.remove());
  };

  enhance();
  const observer = new MutationObserver(enhance);
  observer.observe(document.body, { childList: true, subtree: true });
  const interval = window.setInterval(enhance, 1000);
  return () => {
    observer.disconnect();
    window.clearInterval(interval);
  };
}

function ShellApp({ controller }) {
  const [data, setData] = useState(controller.initialData);
  const [theme, setTheme] = useState(controller.initialTheme);

  useEffect(() => {
    controller.subscribe((next) => {
      if (next.data !== undefined) setData(next.data);
      if (next.theme !== undefined) setTheme(next.theme);
    });
  }, [controller]);

  useEffect(() => installWhiteboardEnhancements(), []);

  const initialData = {
    ...data,
    appState: { ...APP_DEFAULTS, ...(data?.appState || {}) },
  };

  return (
    <Excalidraw
      excalidrawAPI={(api) => controller.setApi(api)}
      initialData={initialData}
      theme={theme}
      name={controller.name}
      langCode={controller.langCode}
      UIOptions={UI_OPTIONS}
      detectScroll={false}
      handleKeyboardGlobally={false}
      onChange={(elements, appState, files) => {
        controller.handleChange({ elements, appState, files });
      }}
    >
      <MainMenu>
        <CanvasBackgroundPicker controller={controller} />
        <MainMenu.Separator />
        <MainMenu.DefaultItems.ToggleTheme />
        <MainMenu.DefaultItems.ClearCanvas />
        <MainMenu.Separator />
        <MainMenu.Item onSelect={() => controller.invoke('center')} icon={null}>
          Center on content
        </MainMenu.Item>
        <MainMenu.Item onSelect={() => controller.invoke('export-svg')} icon={null}>
          Download as SVG
        </MainMenu.Item>
        <MainMenu.Item onSelect={() => controller.invoke('export-png')} icon={null}>
          Download as PNG
        </MainMenu.Item>
        <MainMenu.Item onSelect={() => controller.invoke('export-scene')} icon={null}>
          Download editable scene
        </MainMenu.Item>
      </MainMenu>
      <DefaultSidebar />
    </Excalidraw>
  );
}

export function mount(host, options = {}) {
  if (!host) throw new Error('mount(host) requires a DOM element');

  const listeners = new Set();
  const invokeListeners = new Map();

  const controller = {
    api: null,
    name: options.name || 'drawing',
    langCode: options.langCode || 'en',
    initialData: options.initialData || { elements: [], appState: {}, files: {} },
    initialTheme: options.theme || 'light',
    setApi(api) {
      controller.api = api;
      options.onApiReady?.(api);
    },
    handleChange(payload) {
      options.onChange?.(payload);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(event) {
      listeners.forEach((listener) => listener(event));
    },
    on(event, callback) {
      const set = invokeListeners.get(event) || new Set();
      set.add(callback);
      invokeListeners.set(event, set);
      return () => set.delete(callback);
    },
    invoke(event, ...args) {
      invokeListeners.get(event)?.forEach((cb) => cb(...args));
    },
  };

  const root = createRoot(host);
  root.render(<ShellApp controller={controller} />);

  return {
    getApi: () => controller.api,
    setTheme(theme) {
      controller.publish({ theme });
    },
    setData(data) {
      controller.publish({ data });
      if (controller.api) controller.api.updateScene(data);
    },
    on: controller.on,
    unmount: () => root.unmount(),
  };
}

export {
  exportToBlob,
  exportToSvg,
  restore,
  serializeAsJSON,
};
