const copyStatus = document.createElement('p');
copyStatus.className = 'visually-hidden';
copyStatus.setAttribute('role', 'status');
document.body.append(copyStatus);
for (const button of document.querySelectorAll('.copy')) {
  if (!navigator.clipboard) continue;
  button.hidden = false;
  const name = button.parentElement.querySelector('code').textContent.trim().split('\n')[0];
  button.setAttribute('aria-label', 'Copy ' + name);
  button.addEventListener('click', async () => {
    const code = button.parentElement.querySelector('code');
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = 'Copied';
      copyStatus.textContent = 'Copied ' + name;
    } catch {
      const selection = window.getSelection();
      selection.selectAllChildren(code);
      button.textContent = 'Selected';
      copyStatus.textContent = 'Selected. Copy it with your keyboard.';
    }
    setTimeout(() => { button.textContent = 'Copy'; copyStatus.textContent = ''; }, 1800);
  });
}
const replies = document.querySelectorAll('[data-reply]');
for (const reply of replies) {
  reply.addEventListener('click', () => {
    for (const other of replies) other.setAttribute('aria-pressed', String(other === reply));
    for (const plan of document.querySelectorAll('[data-plan]')) {
      plan.hidden = plan.dataset.plan !== reply.dataset.reply;
    }
    const result = document.querySelector('#sample-plan');
    if (result.getBoundingClientRect().bottom > window.innerHeight) result.scrollIntoView({ block: 'nearest' });
  });
}
if (replies.length) document.querySelector('.sample-options').hidden = false;

const choices = document.querySelectorAll('[data-choice]');
for (const choice of choices) {
  choice.addEventListener('click', () => {
    for (const other of choices) other.setAttribute('aria-pressed', String(other === choice));
    document.querySelector('#answer').textContent = choice.dataset.choice === 'owner'
      ? 'Yes. Both times have a source. The owner needs to resolve the conflict before you can verify either notice.'
      : 'That matches one notice. What would let you rule out the other time?';
  });
}
const links = [...document.querySelectorAll('aside a')];
function locationInGuide() {
  const active = window.scrollY + window.innerHeight >= document.body.offsetHeight - 4
    ? links.at(-1) : links.findLast(link => document.querySelector(link.hash).getBoundingClientRect().top < 115);
  for (const link of links) {
    if (link === active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('scroll', locationInGuide, { passive: true });
locationInGuide();

function tryOption(selector, onSelect) {
  const options = document.querySelectorAll(selector);
  for (const button of options) {
    button.addEventListener('click', () => {
      for (const option of options) option.setAttribute('aria-pressed', String(option === button));
      onSelect(button.dataset);
    });
  }
}

const stage = document.querySelector('#stage');
if (stage) {
  const status = document.querySelector('#status');
  const effect = document.querySelector('#effect');
  const paths = {
    reset: [stage.textContent, status.textContent, effect.textContent],
    answer: ['Change 2 · Show the hours', 'Checking scope · Use the visitor page',
      'If the page fits the approved paths, the worker can retry change 2. You still review the next patch.'],
    revise: ['New plan · All library branches', 'Design review · One calendar for all branches',
      'The first merge stays. Change 2 stops. Review the revised design before the next worker starts.']
  };
  tryOption('[data-path]', ({ path }) => {
    [stage.textContent, status.textContent, effect.textContent] = paths[path];
  });
}
tryOption('[data-limit]', ({ limit }) => {
  const archive = document.querySelector('#archive');
  archive.textContent = limit === '2' ? 'Running' : 'Waiting for provider';
  archive.classList.toggle('running', limit === '2');
});
