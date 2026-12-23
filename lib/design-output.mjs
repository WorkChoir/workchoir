import { AppError } from './store.mjs';

export const isDesigner = agent => (agent?.roleTemplateSnapshot?.baseRoleTemplateId ?? agent?.roleTemplateId) === 'designer';

export const designInstructions = `
Every proposed design needs actual desktop and phone images in this handoff. This requirement overrides any permission to submit only text wireframes. WorkChoir renders the images locally from your drawings. Write data only. Do not write application code or execute a renderer.
In result.json include "designs" with one entry per direction (1–4), each shaped like
{"title":"Direction name","desktop":{"height":1000,"background":"#FFFFFF","layers":[]},"mobile":{"height":1200,"background":"#FFFFFF","layers":[]}}.
Desktop is 1280px wide and mobile is 390px. Choose heights from 360 to 3000px. Fill BOTH layers arrays in paint order with 3–200 objects. Use rectangles {"x":32,"y":50,"width":200,"height":52,"color":"#1247AA","radius":8} and single lines of text {"x":48,"y":64,"text":"Explore the work","size":18,"weight":600,"color":"#FFFFFF"}. Coordinates are integer pixels from the top left. Use six-digit hex colors. Size is 10–120, weight is 400, 500, 600 or 700. Break copy into multiple lines yourself. Keep each box and text origin within its screen.
Show the actual proposed changes with representative content, hierarchy, controls and responsive layout. Label unverified copy. Include at least two visible text labels and one shape per screen. Make each alternative visually distinct. Do not list these generated images in artifacts. Keep declaring any other requested files normally. Draw every direction discussed in your brief, including alternatives. Use its same title and summarize what changed. Set requiresCode to true for changes to a client implementation, false for a design-only study. A written proposal alone cannot advance. If no proposal is possible, ask a blocking question.
`;

function check(ok, message) {
  if (!ok) throw new AppError(422, 'design_incomplete', message);
}
const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const color = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

// Only bounded drawing primitives cross the sandbox boundary. No HTML, URLs,
// external fonts, scripts or worker-supplied drawing commands are executed.
function screen(createCanvas, width, spec, mediaType) {
  check(spec && integer(spec.height, 360, 3000) && color(spec.background), 'Each screen needs a valid height and background.');
  const { height, layers } = spec;
  check(Array.isArray(layers) && integer(layers.length, 3, 200), 'Each screen needs 3–200 layers.');
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = spec.background;
  ctx.fillRect(0, 0, width, height);
  let labels = 0, boxes = 0;
  for (const layer of layers) {
    check(layer && color(layer.color), 'Use a hex color for each layer.');
    const { x, y, text, size, weight = 400, radius = 0 } = layer;
    check(integer(x, 0, width - 1) && integer(y, 0, height - 1), 'Place every layer inside its screen.');
    ctx.fillStyle = layer.color;
    if (text !== undefined) {
      check(typeof text === 'string' && text.trim() && text.length <= 200 && !/[\r\n]/.test(text)
        && integer(size, 10, 120) && [400, 500, 600, 700].includes(weight) && y + size <= height && x + 10 <= width,
      'Use short single lines of text within the canvas.');
      ctx.font = `${weight} ${size}px sans-serif`;
      ctx.textBaseline = 'top';
      ctx.fillText(text, x, y, width - x);
      labels++;
    } else {
      check(integer(layer.width, 1, width - x) && integer(layer.height, 1, height - y) && integer(radius, 0, 1000),
        'Keep all rectangles inside their screen.');
      ctx.beginPath();
      ctx.roundRect(x, y, layer.width, layer.height, Math.min(radius, layer.width / 2, layer.height / 2));
      ctx.fill();
      boxes++;
    }
  }
  check(labels >= 2 && boxes > 0, 'Include at least two labels and a shape in each mockup.');
  const pixels = ctx.getImageData(0, 0, width, height).data;
  check(pixels.some((v, i) => v !== pixels[i % 4]), 'A rendered mockup is blank.');
  return canvas.toBuffer(mediaType);
}

export async function renderDesigns(designs, formats) {
  check(Array.isArray(designs) && integer(designs.length, 1, 4), 'The Designer must supply desktop and mobile layouts for each proposal.');
  const mediaType = formats.includes('image/png') ? 'image/png' : 'image/jpeg';
  check(formats.includes(mediaType), 'Approve PNG or JPEG output in the Designer step.');
  const { createCanvas } = await import('@napi-rs/canvas');
  const files = [], names = new Set();
  for (const [i, proposal] of designs.entries()) {
    const title = typeof proposal?.title === 'string' && proposal.title.trim();
    check(title && title.length <= 100 && !names.has(title), 'Give every direction a distinct short title.');
    names.add(title);
    for (const [viewport, width] of [['desktop', 1280], ['mobile', 390]]) {
      const content = screen(createCanvas, width, proposal[viewport], mediaType);
      check(!files.some(other => other.content.equals(content)), 'Each proposal needs distinct desktop and mobile mockups.');
      files.push({ name: `proposal-${i + 1}-${viewport}.${mediaType === 'image/png' ? 'png' : 'jpg'}`,
        mediaType, content, design: { title, viewport, count: designs.length } });
    }
  }
  return files;
}
