(() => {
  if (globalThis.YomikuiAccountSelector) return;

  const ID = "yomikui-account-selector";
  const labelsJa = Object.freeze({
    title: "アカウントを切り替え",
    dismiss: "閉じる",
    loading: "アカウントを読み込み中…",
    error: "アカウントを読み込めませんでした",
    empty: "ほかに切り替えられるアカウントはありません",
    current: "使用中",
    manage: "Xでアカウントを管理",
  });

  const css = `
    #${ID} {
      --ya-bottom: clamp(8px, calc(100dvh - var(--ya-anchor-bottom, 100dvh)), max(8px, calc(100dvh - 240px)));
      position: fixed;
      left: clamp(8px, var(--ya-anchor-right, 66px), max(8px, calc(100vw - 300px)));
      bottom: var(--ya-bottom);
      z-index: 22001;
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      width: min(292px, calc(100vw - 16px));
      max-height: min(420px, calc(100dvh - var(--ya-bottom) - 8px));
      overflow: hidden;
      color: var(--popover-foreground);
      background: var(--popover);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: 0 8px 30px rgb(0 0 0 / .25);
      outline: none;
      font-size: 13px;
      line-height: 1.45;
    }
    #${ID} .ya-heading {
      display: flex;
      flex: none;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px 6px 14px;
    }
    #${ID} h2 { margin: 0; font-size: 13px; font-weight: 650; }
    #${ID} button { font: inherit; cursor: pointer; }
    #${ID} button:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
    #${ID} .ya-dismiss {
      flex: none;
      width: 28px;
      height: 28px;
      padding: 0;
      border-radius: 6px;
      color: var(--muted-foreground);
      font-size: 19px;
      line-height: 1;
    }
    #${ID} .ya-body { min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 0 6px 6px; }
    #${ID} .ya-list { margin: 0; padding: 0; list-style: none; }
    #${ID} .ya-row {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      min-height: 48px;
      padding: 6px 8px;
      border-radius: 7px;
      text-align: left;
    }
    #${ID} button:hover, #${ID} [aria-current="true"] .ya-row { background: var(--accent); }
    #${ID} button:disabled { cursor: default; }
    #${ID} .ya-avatar {
      position: relative;
      display: grid;
      flex: none;
      place-items: center;
      width: 32px;
      height: 32px;
      overflow: hidden;
      border: 1px solid var(--border);
      border-radius: 50%;
      color: var(--muted-foreground);
      background: var(--muted);
      font-weight: 650;
    }
    #${ID} .ya-avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    #${ID} .ya-identity { flex: 1; min-width: 0; }
    #${ID} .ya-name, #${ID} .ya-handle { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #${ID} .ya-name { font-weight: 600; }
    #${ID} .ya-handle, #${ID} .ya-status { color: var(--muted-foreground); font-size: 12px; }
    #${ID} .ya-current { flex: none; color: var(--popover-foreground); font-size: 11px; }
    #${ID} .ya-status { margin: 6px 8px 8px; }
    #${ID} .ya-footer { flex: none; padding: 5px 6px; border-top: 1px solid var(--border); }
    #${ID} .ya-manage { width: 100%; min-height: 32px; padding: 4px 8px; border-radius: 6px; text-align: left; }
  `;

  function Panel({ React, jsx, accounts = [], loading, error, onSelect, onDismiss, onOpenNative, anchor, trigger, labels }) {
    const { jsx: h, jsxs } = jsx;
    const text = { ...labelsJa, ...labels };
    const panel = React.useRef(null);
    const dismiss = React.useRef(onDismiss);
    dismiss.current = onDismiss;

    React.useEffect(() => {
      const popup = panel.current;
      if (!popup) return;
      const doc = popup.ownerDocument;
      const view = doc.defaultView;
      const source = trigger ?? doc.querySelector(`[aria-controls="${ID}"]`);
      let focusCheck;
      const onPointerDown = (event) => {
        if (!popup.contains(event.target) && !source?.contains(event.target)) dismiss.current();
      };
      const onKeyDown = (event) => {
        if (event.key !== "Escape" || !popup.contains(doc.activeElement)) return;
        event.preventDefault();
        event.stopPropagation();
        dismiss.current();
        source?.focus({ preventScroll: true });
      };
      // A column iframe receives its own pointer events. The parent can observe the focus transfer.
      const onWindowBlur = () => {
        view.clearTimeout(focusCheck);
        focusCheck = view.setTimeout(() => {
          if (doc.activeElement?.tagName === "IFRAME") dismiss.current();
        }, 0);
      };
      doc.addEventListener("pointerdown", onPointerDown, true);
      doc.addEventListener("keydown", onKeyDown, true);
      view?.addEventListener("blur", onWindowBlur);
      popup.focus({ preventScroll: true });
      return () => {
        doc.removeEventListener("pointerdown", onPointerDown, true);
        doc.removeEventListener("keydown", onKeyDown, true);
        view?.removeEventListener("blur", onWindowBlur);
        view?.clearTimeout(focusCheck);
      };
    }, [trigger]);

    const style = {};
    if (Number.isFinite(anchor?.right)) style["--ya-anchor-right"] = `${anchor.right + 12}px`;
    if (Number.isFinite(anchor?.bottom)) style["--ya-anchor-bottom"] = `${anchor.bottom}px`;
    let status;
    if (loading) status = text.loading;
    else if (error) status = typeof error === "string" ? error : text.error;
    else if (!accounts.some(account => !account.current)) status = text.empty;

    return jsxs("section", {
      id: ID,
      ref: panel,
      role: "dialog",
      tabIndex: -1,
      "aria-labelledby": `${ID}-title`,
      style,
      children: [
        h("style", { children: css }),
        jsxs("header", { className: "ya-heading", children: [
          h("h2", { id: `${ID}-title`, children: text.title }),
          h("button", {
            type: "button", className: "ya-dismiss", "aria-label": text.dismiss,
            onClick: () => {
              onDismiss();
              trigger?.focus({ preventScroll: true });
            },
            children: "×",
          }),
        ] }),
        jsxs("div", { className: "ya-body", children: [
          accounts.length > 0 && h("ul", {
            className: "ya-list", "aria-labelledby": `${ID}-title`,
            children: accounts.map(account => {
              const handle = `@${account.screenName}`;
              const name = account.name || handle;
              const row = [
                jsxs("span", { className: "ya-avatar", "aria-hidden": true, children: [
                  [...name][0],
                  account.avatarUrl && h("img", {
                    src: account.avatarUrl, alt: "", onError: event => { event.currentTarget.hidden = true; },
                  }),
                ] }),
                jsxs("span", { className: "ya-identity", children: [
                  h("span", { className: "ya-name", children: name }),
                  name !== handle && h("span", { className: "ya-handle", children: handle }),
                ] }),
              ];
              return h("li", {
                "aria-current": account.current || undefined,
                children: account.current
                  ? jsxs("div", { className: "ya-row", children: [...row, h("span", { className: "ya-current", children: text.current })] })
                  : jsxs("button", { type: "button", className: "ya-row", disabled: loading, onClick: () => onSelect(account), children: row }),
              }, account.screenName);
            }),
          }),
          status && h("p", { className: "ya-status", role: "status", children: status }),
        ] }),
        h("footer", { className: "ya-footer", children: h("button", {
          type: "button", className: "ya-manage", onClick: () => onOpenNative(), children: text.manage,
        }) }),
      ],
    });
  }

  globalThis.YomikuiAccountSelector = Object.freeze({ Panel });
})();
