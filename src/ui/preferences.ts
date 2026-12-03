type UiScale = 'compact' | 'auto' | 'large';
export type CameraSpeed = 'slow' | 'normal' | 'fast';

export interface Preferences {
  uiScale: UiScale;
  reducedMotion: boolean;
  highContrast: boolean;
  cameraSpeed: CameraSpeed;
  zoomSpeed: CameraSpeed;
  alwaysHealthBars: boolean;
}

const STORAGE_KEY = 'hexrts.preferences';
const DEFAULTS: Preferences = {
  uiScale: 'auto',
  reducedMotion: false,
  highContrast: false,
  cameraSpeed: 'normal',
  zoomSpeed: 'normal',
  alwaysHealthBars: false,
};
let current: Preferences = { ...DEFAULTS };

function validScale(value: unknown): value is UiScale {
  return value === 'compact' || value === 'auto' || value === 'large';
}

function validCameraSpeed(value: unknown): value is CameraSpeed {
  return value === 'slow' || value === 'normal' || value === 'fast';
}

export function loadPreferences(): void {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Preferences>;
    current = {
      uiScale: validScale(raw.uiScale) ? raw.uiScale : DEFAULTS.uiScale,
      reducedMotion: raw.reducedMotion === true,
      highContrast: raw.highContrast === true,
      cameraSpeed: validCameraSpeed(raw.cameraSpeed) ? raw.cameraSpeed : DEFAULTS.cameraSpeed,
      zoomSpeed: validCameraSpeed(raw.zoomSpeed) ? raw.zoomSpeed : DEFAULTS.zoomSpeed,
      alwaysHealthBars: raw.alwaysHealthBars === true,
    };
  } catch {
    current = { ...DEFAULTS };
  }
  applyPreferences(current);
  if (typeof window.matchMedia === 'function') {
    window
      .matchMedia('(prefers-reduced-motion: reduce)')
      .addEventListener('change', () => applyPreferences(current));
  }
}

export function getPreferences(): Preferences {
  return current;
}

