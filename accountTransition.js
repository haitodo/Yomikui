(() => {
  const CHECK_INTERVAL_MS = 250;
  const CHECK_TIMEOUT_MS = 15000;

  const handleOf = account => typeof account?.screenName === "string" && /^\w{1,15}$/.test(account.screenName)
    ? account.screenName.toLowerCase() : null;

  function create({ getFrames, onState, reloadColumns, onCommit }) {
    let current = null;
    let checkTimer = null;
    let paintFrame = null;
    const previousHandles = new WeakMap();
    const replacedFrames = new WeakSet();

    function stopScheduledWork() {
      window.clearTimeout(checkTimer);
      if (paintFrame !== null) window.cancelAnimationFrame(paintFrame);
      checkTimer = null;
      paintFrame = null;
    }

    function registeredFrame(event) {
      if (!event.source) return null;
      return getFrames().find(entry => entry.frame === event.source && entry.origin === event.origin);
    }

    function post(entry, message) {
      try {
        entry.frame.postMessage(message, entry.origin);
        return true;
      } catch {
        return false;
      }
    }

    function canDismiss(operation) {
      return !operation.confirmed && (!operation.selectionSent || operation.selectionUnavailable ||
        (operation.previousHandle && operation.lastSourceHandle === operation.previousHandle));
    }

    function setPhase(operation, phase) {
      operation.phase = phase;
      onState({ phase, account: operation.account, confirmed: operation.confirmed, canDismiss: Boolean(canDismiss(operation)) });
    }

    function fail(operation) {
      stopScheduledWork();
      setPhase(operation, "error");
    }

    function requestAccount(operation, entry) {
      operation.probed.add(entry.frame);
      post(entry, {
        type: "yomikui-request-account-info",
        requestId: operation.checkId,
        requireContent: operation.phase === "reloading",
      });
    }

    function framesToWaitFor(operation, frames) {
      const visible = frames.filter(entry => entry.visible);
      return visible.length ? visible : frames.filter(entry => entry.id === operation.source.id);
    }

    function isReady(operation, entry) {
      if (!entry.frame || operation.priorFrames.has(entry.frame)) return false;
      if (entry.requiresIdentity !== false) return operation.verified.has(entry.frame);
      const ready = operation.frameReady.get(entry.frame);
      return Boolean(ready && ready.origin === entry.origin && (!ready.columnId || ready.columnId === entry.id));
    }

    function finishIfReady(operation, visible) {
      if (!operation.confirmed || !visible.every(entry => isReady(operation, entry))) return false;
      stopScheduledWork();
      for (const frame of operation.verified) previousHandles.set(frame, operation.target);
      current = null;
      onCommit(operation.account);
      onState(null);
      return true;
    }

    function check(operation) {
      if (current !== operation) return;
      if (Date.now() >= operation.deadline) {
        fail(operation);
        return;
      }
      const frames = getFrames();
      if (operation.phase === "selecting") {
        const owner = frames.find(entry => entry.frame === operation.source.frame && entry.origin === operation.source.origin);
        if (owner) requestAccount(operation, owner);
      } else if (operation.phase === "reloading") {
        const required = framesToWaitFor(operation, frames);
        if (finishIfReady(operation, required)) return;
        for (const entry of required) {
          if (entry.frame && entry.requiresIdentity !== false && !operation.priorFrames.has(entry.frame) && !isReady(operation, entry)) {
            requestAccount(operation, entry);
          }
        }
      }
      checkTimer = window.setTimeout(() => check(operation), CHECK_INTERVAL_MS);
    }

    function beginCheck(operation) {
      stopScheduledWork();
      operation.checkId = globalThis.crypto.randomUUID();
      operation.probed = new Set();
      operation.deadline = Date.now() + CHECK_TIMEOUT_MS;
    }

    function reload(operation) {
      beginCheck(operation);
      operation.priorFrames = new Set(getFrames().map(entry => entry.frame).filter(Boolean));
      for (const frame of operation.priorFrames) replacedFrames.add(frame);
      operation.verified = new Set();
      operation.frameReady = new WeakMap();
      setPhase(operation, "reloading");
      reloadColumns();
      check(operation);
    }

    function start({ frame, origin, requestId, account }) {
      const target = handleOf(account);
      const owner = registeredFrame({ source: frame, origin });
      if (current || !target || typeof requestId !== "string" || !requestId || !owner) return false;

      const operation = { account, target, source: { id: owner.id, frame, origin }, requestId, confirmed: false, previousHandle: previousHandles.get(frame) };
      current = operation;
      setPhase(operation, "selecting");
      // Give the opaque transition overlay a paint before X can change its source column.
      paintFrame = window.requestAnimationFrame(() => {
        if (current !== operation) return;
        paintFrame = window.requestAnimationFrame(() => {
          if (current !== operation) return;
          beginCheck(operation);
          const owner = registeredFrame({ source: frame, origin });
          if (!owner || !post(owner, { type: "yomikui-select-account", requestId, screenName: account.screenName })) {
            fail(operation);
            return;
          }
          operation.selectionSent = true;
          check(operation);
        });
      });
      return true;
    }

    function handleMessage(event) {
      const operation = current;
      const message = event.data;
      if (!operation || !message || !event.source || typeof event.source !== "object") return;
      if (message.type === "yomikui-account-switch-unavailable" && operation.phase === "selecting" &&
          message.requestId === operation.requestId && event.source === operation.source.frame && event.origin === operation.source.origin) {
        operation.selectionUnavailable = true;
        fail(operation);
        return;
      }
      if (message.type === "yomikui-frame-ready" && operation.phase === "reloading" && !operation.priorFrames.has(event.source)) {
        operation.frameReady.set(event.source, { origin: event.origin, columnId: message.columnId });
        finishIfReady(operation, framesToWaitFor(operation, getFrames()));
        return;
      }
      if (message.type !== "yomikui-account-info-response" || message.requestId !== operation.checkId ||
          !operation.probed?.has(event.source) || !registeredFrame(event)) return;

      const handle = handleOf(message.account);
      if (operation.phase === "selecting" && event.source === operation.source.frame && event.origin === operation.source.origin) {
        operation.lastSourceHandle = handle;
        if (handle === operation.target) {
          operation.confirmed = true;
          reload(operation);
        }
        return;
      }
      if (operation.phase === "reloading" && !operation.priorFrames.has(event.source)) {
        if (handle !== operation.target) return;
        operation.verified.add(event.source);
        operation.confirmed = true;
        finishIfReady(operation, framesToWaitFor(operation, getFrames()));
      }
    }

    function acceptAccount(event) {
      if (current || !registeredFrame(event) || replacedFrames.has(event.source)) return false;
      const account = event.data?.account;
      const handle = handleOf(account);
      if (handle) previousHandles.set(event.source, handle);
      return Boolean(handle || (typeof account?.avatarUrl === "string" && account.avatarUrl));
    }

    function retry() {
      const operation = current;
      if (operation?.phase !== "error") return false;
      const owner = registeredFrame({ source: operation.source.frame, origin: operation.source.origin });
      if (operation.confirmed || !owner) {
        reload(operation);
      } else {
        operation.lastSourceHandle = null;
        beginCheck(operation);
        setPhase(operation, "selecting");
        check(operation);
      }
      return true;
    }

    function dispose() {
      stopScheduledWork();
      current = null;
    }

    function dismiss() {
      if (current?.phase !== "error" || !canDismiss(current)) return false;
      dispose();
      onState(null);
      return true;
    }

    return { start, handleMessage, acceptAccount, retry, dismiss, dispose };
  }

  globalThis.YomikuiAccountTransition = { create };
})();
