const api = window.__TAURI__;
const win = api?.window.getCurrentWindow();
const el = id => document.getElementById(id);
const fields = document.querySelector('fieldset');
const opacity = el('opacity'), speed = el('speed');
let original, unlisten, busy = false;
let pending = Promise.resolve();

function error(reason) {
  el('message').textContent = String(reason?.message || reason);
}
function values() {
  return {image_opacity: opacity.valueAsNumber, rotation_speed: speed.valueAsNumber};
}
function refresh() {
  for (const slider of [opacity, speed]) {
    const fraction = (slider.valueAsNumber - slider.min) / (slider.max - slider.min);
    slider.style.setProperty('--fill', (fraction * 100) + '%');
  }
  el('percent').textContent = Math.round(opacity.valueAsNumber * 100) + '%';
  el('rate').textContent = speed.valueAsNumber.toFixed(1);
}
function preview(settings) {
  return api?.event.emitTo('main', 'settings-preview', settings);
}
for (const slider of [opacity, speed]) {
  slider.oninput = () => {
    refresh();
    const settings = values();
    // Keep previews ordered, including the final rollback.
    pending = pending.then(() => preview(settings)).catch(error);
  };
}
el('reveal').onclick = () => {
  const show = el('token').type === 'password';
  el('token').type = show ? 'text' : 'password';
  el('reveal').setAttribute('aria-pressed', String(show));
};
document.querySelector('header').onmousedown = e => {
  if (e.button === 0 && !e.target.closest('button')) win?.startDragging().catch(error);
};

async function finish(save) {
  if (busy) return;
  busy = true;
  fields.disabled = el('close').disabled = true;
  el('message').textContent = '';
  try {
    await pending;
    if (save) {
      const config = {
        bot_token: el('token').value.trim(),
        chat_id: el('chat').value.trim(),
        settings: values()
      };
      await api.core.invoke('save_config', {config});
      original = config.settings;
    } else if (original) {
      await preview(original);
    }
    // Release the native close interceptor before requesting close ourselves.
    await unlisten?.();
    unlisten = undefined;
    if (win) await win.close();
    else window.close();
  } catch (reason) {
    error(reason);
    fields.disabled = !original;
    busy = el('close').disabled = false;
  }
}
el('close').onclick = el('cancel').onclick = () => finish(false);
document.onkeydown = e => {
  if (e.key === 'Escape') finish(false);
};
document.querySelector('form').onsubmit = e => {
  e.preventDefault();
  finish(true);
};

async function init() {
  refresh();
  if (!api) {
    fields.disabled = false;
    el('save').disabled = true;
    return;
  }
  try {
    unlisten = await api.event.listen('tauri://close-requested', () => finish(false),
      {target: {kind: 'Window', label: win.label}});
    const config = await api.core.invoke('get_config');
    original = config.settings;
    el('token').value = config.bot_token;
    el('chat').value = config.chat_id;
    opacity.value = original.image_opacity;
    speed.value = original.rotation_speed;
    refresh();
    fields.disabled = false;
  } catch (reason) {
    error(reason);
  }
}
init();
