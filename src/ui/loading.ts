const LOADING_TIPS = [
  'Constructors can assist a factory to clear its queue faster.',
  'Control groups 1–9 can be recalled from the new ribbon above the command dock.',
  'Shift-right-drag in build mode queues a filled block of structures.',
  'Factory rally points are drawn as a dashed deployment spine.',
  'Storage raises both the mass and energy ceilings.',
  'Field Engineers unlock T2 structures; Fleet Engineers handle the naval line.',
];

/** Owns the match loading overlay and its startup-error action. */
export class LoadingView {
  private element: HTMLElement | null = null;
  private tipTimer = 0;
  private recoveryTimer = 0;
  private tipIndex = 0;
  private errored = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly onReturnToMenu: () => void,
  ) {
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.element || event.isComposing) return;
      event.preventDefault();
      this.returnToMenu();
    });
  }

  private returnToMenu(): void {
    this.hide();
    this.onReturnToMenu();
  }

  show(status: string): void {
    // A retry must rebuild the overlay; patching only the status would leave
    // the red alert styling, removed progress bar and return button behind.
    if (this.errored) this.hide();
    if (!this.element) {
      const el = document.createElement('div');
      el.className = 'loading-screen';
      el.innerHTML = `<div class="loading-topline">
          <span class="loading-signal"><span class="signal-dot"></span> SURVEY LINK ACTIVE</span>
          <span>SHEET 00 // THEATER SYNCHRONIZATION</span>
          <span>LOCAL SIMULATION</span>
        </div>
        <div class="loading-core">
          <div class="loading-plate-top"><span>PLATE 00 — THEATER SYNCHRONIZATION</span><span>SCALE 1:240</span></div>
          <div class="loading-hex"><i></i><i></i><i></i></div>
          <div class="loading-title">VECTOR <span>HEX</span></div>
          <div class="loading-sub">SURVEY OF A NEAR-FUTURE BATTLEFIELD</div>
          <div class="loading-status" role="status" aria-live="polite"></div>
          <div class="loading-bar"><i></i></div>
          <div class="loading-tip"><b>TIP</b><span data-loading-tip>${LOADING_TIPS[0]}</span></div>
        </div>
        <div class="loading-footline">
          <span>30 HZ DETERMINISTIC CORE</span>
          <span>PROCEDURAL TERRAIN · LOCKSTEP · WEBGPU</span>
        </div>`;
      const statusEl = el.querySelector<HTMLElement>('.loading-status');
      if (statusEl) statusEl.textContent = status;
      this.root.appendChild(el);
      this.element = el;
      this.tipIndex = 0;
      this.tipTimer = window.setInterval(() => {
        const tip = el.querySelector<HTMLElement>('[data-loading-tip]');
        if (!tip) return;
        this.tipIndex = (this.tipIndex + 1) % LOADING_TIPS.length;
        tip.textContent = LOADING_TIPS[this.tipIndex]!;
      }, 3200);
    } else {
      const statusEl = this.element.querySelector('.loading-status');
      if (statusEl) statusEl.textContent = status;
    }
    if (
      !this.recoveryTimer &&
      !this.errored &&
      !this.element.querySelector('.loading-recovery-action')
    ) {
      this.recoveryTimer = window.setTimeout(() => {
        this.recoveryTimer = 0;
        if (!this.element || this.errored) return;
        const status = this.element.querySelector<HTMLElement>('.loading-status');
        if (status) status.textContent = 'STARTUP IS TAKING LONGER THAN EXPECTED';
        const back = document.createElement('button');
        back.className = 'wide-btn loading-recovery-action';
        back.style.width = '240px';
        back.textContent = 'RETURN TO MENU';
        back.addEventListener('click', () => this.returnToMenu());
        (this.element.querySelector<HTMLElement>('.loading-core') ?? this.element).appendChild(
          back,
        );
        back.focus({ preventScroll: true });
      }, 15_000);
    }
  }

  private clearRecovery(): void {
    if (this.recoveryTimer) {
      window.clearTimeout(this.recoveryTimer);
      this.recoveryTimer = 0;
    }
    this.element?.querySelector('.loading-recovery-action')?.remove();
  }

  hide(): void {
    if (this.tipTimer) {
      window.clearInterval(this.tipTimer);
      this.tipTimer = 0;
    }
    this.clearRecovery();
    this.element?.remove();
    this.element = null;
    this.errored = false;
  }

  showError(message: string): void {
    if (!this.element) this.show(message);
    const el = this.element;
    if (!el) return;
    this.errored = true;
    this.clearRecovery();
    const status = el.querySelector<HTMLElement>('.loading-status');
    if (status) {
      status.textContent = `STARTUP FAILED: ${message}`;
      status.style.color = 'var(--flag)';
      status.setAttribute('role', 'alert');
      status.setAttribute('aria-live', 'assertive');
    }
    if (this.tipTimer) {
      window.clearInterval(this.tipTimer);
      this.tipTimer = 0;
    }
    el.querySelector<HTMLElement>('.loading-bar')?.remove();
    el.querySelector<HTMLElement>('.loading-error-action')?.remove();
    const back = document.createElement('button');
    back.className = 'wide-btn danger loading-error-action';
    back.style.width = '240px';
    back.textContent = 'RETURN TO MENU';
    back.addEventListener('click', () => this.returnToMenu());
    (el.querySelector<HTMLElement>('.loading-core') ?? el).appendChild(back);
    back.focus({ preventScroll: true });
  }
}
