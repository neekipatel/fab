// fab website script, loaded with defer. Zero dependencies.
// It runs three things: the Copy button, the "Change the factory" toggles, and the scroll walk.
// The <head> of index.html sets two classes on <html> before anything paints:
//   js    scripts run (CSS hides the toggles and the Copy button without it)
//   walk  scripts run and motion is allowed: the floor becomes a sticky scroll walk
// Without walk, the floor is static: the card sits in the tray and every station's text is stacked.
(() => {
  const root = document.documentElement;

  // Copy the install command, with a visible state that reverts.
  const status = document.getElementById('copy-status');
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    let timer;
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
      } catch {
        const range = document.createRange();
        range.selectNodeContents(document.getElementById('install-cmd'));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        status.textContent = 'Selected. Press Ctrl+C or Cmd+C to copy.';
        return;
      }
      btn.textContent = 'Copied';
      btn.dataset.state = 'copied';
      status.textContent = 'Install command copied.';
      clearTimeout(timer);
      timer = setTimeout(() => {
        btn.textContent = 'Copy';
        delete btn.dataset.state;
        status.textContent = '';
      }, 2000);
    });
  });

  // Edit the factory: each toggle adds or removes one edit, in the YAML excerpt and on the close-up floor.
  const custom = document.getElementById('customize');
  const editStatus = document.getElementById('edit-status');
  const said = {
    model: ['review now runs on Opus.', 'review runs on the session model again.'],
    stage: ['Added a security review stage after evidence capture.', 'Removed the security review stage.'],
    gate: ['Added a gate: fab asks before it opens the pull request.', 'Removed the gate before the pull request.'],
  };
  custom.querySelectorAll('.edit').forEach((b) => {
    const k = b.dataset.edit;
    b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      custom.classList.toggle(`is-${k}`, on);
      editStatus.textContent = said[k][on ? 0 : 1];
    });
  });

  // The walk: scroll progress 0-1 over the floor section drives the scene.
  const floor = document.getElementById('floor');
  const svg = floor.querySelector('.scene');
  const path = document.getElementById('belt-path');
  const card = document.getElementById('card');
  const cardLabel = document.getElementById('card-label');
  const home = card.getAttribute('transform');
  const stops = path.dataset.stops.split(',').map(Number);
  const N = stops.length;                    // 12 stations: dock ... tray
  const items = [...floor.querySelectorAll('.stations > li')];
  const buttons = [...floor.querySelectorAll('.jump button')];
  const machines = [...svg.querySelectorAll('[data-station]')];
  const gates = [...svg.querySelectorAll('[data-gate]')];
  const gateStep = { 1: 2, 2: 4 };           // a gate opens during its "you approve" station
  const strip = floor.querySelector('.jump ol');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(max-width: 900px)');
  const VIEW = [1200, 700], CAM = [620, 362];
  let active = -1;
  let queued = false;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const ease = (t) => t * t * (3 - 2 * t);
  const range = () => Math.max(1, floor.offsetHeight - innerHeight);

  function setActive(i) {
    active = i;
    items.forEach((li, k) => li.classList.toggle('is-active', k === i));
    buttons.forEach((b, k) => {
      if (k === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      b.dataset.state = k < i ? 'done' : '';
    });
    if (narrow.matches && buttons[i]) {
      const left = buttons[i].getBoundingClientRect().left - strip.getBoundingClientRect().left;
      strip.scrollTo({ left: strip.scrollLeft + left - 24, behavior: 'smooth' });
    }
  }

  function render() {
    queued = false;
    if (!root.classList.contains('walk')) return;
    const p = clamp(-floor.getBoundingClientRect().top / range(), 0, 1);
    floor.style.setProperty('--p', p.toFixed(4));
    const f = p * N;
    const i = Math.min(N - 1, Math.floor(f));
    const t = f - i;                         // dwell for the first 55%, then move on
    const move = i < N - 1 ? ease(clamp((t - 0.55) / 0.45, 0, 1)) : 0;
    const len = stops[i] + (i < N - 1 ? (stops[i + 1] - stops[i]) * move : 0);
    const pt = path.getPointAtLength(len);
    const at = `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`;
    card.setAttribute('transform', at);
    cardLabel.setAttribute('transform', at);
    machines.forEach((g) => g.classList.toggle('is-on', i >= Number(g.dataset.station)));
    gates.forEach((g) => {
      const s = gateStep[g.dataset.gate];
      g.classList.toggle('is-open', i > s || (i === s && t > 0.5));
    });
    floor.classList.toggle('is-done', i === N - 1);

    // On narrow screens the camera follows the card; on wide ones it shows the whole floor.
    if (narrow.matches) {
      const vx = clamp(pt.x - CAM[0] / 2, 0, VIEW[0] - CAM[0]);
      const vy = clamp(pt.y - CAM[1] / 2, 0, VIEW[1] - CAM[1]);
      svg.setAttribute('viewBox', `${vx.toFixed(1)} ${vy.toFixed(1)} ${CAM[0]} ${CAM[1]}`);
    } else {
      svg.setAttribute('viewBox', `0 0 ${VIEW[0]} ${VIEW[1]}`);
    }

    if (i !== active) setActive(i);
  }

  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };

  function setMode() {
    root.classList.toggle('walk', !reduce.matches);
    if (reduce.matches) {
      // Static: the card in the tray, every machine lit, every station's text stacked.
      card.setAttribute('transform', home);
      cardLabel.setAttribute('transform', home);
      svg.setAttribute('viewBox', `0 0 ${VIEW[0]} ${VIEW[1]}`);
      floor.classList.remove('is-done');
      floor.style.removeProperty('--p');
      machines.forEach((g) => g.classList.remove('is-on'));
      gates.forEach((g) => g.classList.remove('is-open'));
      items.forEach((li) => li.classList.remove('is-active'));
      active = -1;
    } else {
      render();
    }
  }

  buttons.forEach((b) => b.addEventListener('click', () => {
    const k = Number(b.dataset.go);
    const top = floor.getBoundingClientRect().top + scrollY + ((k + 0.25) / N) * range();
    scrollTo({ top, behavior: reduce.matches ? 'auto' : 'smooth' });
  }));
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  narrow.addEventListener('change', queue);
  reduce.addEventListener('change', setMode);
  setMode();
})();
