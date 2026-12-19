for (const button of document.querySelectorAll('.copy')) {
  if (!navigator.clipboard) continue;
  button.hidden = false;
  button.addEventListener('click', async () => {
    const code = button.parentElement.querySelector('code');
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = 'Copied';
    } catch {
      const selection = window.getSelection();
      selection.selectAllChildren(code);
      button.textContent = 'Selected';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1800);
  });
}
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
