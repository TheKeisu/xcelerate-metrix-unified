const bars = '.bar-base, .bar-missing, .bar-model';
let pointerBar = null;
let focusBar = null;

function show(bar) {
  const detail = document.querySelector('#chart-hover-detail'); if (!detail) return;
  const text = bar?.dataset.tooltip || bar?.getAttribute('aria-label') || '';
  if (!text) { detail.hidden = true; return; }
  detail.textContent = text; detail.hidden = false;
}
function current() { show(focusBar || pointerBar); }

document.addEventListener('pointerover', (event) => {
  const bar = event.target instanceof Element ? event.target.closest(bars) : null;
  if (!bar || bar === pointerBar) return;
  pointerBar = bar; current();
});
document.addEventListener('pointerout', (event) => {
  const from = event.target instanceof Element ? event.target.closest(bars) : null;
  const to = event.relatedTarget instanceof Element ? event.relatedTarget.closest(bars) : null;
  if (!from || from === to) return;
  pointerBar = to; current();
});
document.addEventListener('focusin', (event) => {
  const bar = event.target instanceof Element ? event.target.closest(bars) : null;
  if (!bar) return;
  focusBar = bar; current();
});
document.addEventListener('focusout', (event) => {
  const from = event.target instanceof Element ? event.target.closest(bars) : null;
  const to = event.relatedTarget instanceof Element ? event.relatedTarget.closest(bars) : null;
  if (!from || from === to) return;
  focusBar = to; current();
});
