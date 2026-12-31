import { initSettings } from './settings.js';

const $ = id => document.getElementById(id);
const paths = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  add: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v6m-3-3h6"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4"/>',
  download: '<path d="M12 4v12m-5-5 5 5 5-5M5 16v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 4-4 3 3 4-5 5 5"/>',
  file: '<path d="M6 3h7l5 5v13H6zM13 3v6h5m-9 4h6m-6 4h6"/>',
  logout: '<path d="M10 4H5v16h5m0-8h11m-4-4 4 4-4 4"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="white"/><circle cx="15" cy="17" r="2" fill="white"/>',
  trash: '<path d="M4 6h16M9 6V4h6v2m3 0-1 14H7L6 6m4 4v6m4-6v6"/>',
  edit: '<path d="m14 6 4 4M4 20l4-.8L20 7a2.8 2.8 0 0 0-4-4L4.8 15z"/>',
  move: '<path d="M21 8V7a2 2 0 0 0-2-2h-7L10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2M9 13h12m-4-4 4 4-4 4"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>'
};
const state = {
  parent: null, offset: 0, next: null, maxUpload: 95_000_000, request: null, timer: null,
  uploading: false, pendingDelete: null, pendingRename: null, move: null
};
const defaultLibrary = { id: null, name: 'Tệp của tôi' };
let libraries = [defaultLibrary];
let libraryRequest = null;
let libraryToRename = null;
const date = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium' });
const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 });
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);

function icon(name, size = 19) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label !== undefined) node.textContent = label;
  return node;
}

function fileSize(bytes) {
  if (bytes === null || bytes === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  const rank = Math.min(units.length - 1, Math.floor(Math.log10(Math.max(1, bytes)) / 3));
  return `${number.format(bytes / 1000 ** rank)} ${units[rank]}`;
}

async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) showLogin('Phiên đăng nhập đã hết hạn hoặc tài khoản đã bị thu hồi quyền.');
    throw new Error(data?.error || 'Không thể kết nối. Vui lòng thử lại.');
  }
  if (!data) throw new Error('Máy chủ chưa sẵn sàng.');
  return data;
}

function showLogin(message = '', configured = true) {
  for (const modal of document.querySelectorAll('dialog[open]')) modal.close();
  $('workspace').hidden = true;
  $('login').hidden = false;
  $('google').hidden = !configured;
  $('auth-message').textContent = message;
}

function folderLink(label, destination, className, select = navigate) {
  const button = element('button', className, label);
  button.type = 'button';
  button.onclick = () => select(destination);
  return button;
}

function renderTrail(trail, searching, library = defaultLibrary, container = $('trail'), select = navigate) {
  const root = folderLink(library.name, library.id, '', select);
  const nodes = [root];
  for (const folder of trail) {
    const separator = element('span');
    separator.innerHTML = icon('arrow', 12);
    nodes.push(separator, folderLink(folder.name, folder.id, '', select));
  }
  if (searching) {
    const separator = element('span');
    separator.innerHTML = icon('arrow', 12);
    nodes.push(separator, element('span', '', 'Tìm kiếm'));
  }
  nodes.at(-1).setAttribute('aria-current', 'page');
  container.replaceChildren(...nodes);
}

function action(name, label, url, onClick) {
  const button = element(url ? 'a' : 'button', 'icon-button');
  if (url) button.href = url;
  else button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.innerHTML = icon(name);
  if (onClick) button.onclick = onClick;
  return button;
}

