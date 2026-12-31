const $ = id => document.getElementById(id);
const defaultAppearance = { color: '#315b51', showPhoto: true, palette: null };
const defaultPalette = { text: '#f6fcf8', panel: '#142b24', button: '#19533e', accent: '#c4f4df', border: '#e5fff0', opacity: 68 };
const colorFields = { text: 'text-color', panel: 'panel-color', button: 'button-color', accent: 'accent-color', border: 'border-color' };
const colorPattern = /^#[0-9a-f]{6}$/i;
const backgroundUrl = '/api/workspace-background';

function foreground(color) {
  const [red, green, blue] = [1, 3, 5].map(offset => {
    const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) > 0.179 ? '#000' : '#fff';
}

export function initSettings({ api, open, logout }) {
  const tabs = Array.from($('settings-view').querySelectorAll('[role="tab"]'));
  let accessBusy = false;
  let theme = defaultAppearance;
  let photoUrl = backgroundUrl;

  function status(id, message = '', error = false) {
    const node = $(id);
    node.textContent = message;
    node.classList.toggle('is-error', error);
  }

  function applyTheme(data) {
    const color = typeof data?.color === 'string' && colorPattern.test(data.color) ? data.color : defaultAppearance.color;
    const palette = data?.palette ?? null;
    theme = { color, showPhoto: data?.showPhoto !== false, palette };
    for (const [key, field] of Object.entries(colorFields)) {
      $(field).value = palette?.[key] ?? defaultPalette[key];
    }
    const surface = $('panel-color').value;
    const button = $('button-color').value;
    const text = typeof palette?.text === 'string' && colorPattern.test(palette.text) ? palette.text : null;
    const opacity = Number.isInteger(palette?.opacity) && palette.opacity >= 35 && palette.opacity <= 95 ? palette.opacity : defaultPalette.opacity;
    $('workspace').classList.toggle('has-photo', theme.showPhoto);
    $('workspace').style.setProperty('--workspace-color', color);
    $('workspace').style.setProperty('--workspace-text', text ?? (theme.showPhoto ? '#fff' : foreground(color)));
    const root = document.documentElement.style;
    root.setProperty('--theme-ink', text ?? (palette ? foreground(surface) : defaultPalette.text));
    root.setProperty('--theme-panel', surface);
    root.setProperty('--theme-button', button);
    root.setProperty('--theme-button-text', text ?? foreground(button));
    root.setProperty('--theme-accent', $('accent-color').value);
    root.setProperty('--theme-border', $('border-color').value);
    root.setProperty('--theme-opacity', opacity + '%');
    $('background-color').value = color;
    $('auto-text-color').checked = text === null;
    $('panel-transparency').value = String(100 - opacity);
    $('transparency-value').textContent = (100 - opacity) + '%';
    $('show-photo').checked = theme.showPhoto;
  }

  function json(path, method, data) {
    return api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  }

  function renderAccess({ owner, emails }) {
    const row = (email, isOwner) => {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = email;
      item.append(label);
      if (isOwner) {
        const role = document.createElement('small');
        role.textContent = 'Quản trị';
        item.append(role);
      } else {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'button secondary';
        remove.textContent = 'Gỡ quyền';
        remove.setAttribute('aria-label', 'Gỡ quyền ' + email);
        remove.onclick = () => changeAccess('DELETE', email);
        item.append(remove);
      }
      return item;
    };
    $('access-list').replaceChildren(row(owner, true), ...emails.map(email => row(email, false)));
  }

  async function loadAccess() {
    if (accessBusy) return;
    accessBusy = true;
    $('add-access').disabled = true;
    status('access-status', 'Đang tải danh sách…');
    try {
      renderAccess(await api('/api/settings/access'));
      status('access-status');
    } catch (error) {
      status('access-status', error.message, true);
    } finally {
      accessBusy = false;
      $('add-access').disabled = false;
    }
  }

  async function changeAccess(method, email) {
    if (accessBusy) return;
    accessBusy = true;
    $('add-access').disabled = true;
    status('access-status');
    try {
      renderAccess(await json('/api/settings/access', method, { email }));
      if (method === 'POST') $('access-form').reset();
      status('access-status', method === 'POST' ? 'Đã cấp quyền đăng nhập.' : 'Đã gỡ quyền đăng nhập.');
    } catch (error) {
      status('access-status', error.message, true);
    } finally {
      accessBusy = false;
      $('add-access').disabled = false;
    }
  }

  function showPreview() {
    const preview = $('settings-preview');
    preview.hidden = false;
    preview.src = photoUrl;
  }

  function select(tab, focus = false) {
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
      const panel = $(item.getAttribute('aria-controls'));
      if (panel) panel.hidden = !active;
    }
    if (focus) tab.focus();
    if (tab.id === 'tab-access') void loadAccess();
    if (tab.id === 'tab-photo') showPreview();
  }

  for (const tab of tabs) {
    tab.onclick = () => select(tab);
    tab.onkeydown = event => {
      const visible = tabs.filter(item => !item.hidden);
      const index = visible.indexOf(tab);
      const target = {
        ArrowLeft: visible[(index + visible.length - 1) % visible.length],
        ArrowRight: visible[(index + 1) % visible.length],
        Home: visible[0], End: visible.at(-1)
      }[event.key];
      if (!target) return;
      event.preventDefault();
      select(target, true);
    };
  }
  $('settings-button').onclick = () => {
    open();
    select($('tab-account'));
    $('settings-heading').focus();
  };
  $('logout').onclick = async () => {
    $('logout').disabled = true;
    try {
      await logout();
    } catch (error) {
      status('logout-status', error.message, true);
      $('logout').disabled = false;
    }
  };
  $('access-form').onsubmit = event => {
    event.preventDefault();
    void changeAccess('POST', $('access-email').value);
  };
  $('settings-preview').onerror = () => { $('settings-preview').hidden = true; };
  $('photo-form').onsubmit = async event => {
    event.preventDefault();
    const file = $('background-file').files?.[0];
    if (!file || $('save-photo').disabled) return;
    if (file.size > 5_000_000) {
      status('photo-status', 'Ảnh nền tối đa 5 MB.', true);
      return;
    }
    $('save-photo').disabled = true;
    status('photo-status', 'Đang tải ảnh…');
    try {
      await api('/api/settings/background', { method: 'PUT', body: file });
      photoUrl = backgroundUrl + '?v=' + Date.now();
      $('workspace').style.setProperty('--workspace-photo', 'url("' + photoUrl + '")');
      $('photo-form').reset();
      showPreview();
      status('photo-status', theme.showPhoto ? 'Đã cập nhật ảnh nền.' : 'Đã lưu ảnh. Bật Hiện ảnh nền trong tab Màu nền để hiển thị.');
    } catch (error) {
      status('photo-status', error.message, true);
    } finally {
      $('save-photo').disabled = false;
    }
  };
  $('text-color').oninput = () => { $('auto-text-color').checked = false; };
  $('panel-transparency').oninput = () => {
    $('transparency-value').textContent = $('panel-transparency').value + '%';
  };
  async function saveTheme(data) {
    if ($('save-color').disabled) return;
    $('save-color').disabled = true;
    $('reset-palette').disabled = true;
    status('color-status');
    try {
      applyTheme(await json('/api/settings/appearance', 'PATCH', data));
      status('color-status', 'Đã lưu giao diện.');
    } catch (error) {
      status('color-status', error.message, true);
    } finally {
      $('save-color').disabled = false;
      $('reset-palette').disabled = false;
    }
  }
  $('color-form').onsubmit = event => {
    event.preventDefault();
    const colors = Object.fromEntries(Object.entries(colorFields).map(([key, field]) => [key, $(field).value]));
    void saveTheme({
      color: $('background-color').value, showPhoto: $('show-photo').checked,
      palette: { ...colors, text: $('auto-text-color').checked ? null : colors.text, opacity: 100 - Number($('panel-transparency').value) }
    });
  };
  $('reset-palette').onclick = () => { void saveTheme({ ...theme, palette: null }); };

  return ({ email, admin, appearance }) => {
    $('settings-email').textContent = email;
    for (const tab of tabs.slice(1)) tab.hidden = admin !== true;
    applyTheme(appearance);
  };
}
