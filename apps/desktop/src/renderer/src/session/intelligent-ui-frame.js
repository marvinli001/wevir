// 只作为源码插入不透明源的预览文档，不能在工作台里执行。
(() => {
  const root = document.documentElement;
  const apply = ({ theme, styles }) => {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    for (const [name, value] of Object.entries(styles.variables))
      root.style.setProperty(name, value);
  };
  apply(JSON.parse(document.currentScript.previousElementSibling.textContent));
  window.addEventListener('message', ({ source, data }) => {
    if (
      source === parent &&
      data?.jsonrpc === '2.0' &&
      data.method === 'ui/notifications/host-context-changed'
    )
      apply(data.params);
  });

  let id = 0;
  const request = (method, params) => {
    const next = ++id;
    parent.postMessage({ jsonrpc: '2.0', method, params, id: next }, '*');
    return next;
  };
  window.wevirUI = {
    send: (text) => request('ui/message', { role: 'user', content: [{ type: 'text', text }] }),
  };
  document.addEventListener('click', (event) => {
    if (!event.isTrusted || event.defaultPrevented) return;
    const link = event.composedPath().find((node) => node.matches?.('a[href]'));
    const url = link?.getAttribute('href');
    if (url && /^https?:\/\//i.test(url)) {
      event.preventDefault();
      request('ui/open-link', { url });
    }
  });

  // scrollHeight 至少是视口高，内容缩短时用根元素的实际布局高度。
  const resize = new ResizeObserver(() => {
    const height = Math.ceil(root.getBoundingClientRect().height);
    parent.postMessage(
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/size-changed',
        params: { height },
      },
      '*',
    );
  });
  resize.observe(root);
})();
