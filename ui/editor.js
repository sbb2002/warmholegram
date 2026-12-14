const palette = ['#8b7bff','#5ce1ff','#ffb25c','#6dff9e','#ff6ad5','#ff7a7a'];

function createEditor(invoke, preview, finish) {
  const el = id => document.getElementById(id);
  const form = el('editor'), fields = form.querySelector('fieldset');
  const chat = el('chat_id'), token = el('bot_token'), name = el('name');
  const confirm = el('confirm'), custom = el('custom');
  const swatches = [];
  let original, prefs, busy, fresh;

  function mask(input, eye, show) {
    input.type = show ? 'text' : 'password';
    eye.setAttribute('aria-pressed', String(show));
  }
  for (const [input,eye] of [[chat,el('chatEye')],[token,el('tokenEye')]]) {
    eye.onclick = () => mask(input,eye,input.type === 'password');
  }
  function conceal() {
    mask(chat,el('chatEye'),false);
    mask(token,el('tokenEye'),false);
  }
  function color(value) {
    custom.value = value;
    swatches.forEach((button,i) => button.setAttribute('aria-pressed', String(palette[i] === value)));
    preview(name.value,value);
  }
  for (const value of palette) {
    const button = document.createElement('button');
    button.type = 'button';
    button.style.backgroundColor = value;
    button.setAttribute('aria-label',value);
    button.onclick = () => color(value);
    el('swatches').append(button);
    swatches.push(button);
  }
  custom.oninput = () => color(custom.value);
  name.oninput = () => preview(name.value,custom.value);
  function message(text = '', field = null) {
    el('chatError').textContent = field === 'chat_id' ? text : '';
    el('tokenError').textContent = field === 'chat_id' ? '' : text;
    fields.classList.toggle('hasError',Boolean(text));
  }
  function lock(value) {
    busy = value;
    fields.disabled = el('trash').disabled = el('keep').disabled = el('remove').disabled = value;
    el('save').textContent = value ? '확인 중…' : '저장';
  }
  function begin(panel,target,config,isNew) {
    original = target;
    fresh = isNew;
    prefs = {side:config.dock.side,autostart:config.autostart};
    name.value = target.name;
    chat.value = target.chat_id;
    token.value = target.bot_token;
    el('autostart').checked = prefs.autostart;
    el(prefs.side).checked = true;
    el('trash').hidden = fresh;
    el('cancel').textContent = '취소';
    conceal();
    message();
    lock(false);
    color(target.color);
    panel.append(form);
    form.hidden = false;
    confirm.hidden = true;
    name.focus({preventScroll:true});
  }
  function close(result) {
    conceal();
    name.value = chat.value = token.value = '';
    original = null;
    form.hidden = true;
    document.body.append(form);
    finish(result);
  }
  function escape() {
    if (busy) return;
    if (!confirm.hidden) {
      confirm.hidden = true;
      fields.disabled = el('trash').disabled = false;
      el('trash').focus();
    } else close();
  }
  el('cancel').onclick = el('keep').onclick = escape;
  el('trash').onclick = () => {
    if (fresh || busy) return;
    conceal();
    el('question').textContent = '“' + (name.value.trim() || original.name) + '” 대화방을 지울까요?';
    fields.disabled = el('trash').disabled = true;
    confirm.hidden = false;
    el('keep').focus();
  };
  el('remove').onclick = async () => {
    if (busy || fresh || confirm.hidden) return;
    lock(true);
    try {
      await invoke('delete_target',{id:original.id});
      close({deleted:original.id});
    } catch (reason) {
      confirm.hidden = true;
      lock(false);
      message(String(reason?.message || reason));
    }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy || !confirm.hidden) return;
    lock(true);
    conceal();
    message();
    const target = {id:original.id,name:name.value.trim(),chat_id:chat.value.trim(),
      bot_token:token.value.trim(),color:custom.value};
    const next = {side:el('left').checked ? 'left' : 'right',autostart:el('autostart').checked};
    let result;
    try {
      result = await invoke('save_target',{target});
    } catch (reason) {
      lock(false);
      message(String(reason?.message || reason),reason?.field);
      if (reason?.field === 'chat_id' || reason?.field === 'bot_token') el(reason.field).focus();
      return;
    }
    // A preference failure cannot undo a room already saved by Rust.
    let warning = result.warning, savedPrefs;
    if (next.side !== prefs.side || next.autostart !== prefs.autostart) {
      try {
        const response = await invoke('set_prefs',next);
        // On autostart failure, keep the OS-reported value from settings-changed.
        savedPrefs = response.warning ? {side:next.side} : next;
        if (response.warning) warning = [warning,response.warning].filter(Boolean).join(' ');
      } catch (reason) {
        warning = [warning,'공통 설정 저장 실패',reason?.message || reason].filter(Boolean).join(' ');
      }
    }
    close({target:result.target,prefs:savedPrefs,warning});
  };
  return {begin,escape,conceal};
}
