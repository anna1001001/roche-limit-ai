// System UI only. Call sites opt in; never inspect or translate creative content.
const catalog = new Map(), bindings = new Set(), dynamic = new Set(), rendered = new WeakMap();
export const languageKey = 'roche-ui-language';
let language = 'zh';
try { if (globalThis.localStorage?.getItem(languageKey) === 'en') language = 'en'; } catch {}
export const getLanguage = () => language;
export const uiLocale = () => language === 'en' ? 'en-AU' : 'zh-CN';
export function registerCatalog(entries) {
  for (const [source, translated] of Object.entries(entries)) {
    if (typeof translated !== 'string') throw new TypeError('UI translation must be text');
    if (catalog.has(source) && catalog.get(source) !== translated) throw new Error(`Conflicting UI translation: ${source}`);
    catalog.set(source, translated);
  }
  if (globalThis.document) queueMicrotask(() => localize());
}
export function t(source, params = {}) {
  const template = language === 'en' ? catalog.get(source) ?? source : source;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(params, name) ? String(params[name] ?? '') : match);
}
const escape = value => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
// For system labels inside existing HTML templates. Parameters remain literal text.
export function uiMarkup(source, params = {}) {
  return `<span data-i18n="${escape(source)}" data-i18n-params="${escape(JSON.stringify(params))}">${escape(t(source, params))}</span>`;
}
function paramsFor(node, attr = '') { try { return JSON.parse(node.getAttribute(attr ? `data-i18n-${attr}-params` : 'data-i18n-params') || '{}'); } catch { return {}; } }
function applyNode(node) {
  if (node.hasAttribute('data-i18n')) {
    const source = node.getAttribute('data-i18n'), old = rendered.get(node);
    // A caller may reuse an empty/status element for actual content later.
    // Its unmarked write owns the node; never restore an obsolete UI label.
    if (old && old.source === source && (old.text.parentNode !== node || old.text.data !== old.value)) node.removeAttribute('data-i18n');
    else {
      const value = t(source, paramsFor(node));
      let text = old?.source === source ? old.text : null;
      if (!text) { node.textContent = ''; text = node.ownerDocument.createTextNode(value); node.append(text); }
      else if (text.data !== value) text.data = value;
      rendered.set(node, {source, value, text});
    }
  }
  for (const attr of ['title','placeholder','aria-label','alt']) {
    const source = node.getAttribute(`data-i18n-${attr}`);
    if (source !== null) {
      const value = t(source, paramsFor(node, attr));
      if (node.getAttribute(attr) !== value) node.setAttribute(attr, value);
    }
  }
}
const selector = '[data-i18n],[data-i18n-title],[data-i18n-placeholder],[data-i18n-aria-label],[data-i18n-alt]';
export function localize(root = globalThis.document) {
  if (!root) return;
  if (root.nodeType === 1 && root.matches(selector)) applyNode(root);
  for (const node of root.querySelectorAll?.(selector) || []) applyNode(node);
}
function bind(node, attr, source, params) {
  if (!node) return node;
  const slot = dynamicSlots.get(node)?.get(attr);
  if (slot) { dynamic.delete(slot.reference); dynamicSlots.get(node).delete(attr); }
  if (attr === 'text') rendered.delete(node);
  node.setAttribute(attr === 'text' ? 'data-i18n' : `data-i18n-${attr}`, source);
  node.setAttribute(attr === 'text' ? 'data-i18n-params' : `data-i18n-${attr}-params`, JSON.stringify(params || {}));
  applyNode(node);
  return node;
}
export const uiText = (node, source, params = {}) => bind(node, 'text', source, params);
export const uiAttr = (node, attr, source, params = {}) => bind(node, attr, source, params);
const dynamicSlots = new WeakMap();
function dynamicBind(node, attr, read) {
  if (!node) return node;
  const slots = dynamicSlots.get(node) || new Map();
  if (slots.has(attr)) dynamic.delete(slots.get(attr).reference);
  node.removeAttribute(attr === 'text' ? 'data-i18n' : `data-i18n-${attr}`);
  const binding = {node, attr, read, value:undefined, text:null};
  const value = String(read() ?? '');
  if (attr === 'text') { node.textContent = ''; binding.text = node.ownerDocument.createTextNode(value); node.append(binding.text); }
  else node.setAttribute(attr, value);
  binding.value = value; binding.reference = new WeakRef(binding); slots.set(attr, binding); dynamicSlots.set(node, slots); dynamic.add(binding.reference);
  return node;
}
export const uiTextDyn = (node, read) => dynamicBind(node, 'text', read);
export const uiAttrDyn = (node, attr, read) => dynamicBind(node, attr, read);
export function onLanguageChange(callback) { bindings.add(callback); return () => bindings.delete(callback); }
export function setLanguage(value) {
  const next = value === 'en' ? 'en' : 'zh';
  if (next === language) return;
  language = next;
  try { globalThis.localStorage?.setItem(languageKey, language); } catch {}
  if (globalThis.document) document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
  localize();
  for (const reference of dynamic) {
    const binding = reference.deref();
    if (!binding) { dynamic.delete(reference); continue; }
    const {node, attr, read, value} = binding;
    const current = attr === 'text' ? binding.text.data : node.getAttribute(attr);
    if ((attr === 'text' && binding.text.parentNode !== node) || current !== value) { dynamic.delete(reference); continue; }
    binding.value = String(read() ?? '');
    if (attr === 'text') binding.text.data = binding.value; else node.setAttribute(attr, binding.value);
  }
  for (const callback of bindings) callback(language);
  globalThis.document?.dispatchEvent(new CustomEvent('roche-language', {detail:{language}}));
}
// Only explicit markers are observed. Ordinary text, values, data and content stay untouched.
if (globalThis.document) {
  document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') applyNode(record.target);
      else for (const node of record.addedNodes) if (node.nodeType === 1) localize(node);
    }
  });
  observer.observe(document.documentElement, {subtree:true, childList:true, attributes:true, attributeFilter:['data-i18n','data-i18n-params','data-i18n-title','data-i18n-placeholder','data-i18n-aria-label','data-i18n-alt','data-i18n-title-params','data-i18n-placeholder-params','data-i18n-aria-label-params','data-i18n-alt-params']});
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => localize(), {once:true});
  else localize();
}
