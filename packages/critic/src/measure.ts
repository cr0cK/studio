/**
 * The in-page measurements of the render checks (FND §4.2). `measure` runs inside Chromium: it is
 * serialised with `toString()`, so it uses nothing from this module.
 */
export interface MeasureArgs {
  spaceValues: number[];
  minTarget: number;
  /** Component name to its contract's `truncate`. */
  truncate: Record<string, boolean>;
  /** Component name to its contract's `interactive`. */
  interactive: Record<string, boolean>;
  sizeClass: 'compact' | 'medium' | 'expanded';
}

export interface RawFinding {
  check: string;
  severity: 'error' | 'warning';
  message: string;
  nodes: string[];
  component?: string | undefined;
}

export function measure(args: MeasureArgs): RawFinding[] {
  const out: RawFinding[] = [];
  const nodeOf = (el: Element | null): string | undefined =>
    el?.closest('[data-studio-node]')?.getAttribute('data-studio-node') ?? undefined;
  const componentOf = (el: Element | null): string | undefined =>
    el?.closest('[data-studio-component]')?.getAttribute('data-studio-component') ?? undefined;
  const add = (
    check: string,
    message: string,
    els: (Element | null)[],
    severity: 'error' | 'warning' = 'error',
  ) => {
    const nodes = [...new Set(els.map(nodeOf).filter((n): n is string => n !== undefined))];
    const component = els[0] ? componentOf(els[0]) : undefined;
    out.push({ check, severity, message, nodes, ...(component ? { component } : {}) });
  };
  const tag = (el: Element) => el.tagName.toLowerCase();
  const inSvg = (el: Element) => el.closest('svg') !== null && tag(el) !== 'svg';
  const hasBox = (el: Element) => {
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.display !== 'contents' && el.getClientRects().length > 0;
  };
  /** The element a wrapper of a non-element root stands for. */
  const boxOf = (el: Element): Element =>
    getComputedStyle(el).display === 'contents' ? (el.firstElementChild ?? el) : el;
  const px = (value: string): number => {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? n : 0;
  };
  /** A gap as laid out: a percentage or calc() is resolved against the content box, as Chromium does. */
  const usedGap = (el: Element, input: string, axis: 'width' | 'height'): number => {
    let value = input;
    if (/^-?[\d.]+px$/.test(value)) return px(value);
    // A percentage row gap reads the container's height: 0 unless that is definite, which a page
    // of flowing content never is.
    if (axis === 'height' && value.includes('%')) return 0;
    const cs = getComputedStyle(el);
    // Computed width and height are layout pixels, whatever transform the element sits under.
    const outer = px(axis === 'width' ? cs.width : cs.height);
    const inset =
      cs.boxSizing === 'border-box'
        ? axis === 'width'
          ? px(cs.paddingLeft) +
            px(cs.paddingRight) +
            px(cs.borderLeftWidth) +
            px(cs.borderRightWidth)
          : px(cs.paddingTop) +
            px(cs.paddingBottom) +
            px(cs.borderTopWidth) +
            px(cs.borderBottomWidth)
        : 0;
    const box = outer - inset;
    // Percentages read the content box: write them as pixels, so the probe's padding box is moot.
    const resolved = value.replace(
      /(-?[\d.]+)%/g,
      (_, n: string) => `${(Number.parseFloat(n) * Math.max(box, 0)) / 100}px`,
    );
    value = resolved;
    const before = (el as HTMLElement).style.position;
    if (cs.position === 'static') (el as HTMLElement).style.position = 'relative';
    const probe = document.createElement('div');
    probe.style.cssText = `position:absolute;visibility:hidden;padding:0;border:0;margin:0;${axis}:${value}`;
    el.appendChild(probe);
    const used = px(getComputedStyle(probe)[axis]);
    probe.remove();
    (el as HTMLElement).style.position = before;
    return used;
  };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02;
  const all = [...document.body.querySelectorAll('*')].filter(
    (el) => !inSvg(el) && !['script', 'style'].includes(tag(el)),
  );
  const marginOf = (el: Element): number[] => {
    // The typed computed value keeps `auto`, which the used value turns into pixels.
    const map = (
      el as Element & { computedStyleMap?: () => Map<string, unknown> }
    ).computedStyleMap?.();
    return ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'].map((name) => {
      const typed = map?.get(name) as { toString(): string } | undefined;
      if (typed && String(typed) === 'auto') return 0;
      return px(getComputedStyle(el).getPropertyValue(name));
    });
  };

  // off-scale-spacing
  for (const el of all) {
    if (!hasBox(el)) continue;
    const cs = getComputedStyle(el);
    const bad: string[] = [];
    const sides = ['top', 'right', 'bottom', 'left'];
    const margins = marginOf(el);
    const values: [string, number][] = [
      ...sides.map((s): [string, number] => [
        `padding-${s}`,
        px(cs.getPropertyValue(`padding-${s}`)),
      ]),
      ...sides.map((s, i): [string, number] => [`margin-${s}`, margins[i] as number]),
      ['row-gap', cs.rowGap === 'normal' ? 0 : usedGap(el, cs.rowGap, 'height')],
      ['column-gap', cs.columnGap === 'normal' ? 0 : usedGap(el, cs.columnGap, 'width')],
    ];
    for (const [name, value] of values) {
      if (near(value, 0) || args.spaceValues.some((s) => near(s, value))) continue;
      bad.push(`${name} ${Math.round(value * 100) / 100}px`);
    }
    if (bad.length > 0) {
      add(
        'off-scale-spacing',
        `<${tag(el)}> has ${bad.join(', ')}, off the space scale (${args.spaceValues.join(', ')})`,
        [el],
      );
    }
  }

  // kit-margin
  for (const el of document.body.querySelectorAll('[data-studio-component]')) {
    const root = boxOf(el);
    if (root === el && getComputedStyle(el).display === 'contents') continue;
    const margins = marginOf(root);
    if (margins.some((m) => !near(m, 0))) {
      add(
        'kit-margin',
        `the root of ${el.getAttribute('data-studio-component')} has a margin of ${margins.join(' ')} px`,
        [el],
      );
    }
  }

  // alignment
  for (const stack of document.body.querySelectorAll('[data-studio-type="Stack"]')) {
    const align = stack.getAttribute('data-studio-align');
    if (align !== 'start' && align !== 'stretch') continue;
    const blocks = [...stack.children]
      .map(boxOf)
      .filter((c) => {
        const d = getComputedStyle(c).display;
        return hasBox(c) && d !== 'inline' && !d.startsWith('inline-');
      })
      .map((c) => ({ el: c, left: c.getBoundingClientRect().left }));
    const off = new Set<Element>();
    for (const a of blocks) {
      for (const b of blocks) {
        const d = Math.abs(a.left - b.left);
        if (a !== b && d >= 1 - 0.02 && d <= 3 + 0.02) {
          off.add(a.el);
          off.add(b.el);
        }
      }
    }
    if (off.size > 0) {
      add(
        'alignment',
        `children of a Stack (align ${align}) have left edges 1 to 3 px apart: ${blocks
          .map((b) => Math.round(b.left * 100) / 100)
          .join(', ')}`,
        [...off],
      );
    }
  }

  // touch-target
  const targets = new Set<Element>();
  for (const el of document.body.querySelectorAll('[data-studio-component]')) {
    const component = el.getAttribute('data-studio-component') as string;
    if (el.classList.contains('studio-error-box')) continue;
    if (args.interactive[component]) targets.add(boxOf(el));
  }
  for (const el of document.body.querySelectorAll(
    'button, a, input, select, textarea, [role="button"]',
  )) {
    if (el instanceof HTMLInputElement && el.type === 'hidden') continue;
    targets.add(el);
  }
  for (const el of targets) {
    let measured: Element = el;
    const label = el.closest('label');
    if (label && ['input', 'select', 'textarea'].includes(tag(el))) {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const hidden =
        cs.opacity === '0' ||
        (cs.clip !== 'auto' && cs.clip !== '') ||
        cs.clipPath !== 'none' ||
        r.width <= 1 ||
        r.height <= 1;
      if (hidden) measured = label;
    }
    const cs = getComputedStyle(measured);
    if (cs.visibility === 'hidden' || !hasBox(measured)) continue;
    const r = measured.getBoundingClientRect();
    if (r.width < args.minTarget - 0.5 || r.height < args.minTarget - 0.5) {
      add(
        'touch-target',
        `${tag(measured)} is ${Math.round(r.width * 10) / 10} × ${Math.round(r.height * 10) / 10} px, under ${args.minTarget} × ${args.minTarget}`,
        [measured],
      );
    }
  }

  // overflow
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) {
    const wide = all.filter((el) => el.getBoundingClientRect().right > root.clientWidth + 1);
    add(
      'overflow',
      `the document scrolls horizontally (${root.scrollWidth} px in ${root.clientWidth} px)`,
      wide.slice(0, 5),
    );
  }
  for (const el of all) {
    const cs = getComputedStyle(el);
    if (cs.overflowX !== 'visible' || !hasBox(el) || tag(el) === 'svg') continue;
    if (
      cs.display.startsWith('inline') &&
      cs.display !== 'inline-block' &&
      cs.display !== 'inline-flex'
    )
      continue;
    if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) {
      add(
        'overflow',
        `<${tag(el)}> has content ${el.scrollWidth} px wide in a box of ${el.clientWidth} px`,
        [el],
      );
    }
  }

  // truncation
  for (const el of all) {
    if (!hasBox(el) || (el.textContent ?? '').trim() === '') continue;
    const cs = getComputedStyle(el);
    const clamp = (cs as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp;
    const scroller =
      ['auto', 'scroll'].includes(cs.overflowX) || ['auto', 'scroll'].includes(cs.overflowY);
    if (scroller) continue;
    const clippedX =
      ['hidden', 'clip'].includes(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
    const clippedY =
      ['hidden', 'clip'].includes(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
    const ellipsis = cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1;
    const clamped =
      clamp !== undefined && clamp !== 'none' && el.scrollHeight > el.clientHeight + 1;
    // A reference clips its screen to the viewport on purpose (HOF §6): that is not cut text.
    if (
      el.classList.contains('studio-screen') &&
      !clippedX &&
      !ellipsis &&
      !clamped &&
      Math.abs(el.clientHeight - window.innerHeight) <= 1
    )
      continue;
    if (!clippedX && !clippedY && !ellipsis && !clamped) continue;
    const comp = el.closest('[data-studio-component]');
    const name = comp?.getAttribute('data-studio-component');
    if (!name || !args.truncate[name]) {
      add(
        'truncation',
        `text is cut in ${name ?? `<${tag(el)}>`}, whose contract has no truncate: true`,
        [el],
      );
      continue;
    }
    // The full text is available when the element, or one around it in the component, has it.
    const squash = (t: string) => t.replace(/\s+/g, ' ').trim();
    const text = squash(el.textContent ?? '');
    let full: Element | null = el.closest('[title], [aria-label]');
    let supplied = false;
    while (full && comp?.contains(full)) {
      const labels = ['title', 'aria-label'].map((a) => squash(full?.getAttribute(a) ?? ''));
      if (labels.some((label) => label !== '' && label.includes(text))) {
        supplied = true;
        break;
      }
      full = full.parentElement?.closest('[title], [aria-label]') ?? null;
    }
    if (!supplied) {
      add(
        'truncation',
        `truncated text in ${name} has no accessible full text (title or aria-label)`,
        [el],
      );
    }
  }

  // line-length
  for (const el of document.body.querySelectorAll('[data-studio-role="body"]')) {
    if (!hasBox(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (tops.size < 2) continue;
    const average = text.length / tops.size;
    if (average > 75) {
      add('line-length', `body text averages ${Math.round(average)} characters per line, over 75`, [
        el,
      ]);
    } else if (average < 45 && args.sizeClass !== 'compact') {
      add(
        'line-length',
        `body text averages ${Math.round(average)} characters per line, under 45`,
        [el],
        'warning',
      );
    }
  }

  // heading-order
  const headings = [...document.body.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(hasBox);
  const h1 = headings.filter((h) => tag(h) === 'h1');
  if (h1.length !== 1) {
    add('heading-order', `the page has ${h1.length} h1, expected exactly one`, h1);
  }
  let previous: number | undefined;
  for (const h of headings) {
    const level = Number(tag(h).slice(1));
    if (previous !== undefined && level > previous + 1) {
      add('heading-order', `heading level skipped: h${previous} then h${level}`, [h]);
    }
    previous = level;
  }
  return out;
}
