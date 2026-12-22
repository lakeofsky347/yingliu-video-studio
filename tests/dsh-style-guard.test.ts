import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

/** Strip CSS comments while keeping line indices readable. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '));
}

interface RuleBlock {
  selector: string;
  body: string;
  inHoverMedia: boolean;
  line: number;
}

/** Parse CSS rule blocks tracking whether each rule sits inside `@media (hover: hover)`. */
function parseRules(source: string): RuleBlock[] {
  const css = stripComments(source);
  const rules: RuleBlock[] = [];
  const stack: { header: string; isHoverMedia: boolean }[] = [];
  let buffer = '';
  let line = 1;
  let blockStartLine = 1;

  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === '\n') line++;
    if (ch === '{') {
      const header = buffer.trim();
      buffer = '';
      stack.push({
        header,
        isHoverMedia: /@media\s*\(\s*hover\s*:\s*hover\s*\)/i.test(header),
      });
      blockStartLine = line;
    } else if (ch === '}') {
      const popped = stack.pop();
      if (popped && !popped.header.startsWith('@')) {
        rules.push({
          selector: popped.header,
          body: buffer,
          inHoverMedia: stack.some(entry => entry.isHoverMedia),
          line: blockStartLine,
        });
      }
      buffer = '';
    } else {
      if (!buffer.trim() && !/\s/.test(ch)) blockStartLine = line;
      buffer += ch;
    }
  }
  return rules;
}

test('styles.css follows DSH corner-shape, font-weight, hover-media and token discipline', async () => {
  const file = path.resolve('src/client/styles.css');
  const raw = await fs.readFile(file, 'utf8');
  const css = stripComments(raw);
  const rules = parseRules(raw);

  // 1. Every full-round border-radius (50%, 100%, 999px) must pair with corner-shape: round
  const missingCornerShape: string[] = [];
  for (const rule of rules) {
    if (/border-radius\s*:\s*(?:50%|100%|999px)\b/.test(rule.body) && !/corner-shape\s*:\s*round\b/.test(rule.body)) {
      missingCornerShape.push(`L${rule.line} ${rule.selector}`);
    }
  }
  assert.deepEqual(
    missingCornerShape,
    [],
    `Full-round border-radius must pair with corner-shape: round:\n${missingCornerShape.join('\n')}`,
  );

  // 2. Font weight tops out at 500 in feature CSS
  const heavyWeights: string[] = [];
  for (const rule of rules) {
    if (/(?:^|;|\s)font-weight\s*:\s*(?:600|650|700|800|900|bold)\b/i.test(rule.body)) {
      heavyWeights.push(`L${rule.line} ${rule.selector}`);
    }
  }
  assert.deepEqual(
    heavyWeights,
    [],
    `Feature CSS font-weight must not exceed 500:\n${heavyWeights.join('\n')}`,
  );

  // 3. Every :hover selector must sit inside @media (hover: hover)
  const unguardedHovers: string[] = [];
  for (const rule of rules) {
    if (/:hover\b/.test(rule.selector) && !rule.inHoverMedia) {
      unguardedHovers.push(`L${rule.line} ${rule.selector}`);
    }
  }
  assert.deepEqual(
    unguardedHovers,
    [],
    `Wrap :hover rules inside @media (hover: hover):\n${unguardedHovers.join('\n')}`,
  );

  // 4. Legacy emerald / marble / dark-slate hardcoded hexes must not remain
  const banned = ['#0f8264', '#22b58e', '#eae9e4', '#33424e', '#17232d', '#7bd6bd'];
  const foundBanned = banned.filter(hex => css.toLowerCase().includes(hex));
  assert.deepEqual(foundBanned, [], `Legacy hardcoded colors found: ${foundBanned.join(', ')}`);
});