function savePreferences(prefs: Preferences): void {
  current = { ...prefs };
  applyPreferences(current);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Preferences are optional; the live UI still updates.
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function applyPreferences(prefs: Preferences): void {
  const root = document.documentElement;
  if (prefs.uiScale === 'auto') delete root.dataset['uiScale'];
  else root.dataset['uiScale'] = prefs.uiScale;
  // One DOM state covers the interface toggle and the OS preference so the
  // stylesheet needs a single reduced-motion rule.
  root.dataset['motion'] = prefs.reducedMotion || prefersReducedMotion() ? 'reduced' : 'full';
  root.dataset['contrast'] = prefs.highContrast ? 'high' : 'normal';
  window.dispatchEvent(new CustomEvent('hexrts:preferences', { detail: { ...prefs } }));
}

function scaleButton(value: UiScale, label: string, detail: string): string {
  const active = current.uiScale === value;
  return `<button class="settings-choice ${active ? 'active' : ''}" data-pref-key="uiScale" data-pref-value="${value}" aria-pressed="${active}">
    <b>${label}</b><span>${detail}</span>
  </button>`;
}

function toggleButton(
  key: 'reducedMotion' | 'highContrast' | 'alwaysHealthBars',
  label: string,
  detail: string,
): string {
  const on = current[key];
  return `<div class="settings-toggle-row">
    <div class="settings-copy"><b>${label}</b><span>${detail}</span></div>
    <button class="settings-switch ${on ? 'on' : ''}" data-pref-key="${key}" aria-pressed="${on}" aria-label="${label}">
      <i></i><span>${on ? 'ON' : 'OFF'}</span>
    </button>
  </div>`;
}

function cameraChoice(
  key: 'cameraSpeed' | 'zoomSpeed',
  label: string,
  detail: string,
): string {
  const currentValue = current[key];
  const choice = (value: CameraSpeed, text: string): string =>
    `<button data-pref-key="${key}" data-pref-value="${value}" aria-pressed="${currentValue === value}" class="${currentValue === value ? 'active' : ''}">${text}</button>`;
  return `<div class="settings-camera-row">
    <div class="settings-copy"><b>${label}</b><span>${detail}</span></div>
    <div class="settings-camera-segment" role="group" aria-label="${label}">
      ${choice('slow', 'SLOW')}${choice('normal', 'NORMAL')}${choice('fast', 'FAST')}
    </div>
  </div>`;
}

export function settingsMarkup(): string {
  return `<div class="settings-body">
    <section class="settings-section">
      <div class="settings-section-head"><span>INTERFACE SCALE</span><em>APPLIES ACROSS ALL COMMAND PANELS</em></div>
      <div class="settings-scale" role="group" aria-label="Interface scale">
        ${scaleButton('compact', 'COMPACT', 'Dense · 1.08×')}
        ${scaleButton('auto', 'RESPONSIVE', 'Window-aware')}
        ${scaleButton('large', 'LARGE', 'Readable · 1.3×')}
      </div>
      <p class="settings-help">Responsive follows the viewport and large-display rules. Compact and Large pin the text scale across resolutions.</p>
    </section>
    <section class="settings-section">
      <div class="settings-section-head"><span>CAMERA & DISPLAY</span><em>RESPONSE AND TACTICAL READOUT</em></div>
      ${cameraChoice('cameraSpeed', 'KEYBOARD PAN', 'WASD and arrow-key camera speed.')}
      ${cameraChoice('zoomSpeed', 'WHEEL ZOOM', 'Pointer-wheel zoom response.')}
      ${toggleButton('alwaysHealthBars', 'ALWAYS SHOW HEALTH BARS', 'Draw bars for undamaged units; may cost performance in large battles.')}
    </section>
    <section class="settings-section">
      <div class="settings-section-head"><span>ACCESSIBILITY</span><em>LIVE INTERFACE BEHAVIOUR</em></div>
      ${toggleButton('reducedMotion', 'REDUCED MOTION', 'Suppress scans, pulses and panel transitions.')}
      ${toggleButton('highContrast', 'HIGH CONTRAST', 'Raise secondary text and panel contrast.')}
    </section>
    <section class="settings-section settings-about">
      <div class="settings-section-head"><span>LOCAL PREFERENCES</span><em>STORED IN THIS BROWSER</em></div>
      <div class="settings-facts">
        <div><span>UI TYPE</span><b>DOM + CANVAS2D</b></div>
        <div><span>INPUT</span><b>MOUSE · KEYBOARD</b></div>
        <div><span>TELEMETRY</span><b>OFF</b></div>
        <div><span>RENDER</span><b>WEBGPU / WEBGL2</b></div>
      </div>
      <button class="link-btn settings-reset" data-pref-reset>RESTORE DEFAULTS</button>
    </section>
  </div>`;
}

export function syncPreferenceControls(root: ParentNode = document): void {
  for (const control of root.querySelectorAll<HTMLElement>('[data-pref-key]')) {
    const key = control.dataset['prefKey'];
    if (key === 'uiScale') {
      const active = current.uiScale === control.dataset['prefValue'];
      control.classList.toggle('active', active);
      control.setAttribute('aria-pressed', active ? 'true' : 'false');
    } else if (
      key === 'reducedMotion' ||
      key === 'highContrast' ||
      key === 'alwaysHealthBars'
    ) {
      const on = current[key];
      control.classList.toggle('on', on);
      control.setAttribute('aria-pressed', on ? 'true' : 'false');
      const label = control.querySelector('span');
      if (label) label.textContent = on ? 'ON' : 'OFF';
    } else if (key === 'cameraSpeed' || key === 'zoomSpeed') {
      const active = current[key] === control.dataset['prefValue'];
      control.classList.toggle('active', active);
      control.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }
}

export function onPreferenceClick(event: Event): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  if (target.closest('[data-pref-reset]')) {
    savePreferences({ ...DEFAULTS });
    syncPreferenceControls();
    return true;
  }
  const control = target.closest<HTMLElement>('[data-pref-key]');
  if (!control) return false;
  const key = control.dataset['prefKey'];
  if (key === 'uiScale') {
    const value = control.dataset['prefValue'];
    if (!validScale(value)) return true;
    savePreferences({ ...current, uiScale: value });
  } else if (key === 'reducedMotion') {
    savePreferences({ ...current, reducedMotion: !current.reducedMotion });
  } else if (key === 'highContrast') {
    savePreferences({ ...current, highContrast: !current.highContrast });
  } else if (key === 'alwaysHealthBars') {
    savePreferences({ ...current, alwaysHealthBars: !current.alwaysHealthBars });
  } else if (key === 'cameraSpeed' || key === 'zoomSpeed') {
    const value = control.dataset['prefValue'];
    if (!validCameraSpeed(value)) return true;
    savePreferences({ ...current, [key]: value });
  } else {
    return false;
  }
  syncPreferenceControls();
  return true;
}
