const $ = (selector) => document.querySelector(selector);
const state = { user: 'deepak', users: [], docs: [], doc: null, filter: 'all', timer: null, saving: false, saveFailed: false, dirty: false, blocked: false, baseContent: '', baseTitle: '' };
const editor = $('#editor');
let savedEditorRange = null;

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', 'X-Demo-User': state.user, ...(options.headers || {}) } });
  let data;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) { const error = new Error(data.error || `Request failed (${response.status})`); error.status = response.status; error.current = data.current; throw error; }
  return data;
}
function oneEdit(base, changed) {
  let start = 0;
  while (start < base.length && start < changed.length && base[start] === changed[start]) start++;
  let baseEnd = base.length, changedEnd = changed.length;
  while (baseEnd > start && changedEnd > start && base[baseEnd - 1] === changed[changedEnd - 1]) { baseEnd--; changedEnd--; }
  return { start, end: baseEnd, text: changed.slice(start, changedEnd) };
}
function mergeText(base, left, right) {
  if (left === right) return left;
  if (left === base) return right;
  if (right === base) return left;
  const a = oneEdit(base, left), b = oneEdit(base, right);
  const sameInsert = a.start === a.end && b.start === b.end && a.start === b.start;
  if (sameInsert || !(a.end <= b.start || b.end <= a.start)) return null;
  let merged = base;
  for (const edit of [a, b].sort((x, y) => y.start - x.start)) merged = merged.slice(0, edit.start) + edit.text + merged.slice(edit.end);
  return merged;
}
function mergeHtml(base, left, right) {
  const blockPattern = /<(?:p|h[1-6]|ul|ol|blockquote)>[\s\S]*?<\/(?:p|h[1-6]|ul|ol|blockquote)>/gi;
  const baseBlocks = base.match(blockPattern), leftBlocks = left.match(blockPattern), rightBlocks = right.match(blockPattern);
  if (baseBlocks && leftBlocks && rightBlocks && baseBlocks.length === leftBlocks.length && baseBlocks.length === rightBlocks.length && baseBlocks.join('') === base && leftBlocks.join('') === left && rightBlocks.join('') === right) {
    const merged = [];
    for (let index = 0; index < baseBlocks.length; index++) {
      const block = mergeText(baseBlocks[index], leftBlocks[index], rightBlocks[index]);
      if (block === null) return null;
      merged.push(block);
    }
    return merged.join('');
  }
  return mergeText(base, left, right);
}
function textOffset(root, node, nodeOffset) {
  const range = document.createRange();
  range.selectNodeContents(root); range.setEnd(node, nodeOffset);
  return range.toString().length;
}
function editorSelectionOffsets() {
  const selection = window.getSelection();
  if (!selection || !selection.anchorNode || !editor.contains(selection.anchorNode)) return null;
  return { anchor: textOffset(editor, selection.anchorNode, selection.anchorOffset), focus: textOffset(editor, selection.focusNode, selection.focusOffset) };
}
function textPointAt(root, offset) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node, remaining = offset, last = null;
  while ((node = walker.nextNode())) {
    last = node;
    if (remaining <= node.length) return [node, remaining];
    remaining -= node.length;
  }
  return last ? [last, last.length] : [root, 0];
}
function restoreEditorSelection(saved) {
  if (!saved) return;
  const selection = window.getSelection();
  const [anchorNode, anchorOffset] = textPointAt(editor, saved.anchor);
  const [focusNode, focusOffset] = textPointAt(editor, saved.focus);
  selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
}
function applySyncedContents(title, content) {
  const titleInput = $('#docTitle');
  const titleFocused = document.activeElement === titleInput;
  const titleSelection = titleFocused ? [titleInput.selectionStart, titleInput.selectionEnd, titleInput.selectionDirection] : null;
  const editorFocused = document.activeElement === editor;
  const selection = editorFocused ? editorSelectionOffsets() : null;
  titleInput.value = title; $('#crumbTitle').textContent = title;
  if (editor.innerHTML !== content) editor.innerHTML = content;
  if (titleSelection) titleInput.setSelectionRange(...titleSelection);
  if (selection) restoreEditorSelection(selection);
}
function toast(message) {
  const node = $('#toast'); node.textContent = message; node.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => node.classList.remove('show'), 2600);
}
function initials(name) { return name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase(); }
function relativeTime(value) {
  if (!value) return 'just now';
  const date = new Date(value.replace(' ', 'T') + (value.endsWith('Z') ? '' : 'Z'));
  const mins = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  if (mins < 1) return 'just now'; if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60); if (hrs < 24) return `${hrs} hr ago`;
  return `${Math.floor(hrs / 24)} days ago`;
}
function setSaveState(text, type = '') {
  const node = $('#saveState'); node.className = `save-state ${type}`; node.innerHTML = `<i></i> ${text}`;
}
async function loadWorkspace(preferredId) {
  state.docs = await api('/api/documents');
  renderDocs();
  const next = state.docs.find(d => d.id === preferredId) || state.docs[0];
  if (next) await openDoc(next.id); else showEmpty();
}
async function flushDocumentBeforeNavigation() {
  if (state.dirty) await saveDoc();
  if (state.saving || state.dirty || state.blocked) {
    toast(state.blocked ? 'Resolve the edit conflict before switching documents.' : 'Your changes are still saving. Try again in a moment.');
    return false;
  }
  return true;
}
function renderDocs() {
  const docs = state.docs.filter(d => state.filter === 'all' || (state.filter === 'owned' ? d.access === 'owned' : d.access === 'shared'));
  $('#docList').innerHTML = docs.length ? docs.map(d => `<button class="doc-row ${state.doc?.id === d.id ? 'selected' : ''}" data-id="${d.id}"><span class="row-doc-icon">▤</span><span class="doc-row-title"></span>${d.access === 'shared' ? '<span class="row-shared">↗</span>' : ''}</button>`).join('') : `<div style="padding:9px;color:#a0a49b;font-size:10px">No documents here yet</div>`;
  [...$('#docList').querySelectorAll('.doc-row')].forEach((button, i) => {
    button.querySelector('.doc-row-title').textContent = docs[i].title;
    button.addEventListener('click', () => openDoc(docs[i].id));
  });
  $('#allCount').textContent = state.docs.length;
  $('#mobileDocSelect').innerHTML = state.docs.length
    ? state.docs.map(doc => `<option value="${doc.id}" ${state.doc?.id === doc.id ? 'selected' : ''}>${doc.title}${doc.access === 'shared' ? ' · Shared' : ''}</option>`).join('')
    : '<option value="">No documents</option>';
  document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.filter === state.filter));
}
async function openDoc(id) {
  try {
    if (!await flushDocumentBeforeNavigation()) return;
    const doc = await api(`/api/documents/${id}`); state.doc = doc; state.dirty = false; state.blocked = false;
    state.baseContent = doc.content; state.baseTitle = doc.title;
    $('#docTitle').value = doc.title; $('#crumbTitle').textContent = doc.title; editor.innerHTML = doc.content;
    $('#docAccess').textContent = doc.access === 'owned' ? 'Owned by you' : `Shared by ${doc.owner.name}`;
    $('#docLabelText').textContent = doc.access === 'owned' ? 'DOCUMENT' : 'SHARED DOCUMENT';
    $('#editedAt').textContent = relativeTime(doc.updatedAt); updateWordCount(); renderAvatars(); renderDocs(); setSaveState('Saved');
    $('#shareButton').disabled = doc.access !== 'owned'; $('#shareButton').title = doc.access === 'owned' ? 'Manage document access' : 'Only the owner can manage access';
  } catch (error) { toast(error.message); }
}
function showEmpty() {
  state.doc = null; state.dirty = false; $('#docTitle').value = 'No documents'; $('#crumbTitle').textContent = 'No documents'; editor.innerHTML = '<p>Create a new document to get started.</p>';
  $('#docAccess').textContent = 'Workspace'; $('#docLabelText').textContent = 'DOCUMENT'; $('#shareButton').disabled = true; setSaveState('Ready'); updateWordCount();
}
function renderAvatars() {
  const people = state.doc?.sharedWith || [];
  $('#sharedAvatars').innerHTML = people.slice(0, 4).map(person => `<span class="mini-avatar" title="${person.name}">${initials(person.name)}</span>`).join('');
}
function updateWordCount() {
  const words = (editor.innerText || '').trim().split(/\s+/).filter(Boolean).length;
  $('#wordCount').textContent = `${words} ${words === 1 ? 'word' : 'words'}`;
}
function scheduleSave() {
  if (!state.doc) return;
  state.dirty = true; state.saveFailed = false; setSaveState('Saving…', 'saving');
  clearTimeout(state.timer); state.timer = setTimeout(saveDoc, 700);
}
async function saveDoc() {
  if (!state.doc || !state.dirty || state.saving || state.blocked) return;
  state.saving = true; clearTimeout(state.timer);
  const snapshot = { title: $('#docTitle').value.trim() || 'Untitled document', content: editor.innerHTML, revision: state.doc.revision };
  try {
    const doc = await api(`/api/documents/${state.doc.id}`, { method: 'PUT', body: JSON.stringify(snapshot) });
    state.doc = doc; state.baseContent = doc.content; state.baseTitle = doc.title;
    state.saveFailed = false;
    state.docs = state.docs.map(item => item.id === doc.id ? doc : item);
    const stillSame = snapshot.title === ($('#docTitle').value.trim() || 'Untitled document') && snapshot.content === editor.innerHTML;
    state.dirty = !stillSame;
    $('#crumbTitle').textContent = snapshot.title; $('#editedAt').textContent = 'just now'; renderDocs();
    setSaveState(stillSame ? 'Saved' : 'Saving…', stillSame ? '' : 'saving');
  } catch (error) {
    if (error.current) {
      const remote = error.current;
      const mergedContent = mergeHtml(state.baseContent, snapshot.content, remote.content);
      const localTitleChanged = snapshot.title !== state.baseTitle;
      const remoteTitleChanged = remote.title !== state.baseTitle;
      if (mergedContent === null || (localTitleChanged && remoteTitleChanged && snapshot.title !== remote.title)) {
        state.doc = remote; state.baseContent = remote.content; state.baseTitle = remote.title;
        state.blocked = true; setSaveState('Edit conflict', 'error');
        toast('Both users changed the same text. Your edit is still here; copy it before reloading.');
      } else {
        state.doc = remote; state.baseContent = remote.content; state.baseTitle = remote.title;
        const mergedTitle = localTitleChanged ? snapshot.title : remote.title;
        applySyncedContents(mergedTitle, mergedContent); updateWordCount(); state.dirty = mergedContent !== remote.content || mergedTitle !== remote.title;
        if (!state.dirty) setSaveState('Saved');
      }
    } else { state.saveFailed = true; setSaveState('Save failed', 'error'); toast(error.message); }
  }
  finally { state.saving = false; if (state.dirty && !state.blocked && !state.saveFailed) state.timer = setTimeout(saveDoc, 100); }
}
async function createDoc(content = '', title = 'Untitled document') {
  try {
    if (!await flushDocumentBeforeNavigation()) return;
    const doc = await api('/api/documents', { method: 'POST', body: JSON.stringify({ title, content }) });
    state.docs.unshift(doc); state.doc = doc; state.dirty = false; state.blocked = false;
    state.baseContent = doc.content; state.baseTitle = doc.title;
    $('#docTitle').value = doc.title; $('#crumbTitle').textContent = doc.title; editor.innerHTML = doc.content;
    $('#docAccess').textContent = 'Owned by you'; $('#docLabelText').textContent = 'DOCUMENT'; $('#shareButton').disabled = false;
    updateWordCount(); renderDocs(); renderAvatars(); setSaveState('Saved'); editor.focus();
  } catch (error) { toast(error.message); }
}
function markdownToHtml(text) {
  const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const out = []; let list = null;
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim(); if (!line) { closeList(); continue; }
    const head = line.match(/^(#{1,3})\s+(.+)$/);
    const item = line.match(/^([-*+] |\d+[.)] )(.*)$/);
    if (head) { closeList(); const level = head[1].length; out.push(`<h${level}>${esc(head[2])}</h${level}>`); }
    else if (item) { const type = /^\d/.test(item[1]) ? 'ol' : 'ul'; if (list !== type) { closeList(); list = type; out.push(`<${list}>`); } out.push(`<li>${esc(item[2])}</li>`); }
    else { closeList(); out.push(`<p>${esc(line)}</p>`); }
  }
  closeList(); return out.join('');
}
function openShare() {
  if (!state.doc || state.doc.access !== 'owned') return;
  const eligible = state.users.filter(user => user.id !== state.user && !state.doc.sharedWith.some(person => person.id === user.id));
  $('#shareSelect').innerHTML = eligible.length ? eligible.map(user => `<option value="${user.id}">${user.name} · ${user.email}</option>`).join('') : '<option value="">Everyone is invited</option>';
  $('#inviteButton').disabled = !eligible.length; renderAccessList(); $('#shareDialog').showModal();
}
function renderAccessList() {
  const people = [{ ...state.doc.owner, role: 'Owner' }, ...state.doc.sharedWith.map(person => ({ ...person, role: 'Can edit' }))];
  $('#accessList').innerHTML = people.map(person => `<div class="access-person"><div class="avatar">${initials(person.name)}</div><div class="person-info"><strong>${person.name}</strong><small>${person.email}</small></div><span class="access-role">${person.role}</span>${person.role !== 'Owner' ? `<button class="remove-share" data-user="${person.id}" title="Remove access" aria-label="Remove ${person.name}">×</button>` : ''}</div>`).join('');
  $('#accessList').querySelectorAll('.remove-share').forEach(button => button.addEventListener('click', async () => {
    try { await api(`/api/documents/${state.doc.id}/share/${button.dataset.user}`, { method: 'DELETE' }); await openDoc(state.doc.id); openShare(); toast('Access removed'); } catch (error) { toast(error.message); }
  }));
}

