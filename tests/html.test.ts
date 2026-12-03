import { describe, expect, it } from 'vitest';
import { escapeAttr, escapeText } from '../src/ui/html';

describe('HTML escaping contexts', () => {
  it('escapes markup but leaves quotes literal in text content', () => {
    expect(escapeText(`<b>&"'</b>`)).toBe(`&lt;b&gt;&amp;"'&lt;/b&gt;`);
  });

  it('escapes both quote styles in a quoted attribute', () => {
    expect(escapeAttr(`<b>&"'</b>`)).toBe(`&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;`);
  });
});
