// 轻量 DOM 构建辅助：只用原生 DOM API，不拼接用户数据到 innerHTML（全部 textContent），避免 XSS。

export type Child = Node | string | null | undefined | false;

export function appendChildren(parent: Node, children: Child[]): void {
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string') parent.appendChild(document.createTextNode(child));
    else parent.appendChild(child);
  }
}

/**
 * E('button', { class: 'btn', type: 'button', onClick: fn }, '文字')
 * 约定：class/text/style/dataset/onXxx 走特殊处理；true 写入空属性；false/null/undefined 忽略。
 */
export function E(tag: string, props: Record<string, any> = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  const keys = Object.keys(props || {});
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = props[key];
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') {
      node.className = String(value);
    } else if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'style' && typeof value === 'object') {
      try { Object.assign((node as HTMLElement).style, value); } catch (err) { /* ignore */ }
    } else if (key === 'dataset' && typeof value === 'object') {
      const dk = Object.keys(value);
      for (let j = 0; j < dk.length; j++) (node as HTMLElement).dataset[dk[j]] = String(value[dk[j]]);
    } else if (key.length > 2 && key.slice(0, 2) === 'on' && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

export function clearNode(node: Node): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少界面元素 #${id}`);
  return el as unknown as T;
}

export function setClass(el: Element | null, className: string, on: boolean): void {
  if (!el) return;
  if (on) el.classList.add(className);
  else el.classList.remove(className);
}

/** 创建带标签的表单行（label 使用 for 与控件 id 绑定时传入 id） */
export function field(labelText: string, control: HTMLElement, opts: { hint?: string; controlId?: string; className?: string } = {}): HTMLElement {
  const labelProps: Record<string, any> = { class: 'field-label' };
  if (opts.controlId) labelProps.for = opts.controlId;
  const wrap = E('div', { class: 'field' + (opts.className ? ' ' + opts.className : '') },
    E('label', labelProps, labelText),
    control
  );
  if (opts.hint) wrap.appendChild(E('div', { class: 'field-hint', text: opts.hint }));
  return wrap;
}