async function syncCurrentDocument() {
  if (!state.doc || state.blocked || state.saving) return;
  const id = state.doc.id, user = state.user;
  try {
    const remote = await api(`/api/documents/${id}`);
    if (state.user !== user || state.doc?.id !== id || remote.revision <= state.doc.revision) return;
    if (!state.dirty) {
      state.doc = remote; state.baseContent = remote.content; state.baseTitle = remote.title;
      state.docs = state.docs.map(item => item.id === remote.id ? remote : item);
      applySyncedContents(remote.title, remote.content);
      $('#editedAt').textContent = relativeTime(remote.updatedAt); updateWordCount(); renderDocs(); setSaveState('Synced');
      return;
    }
    const mergedContent = mergeHtml(state.baseContent, editor.innerHTML, remote.content);
    const localTitleChanged = $('#docTitle').value.trim() !== state.baseTitle;
    const remoteTitleChanged = remote.title !== state.baseTitle;
    if (mergedContent === null || (localTitleChanged && remoteTitleChanged && $('#docTitle').value.trim() !== remote.title)) return;
    const mergedTitle = localTitleChanged ? $('#docTitle').value.trim() : remote.title;
    state.doc = remote; state.baseContent = remote.content; state.baseTitle = remote.title;
    state.docs = state.docs.map(item => item.id === remote.id ? remote : item);
    applySyncedContents(mergedTitle, mergedContent);
    state.dirty = mergedContent !== remote.content || mergedTitle !== remote.title;
    updateWordCount(); renderDocs();
    if (state.dirty) { setSaveState('Syncing…', 'saving'); state.timer = setTimeout(saveDoc, 100); }
    else { $('#editedAt').textContent = relativeTime(remote.updatedAt); setSaveState('Synced'); }
  } catch (error) {
    if (error.status === 404) { state.blocked = true; setSaveState('Access removed', 'error'); toast('You no longer have access to this document.'); }
  }
}
async function syncWorkspaceList() {
  const user = state.user;
  try {
    const docs = await api('/api/documents');
    if (state.user !== user) return;
    state.docs = docs; renderDocs();
    if (!state.doc && docs.length) await openDoc(docs[0].id);
  } catch { /* A transient network failure should not interrupt editing. */ }
}

