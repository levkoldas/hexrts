export function manualShell(body: string): string {
  return `<div class="manual-toolbar">
      <label class="manual-search">
        <span>SEARCH DOCTRINE</span>
        <input type="search" data-manual-search placeholder="ORDER / SYSTEM / TERM" autocomplete="off" spellcheck="false">
      </label>
      <span class="manual-count" data-manual-count role="status" aria-live="polite" aria-atomic="true">LOADING</span>
    </div>
    <div class="manual-shell">
      <nav class="manual-nav" data-manual-nav aria-label="Manual sections"></nav>
      <div class="manual-content" data-manual-content>${body}</div>
    </div>
    <div class="manual-empty hidden" data-manual-empty><span class="empty-mark">◇</span><b>NO DOCTRINE MATCHES</b><span>Try a broader system or order keyword.</span></div>`;
}

interface ManualSection {
  section: HTMLElement;
  heading: string;
  button: HTMLButtonElement;
  text: string;
}

/**
 * Turn the shared manual markup into a navigable reference: section index,
 * live filtering and scroll-linked active state. The manual body is trusted
 * static content, so headings are read straight from the mounted DOM.
 */
export function initManual(root: HTMLElement): (() => void) | undefined {
  const content = root.querySelector<HTMLElement>('[data-manual-content]');
  const nav = root.querySelector<HTMLElement>('[data-manual-nav]');
  const shell = root.querySelector<HTMLElement>('.manual-shell');
  const search = root.querySelector<HTMLInputElement>('[data-manual-search]');
  const empty = root.querySelector<HTMLElement>('[data-manual-empty]');
  const count = root.querySelector<HTMLElement>('[data-manual-count]');
  if (!content || !nav) return;
  const sections: ManualSection[] = [];
  for (const section of content.querySelectorAll<HTMLElement>(':scope > section')) {
    const heading = section.querySelector('h3')?.textContent?.trim() || `Section ${sections.length + 1}`;
    const id = `manual-${sections.length + 1}`;
    section.id = id;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'manual-nav-item';
    button.dataset['manualTarget'] = id;
    button.innerHTML = `<span>${String(sections.length + 1).padStart(2, '0')}</span><b>${heading}</b>`;
    nav.appendChild(button);
    sections.push({ section, heading, button, text: section.textContent?.toLowerCase() ?? '' });
  }
  if (count) count.textContent = `${sections.length.toString().padStart(2, '0')} SECTIONS`;

  let active = '';
  let frame = 0;
  const setActive = (id: string): void => {
    if (id === active) return;
    active = id;
    for (const item of sections) {
      const selected = item.section.id === id;
      item.button.classList.toggle('active', selected);
      item.button.setAttribute('aria-current', selected ? 'true' : 'false');
    }
  };
  const onScroll = (): void => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      // Compare viewport rectangles so the panel's own offset (menu plate vs
      // modal) and filtered sections cannot shift the active heading.
      const top = content.getBoundingClientRect().top + 20;
      let current = sections[0];
      for (const item of sections) {
        if (item.section.hidden) continue;
        if (item.section.getBoundingClientRect().top <= top) current = item;
      }
      if (current) setActive(current.section.id);
    });
  };
  content.addEventListener('scroll', onScroll, { passive: true });
  setActive(sections[0]?.section.id ?? '');

  const onClick = (event: MouseEvent): void => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-manual-target]');
    if (!target) return;
    const id = target.dataset['manualTarget'];
    const item = sections.find((entry) => entry.section.id === id);
    if (!item) return;
    const targetTop =
      content.scrollTop +
      item.section.getBoundingClientRect().top -
      content.getBoundingClientRect().top -
      4;
    const reduced = document.documentElement.dataset['motion'] === 'reduced';
    content.scrollTo({
      top: Math.max(0, targetTop),
      behavior: reduced ? 'auto' : 'smooth',
    });
    setActive(item.section.id);
  };
  nav.addEventListener('click', onClick);

  const filter = (): void => {
    const query = (search?.value ?? '').trim().toLowerCase();
    let shown = 0;
    for (const item of sections) {
      const match = !query || item.heading.toLowerCase().includes(query) || item.text.includes(query);
      item.section.hidden = !match;
      item.button.hidden = !match;
      if (match) shown++;
    }
    if (empty) empty.classList.toggle('hidden', shown > 0);
    if (shell) shell.classList.toggle('hidden', shown === 0);
    if (count) count.textContent = query ? `${shown} MATCH${shown === 1 ? '' : 'ES'}` : `${sections.length.toString().padStart(2, '0')} SECTIONS`;
    const first = sections.find((item) => !item.section.hidden);
    if (first) {
      content.scrollTop = 0;
      setActive(first.section.id);
    }
  };
  search?.addEventListener('input', filter);

  const onSearchKey = (event: KeyboardEvent): void => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== 'Escape' || !search?.value) return;
    event.preventDefault();
    event.stopPropagation();
    search.value = '';
    filter();
  };
  search?.addEventListener('keydown', onSearchKey);

  // The manual is mounted immediately before this runs; focus is still on the
  // dialog/menu shell. Put it in the search field so typing filters at once.
  search?.focus({ preventScroll: true });

  return () => {
    content.removeEventListener('scroll', onScroll);
    nav.removeEventListener('click', onClick);
    search?.removeEventListener('input', filter);
    search?.removeEventListener('keydown', onSearchKey);
    if (frame) cancelAnimationFrame(frame);
  };
}