function renderRow(entry, searching) {
  const folder = entry.kind === 'folder';
  const image = !folder && imageTypes.has(entry.mime);
  const path = '/api/files/' + encodeURIComponent(entry.id);
  const row = element('tr');
  if (folder) {
    row.classList.add('folder-row');
    row.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('button, a')) return;
      navigate(entry.id);
    });
  }
  const lead = element('td');
  const text = element('div');
  const content = element('div', 'entry');
  const type = folder ? 'folder' : image ? 'image' : 'file';
  const badge = element('span', 'entry-icon ' + type);
  badge.innerHTML = icon(type);
  const name = folder
    ? folderLink(entry.name, entry.id, 'entry-name')
    : element(image ? 'button' : 'a', 'entry-name', entry.name);
  if (!folder && image) {
    name.type = 'button';
    name.onclick = () => {
      $('preview-title').textContent = entry.name;
      $('preview-image').alt = entry.name;
      $('preview-image').hidden = false;
      $('preview-error').hidden = true;
      $('preview-image').src = path + '?inline=1';
      $('preview-dialog').showModal();
    };
  } else if (!folder) {
    name.href = path;
  }
  text.append(name);
  if (searching) text.append(folderLink(entry.parent_name ?? 'Tệp của tôi', entry.parent_id, 'parent-link'));
  content.append(badge, text);
  lead.append(content);
  const actions = element('td');
  const buttons = element('div', 'row-actions');
  if (!folder) buttons.append(action('download', 'Tải xuống ' + entry.name, path));
  buttons.append(
    action('edit', 'Đổi tên ' + entry.name, null, () => promptRename(entry)),
    action('move', 'Di chuyển ' + entry.name, null, () => promptMove(entry))
  );
  if (!folder) buttons.append(action('trash', 'Xóa ' + entry.name, null, () => promptDelete(entry)));
  actions.append(buttons);
  row.append(lead, element('td', 'meta', date.format(entry.created_at)), element('td', 'meta', fileSize(entry.size)), actions);
  return row;
}

function showEmpty(title, message) {
  $('table-wrap').hidden = true;
  $('pager').hidden = true;
  $('empty').hidden = false;
  $('empty-title').textContent = title;
  $('empty-text').textContent = message;
}

async function refresh() {
  if ($('library-view').hidden) return;
  clearTimeout(state.timer);
  state.request?.abort();
  const request = new AbortController();
  state.request = request;
  const params = new URLSearchParams();
  const query = $('search').value.trim();
  if (state.parent) params.set('parent', state.parent);
  if (query) params.set('q', query);
  if (state.offset) params.set('offset', String(state.offset));
  $('new-folder').disabled = Boolean(query);
  $('upload').disabled = Boolean(query) || state.uploading;
  $('previous').disabled = true;
  $('next').disabled = true;
  try {
    const { entries, trail, next, library = defaultLibrary } = await api('/api/entries?' + params, { signal: request.signal });
    if (request.signal.aborted) return;
    if (!entries.length && state.offset) {
      state.offset = Math.max(0, state.offset - 60);
      return refresh();
    }
    state.next = next;
    renderTrail(trail, query, library);
    selectLibrary(library.id);
    $('heading').textContent = query ? 'Kết quả tìm kiếm' : trail.at(-1)?.name ?? library.name;
    $('subheading').textContent = query ? `Tìm theo tên “${query}” trong toàn bộ kho.` : 'Duyệt thư mục và tài liệu trong kho của bạn.';
    if (!entries.length) {
      showEmpty(query ? 'Không tìm thấy kết quả' : 'Thư mục đang trống',
        query ? 'Hãy thử một tên hoặc từ khóa khác.' : 'Tạo thư mục mới hoặc tải tệp đầu tiên lên.');
      return;
    }
    $('rows').replaceChildren(...entries.map(entry => renderRow(entry, query)));
    $('table-wrap').hidden = false;
    $('empty').hidden = true;
    $('pager').hidden = !state.offset && next === null;
    $('previous').disabled = state.offset === 0;
    $('next').disabled = next === null;
    $('page').textContent = `Trang ${state.offset / 60 + 1}`;
  } catch (error) {
    if (!request.signal.aborted) showEmpty('Chưa tải được danh sách', error.message);
  }
}

function navigate(parent) {
  $('settings-view').hidden = true;
  $('settings-button').removeAttribute('aria-current');
  $('home-view').hidden = true;
  $('library-view').hidden = false;
  $('home').removeAttribute('aria-current');
  $('search').value = '';
  state.parent = parent;
  state.offset = 0;
  $('rows').replaceChildren();
  showEmpty('Đang tải…', '');
  void refresh();
}