$('#newDoc').addEventListener('click', () => createDoc());
$('#mobileDocSelect').addEventListener('change', event => { if (event.target.value) openDoc(event.target.value); });
document.querySelectorAll('.nav-item').forEach(button => button.addEventListener('click', () => { state.filter = button.dataset.filter; renderDocs(); }));
$('#refreshDocs').addEventListener('click', () => loadWorkspace(state.doc?.id));
$('#docTitle').addEventListener('input', () => { $('#crumbTitle').textContent = $('#docTitle').value || 'Untitled document'; scheduleSave(); });
editor.addEventListener('input', () => { updateWordCount(); scheduleSave(); });
document.querySelectorAll('.tool').forEach(button => button.addEventListener('click', () => { editor.focus(); document.execCommand(button.dataset.command, false); updateWordCount(); scheduleSave(); }));
$('#blockStyle').addEventListener('change', event => { editor.focus(); document.execCommand('formatBlock', false, event.target.value); scheduleSave(); });
function rememberEditorSelection() {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (editor.contains(range.commonAncestorContainer)) savedEditorRange = range.cloneRange();
}
document.addEventListener('selectionchange', rememberEditorSelection);
$('#fontSize').addEventListener('pointerdown', rememberEditorSelection);
$('#fontSize').addEventListener('change', event => {
  const size = Number(event.target.value);
  if (!Number.isInteger(size) || size < 8 || size > 48) { event.target.value = '14'; toast('Choose a font size from 8 to 48 px.'); return; }
  if (!savedEditorRange || savedEditorRange.collapsed || !editor.contains(savedEditorRange.commonAncestorContainer)) { toast('Select some text in the document first.'); return; }
  editor.focus();
  const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(savedEditorRange);
  document.execCommand('fontSize', false, '7');
  editor.querySelectorAll('font[size="7"]').forEach(font => {
    const span = document.createElement('span'); span.style.fontSize = `${size}px`;
    while (font.firstChild) span.appendChild(font.firstChild);
    font.replaceWith(span);
  });
  savedEditorRange = null; scheduleSave();
});
$('#shareButton').addEventListener('click', openShare);
$('#closeShare').addEventListener('click', () => $('#shareDialog').close());
$('#shareDialog').addEventListener('click', event => { if (event.target === $('#shareDialog')) $('#shareDialog').close(); });
$('#inviteButton').addEventListener('click', async () => {
  const userId = $('#shareSelect').value; if (!userId) return;
  try { state.doc = await api(`/api/documents/${state.doc.id}/share`, { method: 'POST', body: JSON.stringify({ userId }) }); await loadWorkspace(state.doc.id); openShare(); toast('Invitation added'); }
  catch (error) { toast(error.message); }
});
$('#importButton').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', async event => {
  const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
  if (!/\.(txt|md)$/i.test(file.name) || file.size > 500_000) { toast('Choose a .txt or .md file under 500 KB.'); return; }
  try { const text = await file.text(); const html = /\.md$/i.test(file.name) ? markdownToHtml(text) : `<p>${text.split(/\r?\n/).map(line => line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')).join('</p><p>')}</p>`; const title = file.name.replace(/\.(txt|md)$/i, '').slice(0, 120) || 'Imported document'; await createDoc(html, title); toast('File imported as a new document'); }
  catch { toast('Could not read that file. Try a plain text or Markdown file.'); }
});
$('#userSelect').addEventListener('change', async event => {
  if (!await flushDocumentBeforeNavigation()) { event.target.value = state.user; return; }
  state.user = event.target.value;
  const user = state.users.find(item => item.id === state.user); $('#accountName').textContent = user.name; $('#avatar').textContent = initials(user.name)[0];
  try { await loadWorkspace(); } catch (error) { toast(error.message); }
});
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); saveDoc(); }
});

async function init() {
  try {
    state.users = await api('/api/users');
    $('#userSelect').innerHTML = state.users.map(user => `<option value="${user.id}">${user.name}</option>`).join('');
    await loadWorkspace();
  } catch (error) { setSaveState('Offline', 'error'); toast(`Could not connect: ${error.message}`); }
}
init();
setInterval(syncCurrentDocument, 1000);
setInterval(syncWorkspaceList, 5000);
