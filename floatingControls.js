// Dashboard-only UI and reading requests. Timeline refreshes remain sequential.
(() => {
  if (globalThis.YomikuiFloatingControls) return;
  const PREFIX = 'yomikui-home-refresh-';
  const NAVIGATION_TIMEOUT_MS = 1200;
  const READING_ACTION_INTERVAL_MS = 300;
  const WHEEL_SMOOTH_MS = 144;
  const WHEEL_FIRST_STEP_MS = 4;
  const WHEEL_MAX_STEP_MS = 32;
  const WHEEL_SMOOTH_MIN_PIXELS = 48;
  const STORAGE_KEY = 'yomikui_floating_controls_v1';
  const TARGETS_KEY = 'yomikui_reading_targets_v1';
  const GROUPS = Object.freeze({ recommended: 'おすすめ', following: 'フォロー中', search: '検索結果', explore: '話題を検索' });
  const COLORS = Object.freeze({ bluegray: 'ブルーグレー', lavender: 'ラベンダー', sage: 'セージ', gray: 'グレー', theme: 'テーマに合わせる' });
  const ALL_GROUPS = Object.freeze(Object.keys(GROUPS));
  const FRAME_EVENT_TYPES = new Set(['yomikui-frame-ready', 'yomikui-tab-change', 'yomikui-path-change']);
  const VALID_CONTEXT_KINDS = new Set([...ALL_GROUPS, 'other', null]);
  const NAVIGATED_STATUSES = new Set(['moved', 'edge', 'skipped', 'failed']);
  const trusted = origin => origin === 'https://x.com' || origin === 'https://twitter.com';
  const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
  const normalizeCoord = value => Number.isFinite(value) ? clamp(value) : null;
  const sameRecord = (a, b) => {
    if (!a || !b) return false;
    const keysA = Object.keys(a);
    if (keysA.length !== Object.keys(b).length) return false;
    for (const key of keysA) if (a[key] !== b[key]) return false;
    return true;
  };
  const wheelTime = frameTime => globalThis.performance ? frameTime ?? globalThis.performance.now() : Date.now();
  const readable = column => globalThis.YomikuiHomeScroll.isReadableColumn(column);
  const REASONS = {
    hidden: '画面外・非表示', draft: '投稿を入力中', dialog: 'ダイアログを表示中',
    busy: '更新を処理中', 'not-timeline': '投稿一覧以外を表示中', unavailable: '投稿一覧を確認できませんでした',
    timeout: '列の応答を確認できませんでした', cancelled: '操作を中止しました', error: '移動操作に失敗しました',
    'target-changed': '表示内容が対象から変わりました',
  };
  const targetGroup = target => typeof target === 'string' && target.startsWith('group:') ? target.slice(6) : null;
  const groupName = value => Object.hasOwn(GROUPS, value) ? value : targetGroup(value);
  function selectionPreferences(value) {
    const valid = candidate => typeof candidate === 'string' && Object.hasOwn(GROUPS, groupName(candidate));
    if (typeof value === 'string') {
      if (value === 'all') return { selectionMode: 'multiple', single: 'recommended', multiple: ALL_GROUPS, multipleReady: true };
      value = { single: valid(value) ? groupName(value) : 'recommended' };
    }
    const single = valid(value?.single) ? groupName(value.single) : 'recommended';
    return {
      selectionMode: value?.selectionMode === 'multiple' ? 'multiple' : 'single', single,
      multiple: Array.isArray(value?.multiple) ? [...new Set(value.multiple.filter(valid).map(groupName))] : [single],
      multipleReady: value?.multipleReady === true || value?.selectionMode === 'multiple',
    };
  }
  const selectedGroups = selection => selection.selectionMode === 'multiple' ? selection.multiple : [selection.single];
  const targetKey = target => Array.isArray(target) ? [...new Set(target)].sort().join(',') : target;
  const frameGroup = (target, kind) => Array.isArray(target) ? kind : targetGroup(target);
  const workspaceKey = id => typeof id === 'string' && id.length > 0 && id.length <= 100 ? id : 'default';
  function matchesReadingTarget(column, target, kind) {
    if (Array.isArray(target)) return Object.hasOwn(GROUPS, kind) && target.includes(kind);
    const group = targetGroup(target);
    return target === 'all' || (group ? Object.hasOwn(GROUPS, group) && kind === group : column.id === target);
  }
  const matchesTarget = (column, target, kinds) => matchesReadingTarget(column, target, kinds[column.id]);

  async function loadTarget(workspaceId) {
    try {
      await savingTargets;
      return selectionPreferences((await chrome.storage.local.get(TARGETS_KEY))[TARGETS_KEY]?.[workspaceKey(workspaceId)]);
    }
    catch { return selectionPreferences(); }
  }

  let savingTargets = Promise.resolve();
  function saveTarget(workspaceId, target) {
    const next = selectionPreferences(target);
    savingTargets = savingTargets.then(async () => {
      try {
        const value = (await chrome.storage.local.get(TARGETS_KEY))[TARGETS_KEY];
        const previous = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        await chrome.storage.local.set({ [TARGETS_KEY]: { ...previous, [workspaceKey(workspaceId)]: next } });
      } catch {}
    });
    return savingTargets;
  }

  function preferences(value) {
    const rawMinimized = value?.minimized;
    const minimized = {};
    if (typeof rawMinimized === 'object' && rawMinimized !== null && !Array.isArray(rawMinimized)) {
      for (const [k, v] of Object.entries(rawMinimized)) {
        if (typeof v === 'boolean') minimized[workspaceKey(k)] = v;
      }
    } else if (typeof rawMinimized === 'boolean') {
      minimized.default = rawMinimized;
    }
    return {
      x: normalizeCoord(value?.x),
      y: normalizeCoord(value?.y),
      hideEmpty: value?.hideEmpty !== false,
      smoothWheel: value?.smoothWheel !== false,
      color: Object.hasOwn(COLORS, value?.color) ? value.color : 'bluegray',
      transparency: Number.isFinite(value?.transparency) ? Math.max(0, Math.min(80, Math.round(value.transparency / 5) * 5)) : 0,
      minimized: Object.freeze(minimized),
    };
  }

  // The panel and the sidebar button live in separate dashboard components.
  // The panel owns the persisted preference; this store only mirrors it so the
  // sidebar can show the state and ask the panel to toggle.
  const dock = (() => {
    let state = Object.freeze({ available: false, minimized: false, phase: 'idle', feedback: null });
    const listeners = new Set();
    let toggleHandler = null, focusHandler = null;
    return Object.freeze({
      get: () => state,
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      publish(patch) {
        if (Object.keys(patch).every(key => Object.is(state[key], patch[key]))) return;
        state = Object.freeze({ ...state, ...patch });
        for (const listener of [...listeners]) listener(state);
      },
      connect(handler) { toggleHandler = handler; return () => { if (toggleHandler === handler) toggleHandler = null; }; },
      toggle() { toggleHandler?.(!state.minimized); },
      registerFocus(handler) { focusHandler = handler; return () => { if (focusHandler === handler) focusHandler = null; }; },
      focus() { focusHandler?.(); },
    });
  })();

  const FEEDBACK = Object.freeze({ 完了: 'success', 一部: 'warning', 未確認: 'warning', 対象外: 'warning', 中止済: 'muted' });
  function refreshFeedback(view) {
    if (view.phase === 'cancelled') return '中止済';
    const results = view.results ?? [];
    if (!results.length) return '更新';
    let hasSkipped = false, hasDone = false;
    for (const result of results) {
      if (result.status === 'failed' || result.status === 'requested') return '未確認';
      if (result.status === 'skipped') hasSkipped = true;
      else if (result.status === 'updated' || result.status === 'reloaded') hasDone = true;
    }
    return hasSkipped ? (hasDone ? '一部' : '対象外') : '完了';
  }

  function countVisibleGroups(columns, kinds) {
    const counts = { recommended: 0, following: 0, search: 0, explore: 0 };
    for (const column of columns) {
      const kind = kinds[column.id];
      if (Object.hasOwn(counts, kind)) counts[kind]++;
    }
    return counts;
  }

  function summarizeRefreshTargets(columns, kinds, highTweetLoadIds) {
    const { REFRESH_KINDS, isReloadRefreshKind } = globalThis.YomikuiHomeScroll;
    const grouped = new Map();
    for (const column of columns) {
      const kind = kinds[column.id];
      if (!Object.hasOwn(GROUPS, kind)) continue;
      let entry = grouped.get(kind);
      if (!entry) {
        entry = { kind, reloadCount: 0, updateCount: 0 };
        grouped.set(kind, entry);
      }
      if (isReloadRefreshKind(kind, highTweetLoadIds?.has(column.id))) entry.reloadCount++;
      else entry.updateCount++;
    }
    const targets = [];
    for (const kind of REFRESH_KINDS) {
      const entry = grouped.get(kind);
      if (entry) targets.push(entry);
    }
    return targets;
  }

  function formatRefreshPlan(targets) {
    let plan = '';
    for (const { kind, reloadCount, updateCount } of targets) {
      if (reloadCount > 0) plan += `${GROUPS[kind]} ${reloadCount}列を再読み込みします。`;
      if (updateCount > 0) plan += `${GROUPS[kind]} ${updateCount}列の新着を読み込みます。`;
    }
    return plan;
  }

  function formatReadingDetails(results) {
    if (!results.length) return '';
    return results.map(result => `${result.title || '列'}: ${
      result.status === 'moved' ? '移動操作済み' : result.status === 'edge' ? '端に到達' : REASONS[result.reason] || '応答未確認'
    }`).join('\n');
  }

  async function loadPreferences() {
    try { return preferences((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]); }
    catch { return preferences(); }
  }

  let saving = Promise.resolve();
  function savePreferences(value) {
    const next = preferences(value);
    saving = saving.then(async () => {
      try { await chrome.storage.local.set({ [STORAGE_KEY]: next }); } catch {}
    });
    return saving;
  }

  // The rack's existing observer includes a 200px preload margin. Reading must
  // use the actual visible area instead, and must never mount an offscreen frame.
  function visibleColumnIds(candidates) {
    const ids = new Set();
    const rack = document.querySelector('.rd-rack');
    if (!rack) return ids;
    const rect = rack.getBoundingClientRect();
    const left = Math.max(0, rect.left), right = Math.min(window.innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return ids;
    for (const element of rack.querySelectorAll('[data-column-id]')) {
      const id = element.getAttribute('data-column-id');
      if (!id || (candidates && !candidates.has(id))) continue;
      const bounds = element.getBoundingClientRect();
      if (Math.min(bounds.right, right) - Math.max(bounds.left, left) >= 1 &&
          Math.min(bounds.bottom, bottom) - Math.max(bounds.top, top) >= 1) {
        ids.add(id);
      }
    }
    return ids;
  }

  function forwardWheel(frame, action, wheelScope) {
    if (frame.origin === window.location.origin) {
      // Both content scripts use the extension's isolated world. Calling the
      // live frame there avoids waiting for a queued message task before paint.
      try { if (frame.window.YomikuiHomeRefresh?.scrollFrame?.(window, action, wheelScope)) return; } catch {}
    }
    // Cross-origin frames and frames without a direct handler still use the
    // original message with an exact target origin.
    try { frame.window.postMessage({ type: PREFIX + 'scroll', requestId: crypto.randomUUID(), sentAt: Date.now(), wheelScope, ...action }, frame.origin); } catch {}
  }

  class ReadingController {
    constructor({ getState, getFrame, getVisibleIds = visibleColumnIds, onChange, onContext = () => {} }) {
      Object.assign(this, { getState, getFrame, getVisibleIds, onChange, onContext });
      this.pending = new Map();
      this.contexts = new Map();
      this.visible = new Set();
      this.wheelActivity = new Map();
      this.wheelMotion = window.matchMedia?.('(prefers-reduced-motion: no-preference)');
      this.active = null;
      this.receive = this.receive.bind(this);
      this.onVisibility = () => { if (document.hidden) this.cancel(); };
      this.onPageHide = () => this.cancel();
      window.addEventListener('message', this.receive);
      window.addEventListener('pagehide', this.onPageHide);
      document.addEventListener('visibilitychange', this.onVisibility);
      this.syncState();
    }

    receive(event) {
      const data = event.data;
      if (data?.type === PREFIX + 'context' || FRAME_EVENT_TYPES.has(data?.type)) {
        const column = this.getState().columns.find(column => column.id === data.columnId && readable(column));
        const frame = column && this.getFrame(column.id);
        if (!frame?.window || event.source !== frame.window || event.origin !== frame.origin || !trusted(event.origin)) return;
        if (data.type === PREFIX + 'context') {
          if (!VALID_CONTEXT_KINDS.has(data.kind)) return;
          const wheelScope = typeof data.wheelScope === 'string' && data.wheelScope.length <= 100 ? data.wheelScope : undefined;
          this.contexts.set(column.id, { ...frame, kind: data.kind, wheelScope });
          this.publishContexts();
        } else if (this.getVisibleIds(new Set([column.id])).has(column.id)) this.requestContext(column, true);
        return;
      }
      const pending = this.pending.get(data?.requestId);
      if (!pending || data.type !== PREFIX + 'navigated' || data.columnId !== pending.columnId ||
          event.source !== pending.frame || event.origin !== pending.origin || !trusted(event.origin) ||
          !NAVIGATED_STATUSES.has(data.status)) return;
      pending.finish({ status: data.status, reason: data.reason });
    }

    columnKind(id, frame = this.getFrame(id)) {
      const entry = this.contexts.get(id);
      return entry && entry.window === frame?.window && entry.origin === frame.origin ? entry.kind : undefined;
    }

    kinds() {
      const result = {};
      for (const column of this.getState().columns) {
        if (!readable(column)) continue;
        const kind = this.columnKind(column.id);
        if (kind !== undefined) result[column.id] = kind;
      }
      return result;
    }

    selectedColumns(target = 'all', visible = this.getVisibleIds(), kinds = this.kinds()) {
      return this.getState().columns.filter(column => readable(column) && visible.has(column.id) && matchesTarget(column, target, kinds));
    }

    publishContexts() {
      const kinds = this.kinds();
      if (!this.disposed && !sameRecord(this.lastKinds, kinds)) { this.lastKinds = kinds; this.onContext(kinds); }
    }

    requestContext(column, force = false) {
      const frame = this.getFrame(column.id);
      if (!frame?.window || !trusted(frame.origin)) { this.contexts.delete(column.id); return; }
      const previous = this.contexts.get(column.id);
      if (previous?.window === frame.window && previous.origin === frame.origin) {
        if (!force) return;
      } else this.contexts.set(column.id, { ...frame, kind: null });
      try { frame.window.postMessage({ type: PREFIX + 'describe', columnId: column.id }, frame.origin); } catch {}
    }

    syncVisible(ids = this.getVisibleIds()) {
      if (this.disposed) return;
      for (const column of this.getState().columns) {
        if (readable(column) && ids.has(column.id)) this.requestContext(column, !this.visible.has(column.id));
      }
      this.visible = new Set(ids);
      this.publishContexts();
    }

    request(column, frame, group) {
      return new Promise(resolve => {
        const action = { columnId: column.id, mode: 'top', ...(group ? { group } : {}) };
        if (frame.origin === window.location.origin) {
          try {
            const result = frame.window.YomikuiHomeRefresh?.navigateFrame?.(window, action);
            if (NAVIGATED_STATUSES.has(result?.status)) {
              resolve({ columnId: column.id, title: column.title, ...result });
              return;
            }
          } catch {}
        }
        const id = crypto.randomUUID();
        const pending = { columnId: column.id, frame: frame.window, origin: frame.origin };
        pending.finish = result => {
          if (!this.pending.delete(id)) return;
          clearTimeout(pending.timer);
          resolve({ columnId: column.id, title: column.title, ...result });
        };
        this.pending.set(id, pending);
        pending.timer = setTimeout(() => pending.finish({ status: 'failed', reason: 'timeout' }), NAVIGATION_TIMEOUT_MS);
        try { frame.window.postMessage({ type: PREFIX + 'navigate', requestId: id, ...action }, frame.origin); }
        catch { pending.finish({ status: 'failed', reason: 'error' }); }
      });
    }

    wheel({ target = 'all', deltaY, deltaMode = 0, smoothWheel = true }) {
      if (this.disposed || document.hidden || !globalThis.YomikuiHomeScroll.isReadingAction({ mode: 'wheel', deltaY, deltaMode })) return false;
      const { activeWorkspaceId: workspaceId } = this.getState();
      // Keep fine trackpad input and page units responsive. Smooth larger
      // pixel steps and whole multi-line notches across paints.
      const distance = Math.abs(deltaY);
      const direction = Math.sign(deltaY);
      const motionEnabled = smoothWheel === true && this.wheelMotion?.matches === true;
      const previous = this.wheelBuffer;
      const sameTarget = previous != null && previous.workspaceId === workspaceId && targetKey(previous.target) === targetKey(target);
      const smoothInput = (deltaMode === 0 && distance >= WHEEL_SMOOTH_MIN_PIXELS && distance <= Number.MAX_SAFE_INTEGER) ||
        (deltaMode === 1 && Number.isSafeInteger(deltaY) && distance > 1);
      // A fine same-direction input can join a running animation without
      // applying the old remainder in one step.
      const continuing = sameTarget && previous.smooth && previous.deltaMode === deltaMode && previous.direction === direction;
      const smooth = motionEnabled && (smoothInput || continuing);
      if (previous && (!continuing || !motionEnabled || !Number.isFinite(previous.deltaY + deltaY))) {
        this.clearWheel();
        // Reverse an animation from the current position. Other changes still
        // deliver queued input in order, including at a column's edge.
        if (sameTarget && motionEnabled && (previous.deltaMode !== deltaMode || previous.direction === direction)) {
          this.sendWheel(previous, previous.deltaY);
        }
      }
      if (!smooth) return this.sendWheel({ workspaceId, target, deltaMode }, deltaY);
      if (this.wheelBuffer) {
        this.wheelBuffer.deltaY += deltaY;
        this.wheelBuffer.recipients = null;
        if (smoothInput) this.wheelBuffer.remainingMs = WHEEL_SMOOTH_MS;
        return true;
      }
      const now = wheelTime();
      this.wheelBuffer = {
        workspaceId, target: Array.isArray(target) ? [...target] : target,
        deltaMode, direction, deltaY, smooth, lastPaint: now - WHEEL_FIRST_STEP_MS,
        remainingMs: WHEEL_SMOOTH_MS + WHEEL_FIRST_STEP_MS, frame: null,
      };
      return this.flushWheel(now);
    }

    flushWheel(timestamp) {
      const buffer = this.wheelBuffer;
      if (!buffer || !this.wheelMotion?.matches) { this.clearWheel(); return false; }
      const now = Math.max(timestamp, buffer.lastPaint);
      let deltaY = buffer.deltaY;
      // Advance the ease-out by bounded display time so a delayed paint
      // cannot release the full remaining distance in one jump.
      const remainingMs = Math.max(0, buffer.remainingMs - Math.min(now - buffer.lastPaint, WHEEL_MAX_STEP_MS));
      if (remainingMs > 0) {
        const remaining = remainingMs / buffer.remainingMs;
        const distance = Math.abs(deltaY);
        deltaY = Math.sign(deltaY) * Math.min(distance, Math.ceil(distance * (1 - remaining * remaining)));
      }
      buffer.remainingMs = remainingMs;
      buffer.deltaY -= deltaY;
      buffer.lastPaint = now;
      if (buffer.deltaY !== 0) {
        buffer.frame = requestAnimationFrame(time => this.flushWheel(wheelTime(time)));
      } else this.clearWheel();
      return this.sendWheel(buffer, deltaY);
    }

    sendWheel(buffer, deltaY) {
      if (deltaY === 0) return false;
      const state = this.getState();
      if (this.disposed || document.hidden || state.activeWorkspaceId !== buffer.workspaceId) return false;
      const candidates = new Map();
      for (const column of state.columns) {
        if (!readable(column) || state.columnComposing?.[column.id]) continue;
        // Only fresh wheel input can address a newly visible or replaced frame.
        const recipient = buffer.recipients?.get(column.id);
        if (buffer.recipients && !recipient) continue;
        const frame = this.getFrame(column.id);
        if (!frame?.window || !trusted(frame.origin)) continue;
        const kind = this.columnKind(column.id, frame);
        const group = frameGroup(buffer.target, kind);
        const wheelScope = kind === undefined ? undefined : this.contexts.get(column.id)?.wheelScope;
        if (recipient && (recipient.frame.window !== frame.window || recipient.frame.origin !== frame.origin ||
            recipient.group !== group || recipient.wheelScope !== wheelScope)) continue;
        if (matchesReadingTarget(column, buffer.target, kind)) candidates.set(column.id, { frame, group, wheelScope });
      }
      if (buffer.smooth) buffer.recipients = candidates;
      if (candidates.size) {
        // Recheck current bounds because the rack may have moved since the last input.
        const visible = this.getVisibleIds(candidates);
        const now = Date.now();
        for (const [columnId, { frame, group, wheelScope }] of candidates) {
          if (!visible.has(columnId)) { candidates.delete(columnId); continue; }
          if (this.active && !this.active.cancelled) {
            this.active.cancelledByWheel = true;
            this.cancelMove();
          }
          if (!this.wheelActivity.has(columnId) || now - this.wheelActivity.get(columnId) >= 500) {
            this.wheelActivity.set(columnId, now);
            state.markColumnActivity?.(columnId);
          }
          forwardWheel(frame, {
            columnId, mode: 'wheel',
            deltaY, deltaMode: buffer.deltaMode,
            ...(group ? { group } : {}),
          }, wheelScope);
        }
      }
      if (buffer.smooth && !candidates.size && this.wheelBuffer === buffer) this.clearWheel();
      return candidates.size > 0;
    }

    clearWheel() {
      if (this.wheelBuffer?.frame != null) cancelAnimationFrame(this.wheelBuffer.frame);
      this.wheelBuffer = null;
    }

    async move({ target = 'all', mode }) {
      if (this.disposed || this.active || document.hidden || mode !== 'top') return;
      this.clearWheel();
      const state = this.getState();
      const kinds = this.kinds();
      const columns = this.selectedColumns(target, undefined, kinds);
      if (!columns.length) {
        this.onChange({ busy: false, results: [], message: '画面内に閲覧対象の列がありません' });
        return;
      }
      const job = { workspaceId: state.activeWorkspaceId, cancelled: false };
      this.active = job;
      const started = Date.now();
      this.onChange({ busy: true, results: [], message: `${columns.length}列を移動中` });
      let results = [];
      try {
        results = await Promise.all(columns.map(column => {
          if (job.cancelled) return { columnId: column.id, title: column.title, status: 'skipped', reason: 'cancelled' };
          const frame = this.getFrame(column.id);
          if (state.columnComposing?.[column.id]) return { columnId: column.id, title: column.title, status: 'skipped', reason: 'draft' };
          if (!frame?.window || !trusted(frame.origin)) return { columnId: column.id, title: column.title, status: 'skipped', reason: 'unavailable' };
          state.markColumnActivity?.(column.id);
          return this.request(column, frame, frameGroup(target, kinds[column.id]));
        }));
        // Bound rapid clicks without queuing new commands.
        const remaining = READING_ACTION_INTERVAL_MS - (Date.now() - started);
        if (remaining > 0 && !job.cancelled) await new Promise(resolve => {
          job.release = resolve;
          job.timer = setTimeout(resolve, remaining);
        });
      } catch {
        for (const pending of this.pending.values()) pending.finish({ status: 'failed', reason: 'error' });
        results = [{ status: 'failed', reason: 'error' }];
      } finally {
        clearTimeout(job.timer);
        this.active = null;
        if (!this.disposed) this.onChange({ busy: false, results, message: job.cancelledByWheel ? 'ホイール操作に切り替えました' : job.cancelled ? '閲覧操作を中止しました' : readingSummary(results) });
      }
    }

    syncState() {
      const state = this.getState();
      const changed = state.activeWorkspaceId !== this.workspaceId || state.columns !== this.columns;
      if (state.activeWorkspaceId !== this.workspaceId) {
        this.cancel(); this.contexts.clear(); this.visible.clear(); this.wheelActivity.clear(); this.workspaceId = state.activeWorkspaceId;
      }
      this.columns = state.columns;
      const columnIds = new Set();
      const readableIds = new Set();
      for (const column of state.columns) {
        columnIds.add(column.id);
        if (readable(column)) readableIds.add(column.id);
      }
      for (const id of this.contexts.keys()) if (!readableIds.has(id)) this.contexts.delete(id);
      for (const id of this.wheelActivity.keys()) if (!columnIds.has(id)) this.wheelActivity.delete(id);
      if (changed) this.syncVisible();
      else {
        // Activity updates need not measure the rack again. Its scroll/resize
        // listener supplies visibility changes; only replaced frames need a probe.
        for (const column of state.columns) if (readableIds.has(column.id) && this.visible.has(column.id)) this.requestContext(column);
        this.publishContexts();
      }
      for (const pending of this.pending.values()) {
        if (!readableIds.has(pending.columnId)) pending.finish({ status: 'skipped', reason: 'cancelled' });
      }
    }

    cancel() {
      this.clearWheel();
      this.cancelMove();
    }

    cancelMove() {
      if (!this.active) return;
      this.active.cancelled = true;
      for (const pending of this.pending.values()) pending.finish({ status: 'skipped', reason: 'cancelled' });
      this.active.release?.();
    }

    dispose() {
      this.disposed = true;
      this.cancel();
      window.removeEventListener('message', this.receive);
      window.removeEventListener('pagehide', this.onPageHide);
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
  }

  function installWheel(panel, onWheel) {
    const receive = event => {
      const deltaMode = event.deltaMode ?? 0;
      const deltaY = event.deltaY;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
          Math.abs(event.deltaX || 0) > Math.abs(deltaY) ||
          event.target.closest?.('label, select, input, textarea, [contenteditable="true"], [role="listbox"], [role="menu"]') ||
          panel.scrollHeight > panel.clientHeight + 1) return;
      const action = { deltaY, deltaMode };
      if (globalThis.YomikuiHomeScroll.isReadingAction({ mode: 'wheel', ...action }) && onWheel(action)) event.preventDefault();
    };
    panel.addEventListener('wheel', receive, { passive: false, capture: true });
    return () => panel.removeEventListener('wheel', receive, { capture: true });
  }

  function readingSummary(results) {
    let moved = 0, edge = 0, skipped = 0, failed = 0;
    for (const result of results) {
      if (result.status === 'moved') moved++;
      else if (result.status === 'edge') edge++;
      else if (result.status === 'skipped') skipped++;
      else if (result.status === 'failed') failed++;
    }
    return [
      moved && `移動 ${moved}列`,
      edge && `端に到達 ${edge}列`,
      skipped && `スキップ ${skipped}列`,
      failed && `応答未確認 ${failed}列`,
    ].filter(Boolean).join(' ／ ');
  }

  // Imperative position updates avoid rerendering React or saving storage on
  // every pointer move. The transparent shield keeps iframe content inert.
  class PanelPosition {
    constructor({ panel, handle, position, onCommit, onDragStart }) {
      Object.assign(this, { panel, handle, onCommit, onDragStart });
      this.position = { x: normalizeCoord(position?.x), y: normalizeCoord(position?.y) };
      this.listeners = [];
      const listen = (target, type, callback, options) => {
        target?.addEventListener(type, callback, options);
        this.listeners.push(() => target?.removeEventListener(type, callback, options));
      };
      listen(handle, 'pointerdown', event => this.start(event));
      listen(handle, 'pointermove', event => this.move(event));
      listen(handle, 'pointerup', event => this.end(event));
      listen(handle, 'pointercancel', event => this.end(event, true));
      listen(handle, 'lostpointercapture', event => this.end(event, true));
      listen(handle, 'dblclick', event => this.resetPosition(event));
      listen(handle, 'keydown', event => this.key(event));
      const resize = () => this.resize();
      listen(window, 'resize', resize);
      listen(window.visualViewport, 'resize', resize);
      listen(window.visualViewport, 'scroll', resize);
      listen(window, 'pagehide', () => this.end(null, true));
      listen(document, 'visibilitychange', () => { if (document.hidden) this.end(null, true); });
      if (typeof ResizeObserver !== 'undefined') {
        this.observer = new ResizeObserver(resize);
        this.observer.observe(panel);
      }
      this.setStyle('right', 'auto');
      this.setStyle('bottom', 'auto');
      this.resize();
    }

    bounds() {
      const viewport = window.visualViewport;
      const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight;
      return {
        left: (viewport?.offsetLeft ?? 0) + 8,
        top: (viewport?.offsetTop ?? 0) + 8,
        x: Math.max(0, width - this.panel.offsetWidth - 16),
        y: Math.max(0, height - this.panel.offsetHeight - 16),
        scaleX: Math.max(1, width - 16), scaleY: Math.max(1, height - 16),
      };
    }

    coordinates(bounds = this.bounds()) {
      return {
        left: this.position.x === null ? bounds.left + bounds.x / 2 : bounds.left + Math.min(bounds.x, bounds.scaleX * this.position.x),
        top: this.position.y === null ? bounds.top + bounds.y / 2 : bounds.top + Math.min(bounds.y, bounds.scaleY * this.position.y),
      };
    }

    setStyle(prop, value) {
      if (this.panel.style[prop] !== value) this.panel.style[prop] = value;
    }

    resize() {
      this.setStyle('maxWidth', `${Math.max(0, (window.visualViewport?.width ?? window.innerWidth) - 16)}px`);
      this.setStyle('maxHeight', `${Math.max(0, (window.visualViewport?.height ?? window.innerHeight) - 16)}px`);
      const bounds = this.bounds();
      if (this.drag) {
        this.drag.bounds = bounds;
        this.drag.left = clamp(this.drag.left, bounds.left, bounds.left + bounds.x);
        this.drag.top = clamp(this.drag.top, bounds.top, bounds.top + bounds.y);
        this.paintDrag();
      } else this.place(bounds);
    }

    place(bounds = this.bounds()) {
      const point = this.coordinates(bounds);
      this.setStyle('left', `${point.left}px`);
      this.setStyle('top', `${point.top}px`);
    }

    setPosition(position) {
      const x = normalizeCoord(position?.x), y = normalizeCoord(position?.y);
      if (this.drag || (this.position.x === x && this.position.y === y)) return;
      this.position = { x, y };
      this.place();
    }

    placeAt(left, top, bounds = this.bounds()) {
      // Coordinates use the viewport, so changing status text or folding the
      // settings does not shift an interior header. A value of 1 anchors an edge.
      if (bounds.x) this.position.x = left >= bounds.left + bounds.x - 1 ? 1 : clamp((left - bounds.left) / bounds.scaleX);
      if (bounds.y) this.position.y = top >= bounds.top + bounds.y - 1 ? 1 : clamp((top - bounds.top) / bounds.scaleY);
      this.place(bounds);
    }

    start(event) {
      if (event.button !== 0 || this.drag) return;
      event.preventDefault();
      this.onDragStart?.();
      this.handle.focus({ preventScroll: true });
      const bounds = this.bounds();
      const point = this.coordinates(bounds);
      this.place(bounds);
      this.drag = {
        id: event.pointerId, clientX: event.clientX, clientY: event.clientY,
        left: point.left, top: point.top, origin: point, bounds, moved: false, frame: null,
      };
      this.panel.style.willChange = 'transform';
      this.shield = document.createElement('div');
      Object.assign(this.shield.style, { position: 'fixed', inset: '0', zIndex: '799', cursor: 'grabbing', touchAction: 'none' });
      this.shield.setAttribute('aria-hidden', 'true');
      document.body.appendChild(this.shield);
      this.handle.style.cursor = 'grabbing';
      try { this.handle.setPointerCapture(event.pointerId); } catch { this.end(null, true); }
    }

    track(event) {
      const drag = this.drag, bounds = drag.bounds;
      const dx = event.clientX - drag.clientX, dy = event.clientY - drag.clientY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      drag.left = clamp(drag.left + dx, bounds.left, bounds.left + bounds.x);
      drag.top = clamp(drag.top + dy, bounds.top, bounds.top + bounds.y);
      drag.clientX = event.clientX;
      drag.clientY = event.clientY;
    }

    paintDrag() {
      const { left, top, origin } = this.drag;
      this.panel.style.transform = `translate3d(${left - origin.left}px, ${top - origin.top}px, 0)`;
    }

    move(event) {
      const drag = this.drag;
      if (!drag || event.pointerId !== drag.id) return;
      this.track(event);
      if (drag.moved && drag.frame === null) drag.frame = requestAnimationFrame(() => {
        drag.frame = null;
        this.paintDrag();
      });
    }

    end(event, cancelled = false) {
      if (!this.drag || (event && event.pointerId !== undefined && event.pointerId !== this.drag.id)) return;
      const drag = this.drag;
      if (!cancelled && event) this.track(event);
      if (drag.frame !== null) cancelAnimationFrame(drag.frame);
      this.drag = null;
      this.panel.style.transform = '';
      this.panel.style.willChange = '';
      this.shield?.remove();
      this.shield = null;
      this.handle.style.cursor = 'grab';
      try { this.handle.releasePointerCapture(drag.id); } catch {}
      if (!cancelled && drag.moved) {
        this.placeAt(drag.left, drag.top, drag.bounds);
        this.lastDragMovedAt = Date.now();
        this.onCommit({ x: this.position.x, y: this.position.y });
      } else this.place(drag.bounds);
    }

    resetPosition(event) {
      if (event.button !== 0 || this.drag || Date.now() - (this.lastDragMovedAt ?? 0) < 500) return;
      this.position = { x: null, y: null };
      this.place();
      this.onCommit({ x: null, y: null });
    }

    key(event) {
      if (event.key === 'Escape' && this.drag) { event.preventDefault(); this.end(null, true); return; }
      const delta = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
      if (!delta || this.drag) return;
      event.preventDefault();
      const bounds = this.bounds(), point = this.coordinates(bounds), step = event.shiftKey ? 40 : 10;
      this.placeAt(point.left + delta[0] * step, point.top + delta[1] * step, bounds);
      this.onCommit({ x: this.position.x, y: this.position.y });
    }

    dispose() {
      this.end(null, true);
      this.observer?.disconnect();
      this.listeners.forEach(remove => remove());
    }
  }

  const STYLE_MARKER = '/* yomikui-floating-controls */';
  const CSS = `
    #yomikui-root{--yf-bluegray:#2c3e52;--yf-lavender:#45364f;--yf-sage:#2f453b;--yf-gray:#3a3b45}
    #yomikui-root[data-theme="dim"]{--yf-bluegray:#30475b;--yf-lavender:#453c56;--yf-sage:#344d46;--yf-gray:#3a424b}
    #yomikui-root[data-theme="light"]{--yf-bluegray:#e5eef8;--yf-lavender:#eee5f7;--yf-sage:#e1f0e8;--yf-gray:#e9eaef}
    .yomikui-floating-panel{position:fixed;left:50%;top:50%;z-index:800;width:246px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 16px);overflow:auto;border:1px solid color-mix(in oklab,var(--popover-foreground) 14%,transparent);border-radius:var(--radius);--yf-panel-background:color-mix(in oklab,var(--yf-surface-base) var(--yf-surface-opacity,100%),transparent);--yf-control-background:color-mix(in oklab,var(--popover-foreground) 7%,transparent);--yf-control-border:color-mix(in oklab,var(--popover-foreground) 10%,transparent);--yf-control-hover:color-mix(in oklab,var(--popover-foreground) 13%,transparent);--yf-control-active:color-mix(in oklab,var(--popover-foreground) 19%,transparent);--yf-muted-foreground:color-mix(in oklab,var(--popover-foreground) 68%,var(--yf-surface-base));background:var(--yf-panel-background);color:var(--popover-foreground);box-shadow:0 10px 28px rgba(0,0,0,.28),0 2px 6px rgba(0,0,0,.16),inset 0 1px 0 color-mix(in oklab,var(--popover-foreground) 9%,transparent);font-size:12px;line-height:1.35}
    .yomikui-floating-panel[data-translucent]{backdrop-filter:blur(12px) saturate(1.15)}
    .yomikui-floating-panel *{box-sizing:border-box}
    .yomikui-floating-panel svg{flex-shrink:0}
    .yomikui-floating-panel .yf-header{display:flex;align-items:center;gap:2px;position:sticky;top:0;z-index:1;padding:5px 6px;border-bottom:1px solid color-mix(in oklab,var(--popover-foreground) 8%,transparent);background:color-mix(in oklab,var(--popover-foreground) 3%,transparent)}
    .yomikui-floating-panel button{display:flex;align-items:center;justify-content:center;gap:4px;min-width:0;min-height:24px;padding:3px 6px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;white-space:nowrap;cursor:pointer;touch-action:manipulation;transition:background-color .14s,border-color .14s,color .14s,box-shadow .14s}
    .yomikui-floating-panel button:not(:disabled):hover{background:var(--yf-control-hover);color:var(--popover-foreground)}
    .yomikui-floating-panel button:not(:disabled):active{background:var(--yf-control-active)}
    .yomikui-floating-panel button:disabled{opacity:.4;cursor:default}
    .yomikui-floating-panel button:focus-visible,.yomikui-floating-panel select:focus-visible,.yomikui-floating-panel input:focus-visible{outline:2px solid var(--ring);outline-offset:-2px}
    .yomikui-floating-panel .yf-handle{flex:1;justify-content:flex-start;gap:5px;min-height:22px;padding:2px 4px;border-radius:5px;color:var(--yf-muted-foreground);cursor:grab;touch-action:none;user-select:none}
    .yomikui-floating-panel .yf-title{flex-shrink:0;font-size:11px;font-weight:600;letter-spacing:.02em;color:var(--popover-foreground)}
    .yomikui-floating-panel .yf-settings-toggle,.yomikui-floating-panel .yf-minimize{width:24px;height:24px;min-height:24px;padding:0;border-radius:6px;color:var(--yf-muted-foreground)}
    .yomikui-floating-panel .yf-settings-toggle[aria-expanded="true"]{background:var(--yf-control-hover);color:var(--popover-foreground)}
    .yomikui-floating-panel .yf-body{padding:7px 8px 8px}
    .yomikui-floating-panel [hidden]{display:none!important}
    .yomikui-floating-panel .yf-choice-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px}
    .yomikui-floating-panel .yf-selection-mode{display:inline-flex;gap:2px;padding:2px;border:1px solid var(--yf-control-border);border-radius:7px;background:var(--yf-control-background)}
    .yomikui-floating-panel .yf-selection-mode button{min-height:21px;padding:2px 7px;border-radius:5px;font-size:11px;font-weight:500;color:var(--yf-muted-foreground)}
    .yomikui-floating-panel .yf-selection-mode button[aria-pressed="true"]{background:color-mix(in oklab,var(--popover-foreground) 16%,transparent);color:var(--popover-foreground);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.12)}
    .yomikui-floating-panel .yf-selection-mode button[aria-pressed="true"]:not(:disabled):hover{background:color-mix(in oklab,var(--popover-foreground) 21%,transparent);color:var(--popover-foreground)}
    .yomikui-floating-panel :is(.yf-hide-empty,.yf-smooth-wheel){display:inline-flex;align-items:center;gap:4px;min-height:24px;font-size:11px;color:var(--yf-muted-foreground);white-space:nowrap;cursor:pointer;user-select:none}
    .yomikui-floating-panel :is(.yf-hide-empty,.yf-smooth-wheel) input{width:12px;height:12px;margin:0;accent-color:var(--primary);cursor:pointer}
    .yomikui-floating-panel .yf-targets{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px}
    .yomikui-floating-panel .yf-targets:not(:has(button:not([hidden]))){display:none}
    .yomikui-floating-panel .yf-target{justify-content:flex-start;gap:4px;min-height:26px;padding:3px 7px;border:1px solid var(--yf-control-border);border-radius:6px;background:var(--yf-control-background);font-size:11.5px;line-height:1.25}
    .yomikui-floating-panel .yf-target:not(:disabled):hover{border-color:color-mix(in oklab,var(--popover-foreground) 18%,transparent)}
    .yomikui-floating-panel .yf-target[aria-pressed="true"]{background:color-mix(in oklab,var(--popover-foreground) 92%,var(--yf-surface-base));border-color:transparent;color:var(--yf-surface-base);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.16)}
    .yomikui-floating-panel .yf-target[aria-pressed="true"]:not(:disabled):hover{background:var(--popover-foreground);border-color:transparent;color:var(--yf-surface-base)}
    .yomikui-floating-panel .yf-mark{display:inline-flex;align-items:center;justify-content:center;width:10px;flex-shrink:0;font-size:10px;line-height:1}
    .yomikui-floating-panel .yf-mark:empty::before{content:'';width:4px;height:4px;border-radius:50%;background:currentColor;opacity:.28}
    .yomikui-floating-panel .yf-target-label{overflow:hidden;text-overflow:ellipsis}
    .yomikui-floating-panel .yf-count{margin-left:auto;padding-left:2px;flex-shrink:0;font-size:10.5px;opacity:.72;font-variant-numeric:tabular-nums}
    .yomikui-floating-panel .yf-target[aria-pressed="true"] .yf-count{opacity:.82}
    .yomikui-floating-panel .yf-fields{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;margin-top:7px;padding-top:7px;border-top:1px solid color-mix(in oklab,var(--popover-foreground) 9%,transparent)}
    .yomikui-floating-panel label{position:relative;min-width:0}
    .yomikui-floating-panel .yf-sr-only{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    .yomikui-floating-panel select{appearance:none;width:100%;min-width:0;height:26px;padding:0 22px 0 8px;border:1px solid var(--yf-control-border);border-radius:6px;background:var(--yf-control-background);color:var(--popover-foreground);font:inherit;font-size:11px;text-overflow:ellipsis;cursor:pointer;transition:border-color .14s,background-color .14s}
    .yomikui-floating-panel select:not(:disabled):hover{border-color:color-mix(in oklab,var(--popover-foreground) 22%,transparent);background:var(--yf-control-hover)}
    .yomikui-floating-panel select:disabled{opacity:.5;cursor:default}
    .yomikui-floating-panel option{background:var(--popover);color:var(--popover-foreground)}
    .yomikui-floating-panel label>svg,.yomikui-floating-panel .yf-color-select>svg{position:absolute;right:7px;top:50%;width:12px;height:12px;transform:translateY(-50%);color:var(--yf-muted-foreground);pointer-events:none}
    .yomikui-floating-panel .yf-setting{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--yf-muted-foreground)}
    .yomikui-floating-panel .yf-setting>span:first-child{min-width:3.5em}
    .yomikui-floating-panel .yf-color-select{position:relative;flex:1;min-width:0}
    .yomikui-floating-panel .yf-transparency{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--yf-muted-foreground)}
    .yomikui-floating-panel .yf-transparency>span:first-child{min-width:3.5em}
    .yomikui-floating-panel .yf-transparency input{appearance:none;flex:1;min-width:0;height:18px;padding:0;background:transparent;cursor:pointer}
    .yomikui-floating-panel .yf-transparency input::-webkit-slider-runnable-track{height:4px;border-radius:999px;background:color-mix(in oklab,var(--popover-foreground) 18%,transparent)}
    .yomikui-floating-panel .yf-transparency input::-webkit-slider-thumb{appearance:none;width:12px;height:12px;margin-top:-4px;border:1.5px solid var(--yf-surface-base);border-radius:50%;background:var(--popover-foreground);box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform .12s}
    .yomikui-floating-panel .yf-transparency input:hover::-webkit-slider-thumb{transform:scale(1.12)}
    .yomikui-floating-panel .yf-transparency-value{width:3.5ch;text-align:right;font-variant-numeric:tabular-nums}
    .yomikui-floating-panel .yf-actions{display:flex;gap:5px;margin-top:6px}
    .yomikui-floating-panel .yf-actions button{min-height:29px;padding:4px 10px;border-radius:7px;font-size:12px;gap:5px}
    .yomikui-floating-panel .yf-top{flex:0 0 auto;background:var(--yf-control-background);border:1px solid var(--yf-control-border);font-weight:500}
    .yomikui-floating-panel .yf-top:not(:disabled):hover{border-color:color-mix(in oklab,var(--popover-foreground) 18%,transparent)}
    .yomikui-floating-panel .yf-refresh{flex:1;background:var(--primary);color:var(--primary-foreground);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.18),inset 0 1px 0 rgba(255,255,255,.15)}
    .yomikui-floating-panel .yf-refresh:not(:disabled):hover{background:color-mix(in oklab,var(--primary) 88%,black);color:var(--primary-foreground)}
    .yomikui-floating-panel .yf-refresh:not(:disabled):active{background:color-mix(in oklab,var(--primary) 78%,black)}
    .yomikui-floating-panel .yf-refresh:focus-visible{outline-color:var(--primary-foreground)}
    .yomikui-floating-panel .yf-refresh[aria-busy="true"]{background:color-mix(in oklab,var(--destructive) 84%,var(--yf-surface-base));color:var(--destructive-foreground,#fff)}
    .yomikui-floating-panel .yf-refresh[aria-busy="true"]:not(:disabled):hover{background:var(--destructive);color:var(--destructive-foreground,#fff)}
    .yomikui-floating-panel .yf-refresh[aria-busy="true"] svg{animation:yomikui-floating-spin 1s linear infinite}
    @keyframes yomikui-floating-spin{to{transform:rotate(360deg)}}
    @media(pointer:coarse){.yomikui-floating-panel button,.yomikui-floating-panel .yf-target,.yomikui-floating-panel .yf-selection-mode button,.yomikui-floating-panel :is(.yf-hide-empty,.yf-smooth-wheel),.yomikui-floating-panel .yf-actions button{min-height:44px}.yomikui-floating-panel .yf-settings-toggle,.yomikui-floating-panel .yf-minimize{width:44px;height:44px;min-height:44px}.yomikui-floating-panel select{height:44px;font-size:16px}.yomikui-floating-panel .yf-transparency input{height:28px}}
    @media(prefers-reduced-motion:reduce){.yomikui-floating-panel button,.yomikui-floating-panel select,.yomikui-floating-panel .yf-transparency input::-webkit-slider-thumb{transition:none}.yomikui-floating-panel .yf-refresh[aria-busy="true"] svg{animation:none}}
  `.replaceAll('.yomikui-floating-panel', '#yomikui-root .yomikui-floating-panel') + `
    #yomikui-root[data-theme="light"] .yomikui-floating-panel{box-shadow:0 8px 24px rgba(15,23,42,.14),0 1px 3px rgba(15,23,42,.08),inset 0 1px 0 rgba(255,255,255,.65)}
    #yomikui-root .yf-dock-btn{position:relative;color:var(--muted-foreground)}
    #yomikui-root .yf-dock-btn:hover{background-color:var(--sidebar-accent);color:var(--foreground)}
    #yomikui-root .yf-dock-btn[aria-pressed="true"]{background-color:color-mix(in oklab,var(--primary) 16%,transparent);color:var(--foreground)}
    #yomikui-root .yf-dock-btn[aria-pressed="true"]:hover{background-color:color-mix(in oklab,var(--primary) 24%,var(--sidebar-accent,transparent))}
    #yomikui-root .yf-dock-dot{position:absolute;top:6px;right:6px;width:8px;height:8px;border-radius:50%;box-shadow:0 0 0 2px var(--sidebar);pointer-events:none}
    #yomikui-root .yf-dock-dot[data-tone="running"]{background:var(--primary);animation:yomikui-dock-pulse 1.2s ease-in-out infinite}
    #yomikui-root .yf-dock-dot[data-tone="success"]{background:var(--chart-2)}
    #yomikui-root .yf-dock-dot[data-tone="warning"]{background:oklch(0.75 0.15 85)}
    #yomikui-root .yf-dock-dot[data-tone="muted"]{background:var(--muted-foreground)}
    @keyframes yomikui-dock-pulse{50%{opacity:.35}}
    @media(prefers-reduced-motion:reduce){#yomikui-root .yf-dock-dot[data-tone="running"]{animation:none}}
  `;

  function installStyles() {
    // The dashboard removes every other stylesheet on head mutations. Extend
    // its protected sheet instead of rendering a separate React <style> node.
    // The root prefix also takes precedence over the dashboard's margin reset.
    const style = document.getElementById('yomikui-styles');
    if (!style) return false;
    if (!style.textContent.includes(STYLE_MARKER)) {
      style.appendChild(document.createTextNode(`\n${STYLE_MARKER}\n${CSS}`));
    }
    return true;
  }

  const ICONS = Object.freeze({
    top: 'M5 3h14M12 21V7m-6 6 6-6 6 6', down: 'm6 9 6 6 6-6',
    grip: 'M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01',
    refresh: 'M20 7v5h-5M4 17v-5h5M6.1 7a7 7 0 0 1 11.5-2L20 8M4 16l2.4 3A7 7 0 0 0 17.9 17',
    settings: 'M10 2h4l1 3 2 1 3-1 2 4-2 2v2l2 2-2 4-3-1-2 1-1 3h-4l-1-3-2-1-3 1-2-4 2-2v-2L2 9l2-4 3 1 2-1z M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8',
    minimize: 'M6 12h12',
    dock: 'M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4',
  });
  const panelIcon = (jsx, name, size = 13) => jsx.jsx('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.85,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    children: jsx.jsx('path', { d: ICONS[name] }),
  });

  // Rendered inside the dashboard sidebar. Button and tooltip parts come from
  // the dashboard so the entry matches the neighbouring sidebar buttons.
  function SidebarButton({ React, jsx, Button = 'button', Tooltip, TooltipTrigger, TooltipContent }) {
    const [state, setState] = React.useState(dock.get);
    const buttonRef = React.useRef(null);
    React.useEffect(() => {
      installStyles();
      setState(dock.get());
      return dock.subscribe(setState);
    }, []);
    React.useEffect(() => dock.registerFocus(() => buttonRef.current?.focus({ preventScroll: true })), []);
    if (!state.available) return null;
    const action = state.minimized ? '閲覧・更新パネルを表示' : '閲覧・更新パネルを最小化';
    const status = state.phase === 'running' ? '更新中' : state.feedback ? `更新: ${state.feedback}` : '';
    const tone = state.phase === 'running' ? 'running' : FEEDBACK[state.feedback] ?? null;
    const label = status ? `${action}（${status}）` : action;
    const button = jsx.jsxs(Button, {
      ref: buttonRef, type: 'button', variant: 'ghost', size: 'default', className: 'yf-dock-btn h-10 w-10 rounded-xl',
      'aria-pressed': !state.minimized, 'aria-label': label, 'data-yf-minimized': state.minimized ? 'true' : 'false',
      ...(Tooltip ? {} : { title: label }),
      onClick: () => dock.toggle(),
      children: [panelIcon(jsx, 'dock', 20), tone && jsx.jsx('span', { className: 'yf-dock-dot', 'data-tone': tone, 'aria-hidden': true })],
    });
    if (!Tooltip || !TooltipTrigger || !TooltipContent) return button;
    return jsx.jsxs(Tooltip, { children: [
      jsx.jsx(TooltipTrigger, { asChild: true, children: button }),
      jsx.jsx(TooltipContent, { side: 'right', children: label }),
    ] });
  }

  function Panel({ React, jsx, columns, view, reading, refreshText, refreshDetails, canRefresh, hidden, onRefresh, onCancelRefresh, onNavigate, onWheel, onCancelWheel, workspaceId = 'default', kinds = {}, highTweetLoadIds, onVisibleChange }) {
    const [prefs, setPrefs] = React.useState(preferences);
    const [selection, setSelection] = React.useState(() => ({ workspaceId, value: selectionPreferences(), ready: false }));
    const [visible, setVisible] = React.useState(() => new Set());
    const [lastAction, setLastAction] = React.useState('reading');
    const [settingsOpen, setSettingsOpen] = React.useState(false);
    // Rendering waits for saved preferences so a minimized panel never flashes open.
    const [loaded, setLoaded] = React.useState(false);
    const prefsRef = React.useRef(prefs), dirty = React.useRef(false);
    const panelRef = React.useRef(null), handleRef = React.useRef(null), positionRef = React.useRef(null);
    const wheelRef = React.useRef(null);
    const countsRef = React.useRef(null);
    const updateVisibleRef = React.useRef(null);
    const prevColumnsRef = React.useRef(columns);
    const available = canRefresh || columns.some(readable);
    const activeWorkspaceKey = workspaceKey(workspaceId);
    const minimized = prefs.minimized[activeWorkspaceKey] === true;
    const shown = !hidden && available && loaded && !minimized;
    const targetReady = selection.workspaceId === workspaceId && selection.ready;
    const target = targetReady ? selectedGroups(selection.value) : [];
    const isCooldownPhase = view.phase === 'cooldown' || view.phase === 'cancelled';
    const dockFeedback = isCooldownPhase ? refreshFeedback(view) : null;
    const useLayoutEffect = React.useLayoutEffect ?? React.useEffect;
    const updatePrefs = React.useCallback(patch => {
      dirty.current = true;
      const next = preferences({ ...prefsRef.current, ...patch });
      prefsRef.current = next;
      setPrefs(next);
      savePreferences(next);
    }, []);
    const setMinimized = React.useCallback(value => {
      if (value) onCancelWheel?.();
      updatePrefs({
        minimized: { ...prefsRef.current.minimized, [workspaceKey(workspaceId)]: value === true },
      });
    }, [workspaceId, onCancelWheel, updatePrefs]);
    React.useEffect(() => {
      let mounted = true;
      loadPreferences().then(value => {
        if (!mounted) return;
        if (!dirty.current) { prefsRef.current = value; setPrefs(value); }
        setLoaded(true);
      });
      return () => { mounted = false; };
    }, []);
    React.useEffect(() => dock.connect(setMinimized), [setMinimized]);
    React.useEffect(() => () => dock.publish({ available: false }), []);
    React.useEffect(() => {
      dock.publish({ available: available && loaded, minimized, phase: view.phase, feedback: dockFeedback });
    }, [available, loaded, minimized, view.phase, dockFeedback]);
    useLayoutEffect(() => {
      if (!shown || !panelRef.current || !handleRef.current) return;
      installStyles();
      const position = new PanelPosition({ panel: panelRef.current, handle: handleRef.current, position: prefsRef.current, onCommit: updatePrefs, onDragStart: onCancelWheel });
      const disposeWheel = installWheel(panelRef.current, action => wheelRef.current?.(action) === true);
      positionRef.current = position;
      return () => { disposeWheel(); position.dispose(); positionRef.current = null; };
    }, [shown, updatePrefs, onCancelWheel]);
    useLayoutEffect(() => { positionRef.current?.setPosition(prefs); }, [prefs.x, prefs.y]);
    React.useEffect(() => {
      let mounted = true;
      loadTarget(workspaceId).then(value => {
        if (mounted) { setSelection({ workspaceId, value, ready: true }); setLastAction('selection'); }
      });
      return () => { mounted = false; };
    }, [workspaceId]);
    React.useEffect(() => {
      // A minimized panel shows no counts and accepts no wheel input, so it
      // does not follow the rack. Restoring runs one immediate update.
      if (!shown) { updateVisibleRef.current = null; return; }
      let scheduled = null;
      const update = () => {
        scheduled = null;
        const ids = visibleColumnIds();
        onVisibleChange?.(ids);
        setVisible(previous => previous.size === ids.size && [...previous].every(id => ids.has(id)) ? previous : ids);
      };
      const schedule = () => { if (scheduled === null) scheduled = requestAnimationFrame(update); };
      updateVisibleRef.current = update;
      const rack = document.querySelector('.rd-rack');
      update();
      rack?.addEventListener('scroll', schedule, { passive: true });
      window.addEventListener('resize', schedule);
      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
      if (rack) observer?.observe(rack);
      return () => {
        updateVisibleRef.current = null;
        rack?.removeEventListener('scroll', schedule);
        window.removeEventListener('resize', schedule);
        observer?.disconnect();
        if (scheduled !== null) cancelAnimationFrame(scheduled);
      };
    }, [shown, onVisibleChange]);
    React.useEffect(() => {
      if (prevColumnsRef.current === columns) return;
      prevColumnsRef.current = columns;
      if (shown) updateVisibleRef.current?.();
    }, [shown, columns]);
    if (!shown) return null;
    const busy = view.phase === 'running';
    const visibleColumns = columns.filter(column => readable(column) && visible.has(column.id));
    const currentCounts = countVisibleGroups(visibleColumns, kinds);
    // A reloading frame briefly reports an unknown kind. Keep the controls
    // stationary during the operation; execution still uses live contexts.
    if ((!busy && !reading.busy) || countsRef.current?.workspaceId !== workspaceId) countsRef.current = { workspaceId, counts: currentCounts };
    const displayCounts = countsRef.current.counts;
    const selectedColumns = targetReady ? visibleColumns.filter(column => matchesTarget(column, target, kinds)) : [];
    const refreshTargets = summarizeRefreshTargets(selectedColumns, kinds, highTweetLoadIds);
    const hasReload = refreshTargets.some(item => item.reloadCount > 0);
    const hasUpdate = refreshTargets.some(item => item.updateCount > 0);
    const refreshPlan = formatRefreshPlan(refreshTargets);
    const selected = !targetReady ? '読み込み中' : target.map(kind => GROUPS[kind]).join('・') || '対象未選択';
    const selectionVisible = selectedColumns.length > 0;
    wheelRef.current = action => targetReady && selectionVisible && !busy && !positionRef.current?.drag &&
      onWheel?.({ target, ...action, smoothWheel: prefsRef.current.smoothWheel }) === true;
    const selectTarget = patch => {
      if (!targetReady || busy || reading.busy) return;
      onCancelWheel?.();
      const value = selectionPreferences({ ...selection.value, ...patch });
      setSelection({ workspaceId, value, ready: true });
      setLastAction('selection');
      saveTarget(workspaceId, value);
    };
    const icon = name => panelIcon(jsx, name);
    const details = lastAction === 'reading' ? formatReadingDetails(reading.results) : '';
    const showRefresh = busy || (lastAction === 'refresh' && !reading.busy);
    const noSelection = targetReady && !selectionVisible && !busy;
    const statusText = !targetReady ? '対象を読み込み中' : noSelection ? '画面内に閲覧対象の列がありません' : showRefresh ? refreshText : lastAction === 'reading' || reading.busy ? reading.message : '';
    const actionLabel = hasReload ? (hasUpdate ? '再読込あり' : '再読み込み') : '更新';
    const actionDescription = hasReload
      ? (hasUpdate ? '選択中の列を更新（一部は再読み込み）' : '選択中の列を再読み込み')
      : '選択中の列を更新';
    const refreshLabel = busy ? onCancelRefresh ? '中止' : '更新中' : lastAction === 'refresh' && isCooldownPhase ? dockFeedback : actionLabel;
    return jsx.jsxs('section', {
      ref: panelRef, className: 'yomikui-floating-panel', 'data-yomikui-home-refresh': '', 'aria-label': '閲覧・更新パネル', title: 'パネル上のホイール操作で選択中の列をスクロール',
      translate: 'no', lang: 'ja', 'data-translucent': prefs.transparency > 0 || undefined,
      style: { '--yf-surface-base': prefs.color === 'theme' ? 'var(--popover)' : `var(--yf-${prefs.color})`, '--yf-surface-opacity': `${100 - prefs.transparency}%` },
      children: [
        jsx.jsxs('div', { className: 'yf-header', children: [
          jsx.jsxs('button', { ref: handleRef, type: 'button', className: 'yf-handle', title: 'ドラッグして移動（矢印キーでも移動）', 'aria-label': '閲覧・更新パネルを移動。矢印キーでも移動できます', children: [
            icon('grip'), jsx.jsx('span', { className: 'yf-title', children: '閲覧・更新' }),
          ] }),
          jsx.jsx('button', { type: 'button', className: 'yf-settings-toggle', 'aria-label': 'パネル設定', 'aria-expanded': settingsOpen, 'aria-controls': 'yomikui-reading-settings', onClick: () => setSettingsOpen(!settingsOpen), children: icon('settings') }),
          jsx.jsx('button', { type: 'button', className: 'yf-minimize', 'aria-label': '閲覧・更新パネルを最小化', title: '最小化（サイドバーのボタンで再表示）', onClick: () => { setMinimized(true); dock.focus(); }, children: icon('minimize') }),
        ] }),
        jsx.jsxs('div', { className: 'yf-body', children: [
          jsx.jsxs('div', { className: 'yf-choice-row', children: [
            jsx.jsx('div', { className: 'yf-selection-mode', role: 'group', 'aria-label': '対象の選択方式', children:
              [['single', '切り替え'], ['multiple', '複数選択']].map(([mode, title]) => jsx.jsx('button', {
                type: 'button', 'aria-pressed': targetReady && selection.value.selectionMode === mode, disabled: !targetReady || busy || reading.busy,
                onClick: () => selectTarget({ selectionMode: mode, ...(mode === 'multiple' && !selection.value.multipleReady ? { multiple: [selection.value.single], multipleReady: true } : {}) }), children: title,
              }, mode)),
            }),
            jsx.jsxs('label', { className: 'yf-hide-empty', children: [
              jsx.jsx('input', { type: 'checkbox', checked: prefs.hideEmpty, onChange: event => updatePrefs({ hideEmpty: event.currentTarget.checked }) }), '0列を隠す',
            ] }),
          ] }),
          jsx.jsx('div', { className: 'yf-targets', role: 'group', 'aria-label': '操作する列の表示内容', children: Object.entries(GROUPS).map(([kind, title]) => {
            const count = displayCounts[kind];
            const pressed = target.includes(kind);
            return jsx.jsxs('button', {
              type: 'button', className: 'yf-target', 'data-target': kind, 'aria-pressed': pressed, hidden: prefs.hideEmpty && count === 0,
              disabled: !targetReady || busy || reading.busy || (count === 0 && !(selection.value.selectionMode === 'multiple' && pressed)),
              title: `${title}・画面内${count}列`,
              onClick: () => selectTarget(selection.value.selectionMode === 'multiple' ? { multiple: pressed ? target.filter(group => group !== kind) : [...target, kind] } : { single: kind }),
              children: [
                jsx.jsx('span', { className: 'yf-mark', 'aria-hidden': true, children: pressed ? '✓' : '' }),
                jsx.jsx('span', { className: 'yf-target-label', children: title }),
                jsx.jsx('span', { className: 'yf-count', children: `${count}列` }),
              ],
            }, kind);
          }) }),
          jsx.jsxs('div', { className: 'yf-actions', role: 'group', 'aria-label': `${selected}への操作`, children: [
            jsx.jsxs('button', {
              type: 'button', className: 'yf-top', disabled: busy || reading.busy || !selectionVisible,
              'aria-label': '先頭へ', title: `一覧の先頭へ戻る${details ? '\n' + details : ''}`,
              onClick: () => { setLastAction('reading'); onNavigate({ target, mode: 'top' }); }, children: [icon('top'), '先頭'],
            }),
            canRefresh && jsx.jsxs('button', {
              type: 'button', className: 'yf-refresh', translate: 'no',
              disabled: busy ? !onCancelRefresh : reading.busy || !targetReady || !refreshTargets.length || isCooldownPhase,
              'aria-label': busy ? '更新を中止する' : actionDescription, 'aria-busy': busy,
              title: busy ? `${refreshText}。クリックで中止` : `${isCooldownPhase ? '次の更新まで少しお待ちください。' : ''}${lastAction === 'refresh' && refreshDetails ? refreshDetails + '\n' : ''}${refreshPlan ? `先頭へ戻してから順番に処理します。${refreshPlan}` : '選択範囲内に更新対象の列がありません'}`,
              onClick: () => { if (busy) onCancelRefresh?.(); else { setLastAction('refresh'); onRefresh({ target }); } },
              children: [icon('refresh'), refreshLabel],
            }),
          ] }),
          jsx.jsx('div', { id: 'yomikui-home-refresh-status', className: 'yf-sr-only', role: 'status', 'aria-live': 'polite', children: statusText }),
          jsx.jsxs('div', { id: 'yomikui-reading-settings', className: 'yf-fields', hidden: !settingsOpen, children: [
            jsx.jsxs('label', { className: 'yf-setting', htmlFor: 'yomikui-panel-color', children: [
              jsx.jsx('span', { children: '背景色' }), jsx.jsxs('span', { className: 'yf-color-select', children: [
                jsx.jsx('select', { id: 'yomikui-panel-color', 'aria-label': '背景色', value: prefs.color, onChange: event => updatePrefs({ color: event.currentTarget.value }), children: Object.entries(COLORS).map(([value, title]) => jsx.jsx('option', { value, children: title }, value)) }), icon('down'),
              ] }),
            ] }),
            jsx.jsxs('label', { className: 'yf-transparency', htmlFor: 'yomikui-panel-transparency', title: '背景の透明度（0%で不透明）', children: [
              jsx.jsx('span', { children: '透明度' }),
              jsx.jsx('input', { id: 'yomikui-panel-transparency', type: 'range', min: 0, max: 80, step: 5, value: prefs.transparency, 'aria-label': '背景の透明度', 'aria-valuetext': `${prefs.transparency}%`, onChange: event => updatePrefs({ transparency: Number(event.currentTarget.value) }) }),
              jsx.jsx('span', { className: 'yf-transparency-value', 'aria-hidden': true, children: `${prefs.transparency}%` }),
            ] }),
            jsx.jsxs('label', { className: 'yf-smooth-wheel', htmlFor: 'yomikui-panel-smooth-wheel', children: [
              jsx.jsx('input', {
                id: 'yomikui-panel-smooth-wheel', type: 'checkbox', checked: prefs.smoothWheel,
                onChange: event => {
                  onCancelWheel?.();
                  updatePrefs({ smoothWheel: event.currentTarget.checked });
                },
              }), 'ホイールで滑らかにスクロール',
            ] }),
          ] }),
        ] }),
      ],
    });
  }

  globalThis.YomikuiFloatingControls = Object.freeze({ ReadingController, PanelPosition, Panel, SidebarButton, dock, installWheel, visibleColumnIds, preferences, selectionPreferences, loadPreferences, savePreferences, loadTarget, saveTarget, matchesTarget, readingSummary, installStyles });
})();