function selectLibrary(id) {
  for (const button of $('library-nav').children) {
    if (id !== undefined && button.dataset.library === (id ?? '')) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

function renderLibraries() {
  const libraryButton = (library, className) => {
    const button = folderLink(library.name, library.id, className);
    button.innerHTML = icon('folder', className === 'library-card' ? 24 : 19);
    button.append(element('span', '', library.name));
    button.dataset.library = library.id ?? '';
    return button;
  };
  $('library-nav').replaceChildren(...libraries.map(library => libraryButton(library, 'nav-button')));
  $('library-cards').replaceChildren(...libraries.map(library => {
    const tile = element('div', 'library-tile');
    tile.append(libraryButton(library, 'library-card'));
    if (library.id) {
      const actions = element('div', 'library-actions');
      actions.append(
        action('edit', 'Đổi tên thư viện ' + library.name, null, () => promptLibrary(library)),
        action('trash', 'Xóa thư viện ' + library.name, null, () => promptDelete({ ...library, kind: 'library' }))
      );
      tile.append(actions);
    }
    return tile;
  }));
}

function setLibraries(next) {
  libraryRequest?.abort();
  libraries = next;
  renderLibraries();
}

async function showHome() {
  clearTimeout(state.timer);
  state.request?.abort();
  $('library-view').hidden = true;
  $('settings-view').hidden = true;
  $('settings-button').removeAttribute('aria-current');
  $('home-view').hidden = false;
  $('home').setAttribute('aria-current', 'page');
  selectLibrary();
  $('library-list-status').textContent = '';
  libraryRequest?.abort();
  const request = new AbortController();
  libraryRequest = request;
  try {
    const data = await api('/api/libraries', { signal: request.signal });
    if (request.signal.aborted || $('home-view').hidden) return;
    libraries = data.libraries;
    renderLibraries();
  } catch (error) {
    if (!request.signal.aborted) $('library-list-status').textContent = error.message;
  }
}

async function refreshStorage() {
  try {
    const { bytes, capacity, maxUpload } = await api('/api/storage');
    state.maxUpload = maxUpload;
    $('usage-bar').max = capacity;
    $('usage-bar').value = bytes;
    $('usage-text').textContent = `${fileSize(bytes)} / ${fileSize(capacity)}`;
  } catch {
    $('usage-text').textContent = 'Chưa lấy được dung lượng.';
  }
}

async function uploadFiles(files) {
  if (!files.length || state.uploading || $('search').value.trim()) return;
  const parent = state.parent;
  state.uploading = true;
  $('upload').disabled = true;
  let uploaded = 0;
  const errors = [];
  for (const [index, file] of files.entries()) {
    $('status').textContent = `Đang tải ${index + 1}/${files.length} · ${file.name}`;
    try {
      if (file.size > state.maxUpload) throw new Error(`Giới hạn ${fileSize(state.maxUpload)} mỗi tệp.`);
      const params = new URLSearchParams({ name: file.name });
      if (parent) params.set('parent', parent);
      await api('/api/files?' + params, {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': file.type || 'application/octet-stream' }
      });
      uploaded++;
    } catch (error) {
      errors.push(`${file.name} · ${error.message}`);
      if ($('workspace').hidden) break;
    }
  }
  state.uploading = false;
  $('status').textContent = [uploaded ? `Đã tải lên ${uploaded} tệp.` : '', ...errors].filter(Boolean).join('\n');
  if (!$('workspace').hidden) await Promise.all([refresh(), refreshStorage()]);
}

function promptDelete(entry) {
  state.pendingDelete = entry;
  const library = entry.kind === 'library';
  const label = library ? 'Xóa thư viện' : 'Xóa tệp';
  $('delete-title').textContent = label + '?';
  $('confirm-delete').textContent = label;
  $('delete-text').textContent = library
    ? `Xóa vĩnh viễn thư viện “${entry.name}” cùng tất cả thư mục và tệp bên trong?`
    : `Xóa vĩnh viễn “${entry.name}” khỏi kho?`;
  $('delete-error').textContent = '';
  $('delete-dialog').showModal();
}

function entryLabel(entry) {
  return entry.kind === 'folder' ? 'thư mục' : 'tệp';
}

function updateEntry(entry, changes) {
  const collection = entry.kind === 'folder' ? 'folders' : 'files';
  return api('/api/' + collection + '/' + encodeURIComponent(entry.id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes)
  });
}

function promptRename(entry) {
  state.pendingRename = entry;
  $('rename-title').textContent = 'Đổi tên ' + entryLabel(entry);
  $('rename-name').value = entry.name;
  $('rename-error').textContent = '';
  $('rename-dialog').showModal();
  $('rename-name').select();
}

function promptMove(entry) {
  state.move = { entry, parent: null, request: null, saving: false };
  $('move-title').textContent = 'Di chuyển ' + entryLabel(entry);
  $('move-name').textContent = entry.name;
  $('move-trail').replaceChildren();
  $('move-library').replaceChildren(...libraries.map(library => {
    const option = element('option', '', library.name);
    option.value = library.id ?? '';
    return option;
  }));
  $('move-dialog').showModal();
  void loadMoveFolder(entry.parent_id ?? null);
}

async function loadMoveFolder(parent, offset = 0) {
  const picker = state.move;
  if (!picker || picker.saving) return;
  picker.request?.abort();
  const request = new AbortController();
  picker.request = request;
  const list = $('move-folders');
  const more = $('move-more');
  $('confirm-move').disabled = true;
  $('move-error').textContent = '';
  more.hidden = true;
  if (!offset) list.replaceChildren(element('p', '', 'Đang tải thư mục…'));
  const query = new URLSearchParams({ folders: '1', offset: String(offset) });
  if (parent) query.set('parent', parent);
  try {
    const { entries, trail, next, library = defaultLibrary } = await api('/api/entries?' + query, { signal: request.signal });
    if (request.signal.aborted) return;
    picker.parent = parent;
    $('move-library').value = library.id ?? '';
    renderTrail(trail, false, library, $('move-trail'), loadMoveFolder);
    if (!offset) list.replaceChildren();
    const folders = entries.map(folder => {
      const button = folderLink(folder.name, folder.id, 'move-folder', loadMoveFolder);
      const label = element('span', '', folder.name);
      button.innerHTML = icon('folder');
      button.append(label);
      if (folder.id === picker.entry.id) {
        button.disabled = true;
        button.title = 'Thư mục đang được di chuyển';
      }
      return button;
    });
    list.append(...folders);
    if (!offset && !folders.length) list.append(element('p', '', 'Không có thư mục con.'));
    if (next !== null) {
      more.textContent = 'Xem thêm thư mục';
      more.onclick = () => loadMoveFolder(parent, next);
      more.hidden = false;
    }
    const insideSource = trail.some(folder => folder.id === picker.entry.id);
    if (insideSource) $('move-error').textContent = 'Không thể chuyển thư mục vào chính nó hoặc thư mục con.';
    $('confirm-move').disabled = insideSource || parent === (picker.entry.parent_id ?? null);
    if (offset) folders[0]?.focus();
    else $('move-trail').querySelector('[aria-current="page"]')?.focus();
  } catch (error) {
    if (request.signal.aborted) return;
    if (!offset) list.replaceChildren();
    $('move-error').textContent = error.message;
    more.textContent = 'Thử lại';
    more.onclick = () => loadMoveFolder(parent, offset);
    more.hidden = false;
  }
}

$('new-library').insertAdjacentHTML('afterbegin', icon('add'));
$('new-folder').insertAdjacentHTML('afterbegin', icon('add'));
$('upload').insertAdjacentHTML('afterbegin', icon('upload'));
$('search-icon').innerHTML = icon('search');
$('settings-button').innerHTML = icon('settings');
$('logout').insertAdjacentHTML('afterbegin', icon('logout'));
$('close-preview').innerHTML = icon('close');
$('empty-icon').innerHTML = icon('folder', 27);

$('home').onclick = () => { void showHome(); };
function promptLibrary(library = null) {
  libraryToRename = library?.id ?? null;
  $('library-title').textContent = libraryToRename ? 'Đổi tên thư viện' : 'Tạo thư viện';
  $('create-library').textContent = libraryToRename ? 'Lưu tên' : 'Tạo thư viện';
  $('library-name').value = library?.name ?? '';
  $('library-error').textContent = '';
  $('library-dialog').showModal();
  if (libraryToRename) $('library-name').select();
}
$('new-library').onclick = () => promptLibrary();
$('cancel-library').onclick = () => $('library-dialog').close();
$('library-dialog').oncancel = event => {
  if ($('create-library').disabled) event.preventDefault();
};
$('library-form').onsubmit = async event => {
  event.preventDefault();
  if ($('create-library').disabled) return;
  $('create-library').disabled = true;
  $('cancel-library').disabled = true;
  $('library-error').textContent = '';
  const id = libraryToRename;
  const path = id ? '/api/libraries/' + encodeURIComponent(id) : '/api/libraries';
  try {
    const library = await api(path, {
      method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: $('library-name').value })
    });
    setLibraries(id ? libraries.map(item => item.id === id ? library : item) : [...libraries, library]);
    $('library-dialog').close();
    if (!id) navigate(library.id);
  } catch (error) {
    $('library-error').textContent = error.message;
  } finally {
    $('create-library').disabled = false;
    $('cancel-library').disabled = false;
  }
};
$('search').oninput = () => {
  clearTimeout(state.timer);
  state.request?.abort();
  state.offset = 0;
  $('upload').disabled = true;
  $('new-folder').disabled = true;
  state.timer = setTimeout(refresh, 220);
};
document.addEventListener('keydown', event => {
  if (event.key === '/' && !$('workspace').hidden && !$('library-view').hidden && !document.querySelector('dialog[open]') &&
      !event.target.closest?.('input, textarea, [contenteditable]')) {
    event.preventDefault();
    $('search').focus();
  }
});
$('previous').onclick = () => { state.offset = Math.max(0, state.offset - 60); void refresh(); };
$('next').onclick = () => { if (state.next !== null) { state.offset = state.next; void refresh(); } };
$('upload').onclick = () => $('files').click();
$('files').onchange = () => {
  const files = Array.from($('files').files ?? []);
  $('files').value = '';
  void uploadFiles(files);
};
$('new-folder').onclick = () => {
  $('folder-form').reset();
  $('folder-error').textContent = '';
  $('folder-dialog').showModal();
};
$('cancel-folder').onclick = () => $('folder-dialog').close();
$('folder-form').onsubmit = async event => {
  event.preventDefault();
  $('create-folder').disabled = true;
  try {
    await api('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: $('folder-name').value, parent: state.parent })
    });
    $('folder-dialog').close();
    $('status').textContent = 'Đã tạo thư mục.';
    await refresh();
  } catch (error) {
    $('folder-error').textContent = error.message;
  } finally {
    $('create-folder').disabled = false;
  }
};
$('close-preview').onclick = () => $('preview-dialog').close();
$('preview-dialog').onclose = () => $('preview-image').removeAttribute('src');
$('preview-image').onerror = () => {
  $('preview-image').hidden = true;
  $('preview-error').hidden = false;
};
$('cancel-rename').onclick = () => $('rename-dialog').close();
$('rename-dialog').oncancel = event => {
  if ($('confirm-rename').disabled) event.preventDefault();
};
$('rename-form').onsubmit = async event => {
  event.preventDefault();
  const entry = state.pendingRename;
  if (!entry || $('confirm-rename').disabled) return;
  $('confirm-rename').disabled = true;
  $('cancel-rename').disabled = true;
  $('rename-error').textContent = '';
  try {
    await updateEntry(entry, { name: $('rename-name').value });
    $('rename-dialog').close();
    $('status').textContent = `Đã đổi tên ${entryLabel(entry)}.`;
    await refresh();
  } catch (error) {
    $('rename-error').textContent = error.message;
  } finally {
    $('confirm-rename').disabled = false;
    $('cancel-rename').disabled = false;
  }
};
$('cancel-move').onclick = () => $('move-dialog').close();
$('move-library').onchange = () => { void loadMoveFolder($('move-library').value || null); };
$('move-dialog').oncancel = event => {
  if (state.move?.saving) event.preventDefault();
};
$('move-dialog').onclose = () => {
  state.move?.request?.abort();
  state.move = null;
};
$('move-form').onsubmit = async event => {
  event.preventDefault();
  const picker = state.move;
  if (!picker || $('confirm-move').disabled) return;
  picker.saving = true;
  $('move-library').disabled = true;
  $('confirm-move').disabled = true;
  $('cancel-move').disabled = true;
  $('move-error').textContent = '';
  try {
    await updateEntry(picker.entry, { parent: picker.parent });
    $('move-dialog').close();
    $('status').textContent = `Đã di chuyển ${entryLabel(picker.entry)}.`;
    await refresh();
  } catch (error) {
    $('move-error').textContent = error.message;
    $('confirm-move').disabled = false;
  } finally {
    picker.saving = false;
    $('move-library').disabled = false;
    $('cancel-move').disabled = false;
  }
};
$('cancel-delete').onclick = () => $('delete-dialog').close();
$('delete-dialog').oncancel = event => {
  if ($('confirm-delete').disabled) event.preventDefault();
};
$('delete-form').onsubmit = async event => {
  event.preventDefault();
  const entry = state.pendingDelete;
  if (!entry?.id || $('confirm-delete').disabled) return;
  const library = entry.kind === 'library';
  const path = library ? '/api/libraries/' : '/api/files/';
  $('confirm-delete').disabled = true;
  $('cancel-delete').disabled = true;
  $('delete-error').textContent = '';
  try {
    await api(path + encodeURIComponent(entry.id), { method: 'DELETE' });
    $('delete-dialog').close();
    if (library) {
      setLibraries(libraries.filter(item => item.id !== entry.id));
      await refreshStorage();
      return;
    }
    $('status').textContent = 'Đã xóa tệp.';
    await Promise.all([refresh(), refreshStorage()]);
  } catch (error) {
    $('delete-error').textContent = error.message;
  } finally {
    $('confirm-delete').disabled = false;
    $('cancel-delete').disabled = false;
  }
};
const setSettingsSession = initSettings({
  api,
  open: () => {
    clearTimeout(state.timer);
    state.request?.abort();
    $('home-view').hidden = true;
    $('library-view').hidden = true;
    $('home').removeAttribute('aria-current');
    selectLibrary();
    $('settings-view').hidden = false;
    $('settings-button').setAttribute('aria-current', 'page');
  },
  logout: async () => {
    await api('/auth/logout', { method: 'POST' });
    location.replace('/');
  }
});

async function start() {
  try {
    const session = await api('/api/session');
    const { email, configured } = session;
    const auth = new URLSearchParams(location.search).get('auth');
    if (auth) history.replaceState(null, '', location.pathname);
    if (!email) {
      const messages = {
        denied: 'Tài khoản Google này chưa được cấp quyền.',
        retry: 'Đăng nhập chưa hoàn tất. Vui lòng thử lại.'
      };
      const message = configured ? messages[auth] ?? '' : 'Ứng dụng chưa được cấu hình đăng nhập Google.';
      showLogin(message, configured);
      return;
    }
    $('login').hidden = true;
    $('workspace').hidden = false;
    $('email').textContent = email;
    $('email').title = email;
    $('avatar').textContent = email.charAt(0).toUpperCase();
    setSettingsSession(session);
    renderLibraries();
    await Promise.all([showHome(), refreshStorage()]);
  } catch {
    showLogin('Không thể kết nối. Hãy thử tải lại trang.', false);
  }
}

void start();
