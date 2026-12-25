// Runs inside the page. Lists visible text below the WCAG AA contrast minimum
// or below the smallest size Home Lab uses. Disabled controls are exempt.
export function weakText() {
  const { document, getComputedStyle, NodeFilter } = globalThis;
  const parse = value => {
    const [r, g, b, a = 1] = value.match(/[\d.]+/g).map(Number);
    return [r, g, b, a];
  };
  const over = (top, under) => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const luminance = color => color.slice(0, 3).map(c => c / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const background = node => {
    const layers = [];
    for (let item = node; item; item = item.parentElement) {
      const color = parse(getComputedStyle(item).backgroundColor);
      if (color[3]) layers.push(color);
      if (color[3] === 1) break;
    }
    return layers.reduceRight((under, top) => over(top, under), [255, 255, 255, 1]);
  };
  const problems = new Set();
  function inspect(node, style, label) {
    const under = background(node);
    const [a, b] = [luminance(over(parse(style.color), under)), luminance(under)];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const size = parseFloat(style.fontSize), large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5) || size < 11) {
      problems.add([node.tagName.toLowerCase() + '.' + node.className, label, ratio.toFixed(2), style.fontSize].join(' | '));
    }
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent.trim(), node = walker.currentNode.parentElement;
    if (!text || node.closest(':disabled, script, style, noscript, option') || !node.checkVisibility({ visibilityProperty: true })) continue;
    inspect(node, getComputedStyle(node), text.slice(0, 40));
  }
  for (const field of document.querySelectorAll('input[placeholder], textarea[placeholder]')) {
    if (field.checkVisibility()) inspect(field, { ...['color', 'fontSize', 'fontWeight'].reduce((all, key) =>
      ({ ...all, [key]: getComputedStyle(field, '::placeholder')[key] }), {}) }, 'placeholder');
  }
  return [...problems];
}
