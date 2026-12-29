// Use the DSH workbench's session navigation so open tabs and drafts are retained.
window.__ModuleLoader__.load({
  id: '@worldlinebox/dsh-bridge',
  factory() {
    // A freshly mounted Web client initially exposes two empty, pending
    // catalogues. Only a ready snapshot can mean "no sessions".
    function showStartup(workspaces, sessions) {
      if (workspaces.getSnapshot().phase === 'ready' && sessions.getSnapshot().phase === 'ready') return;
      const status = document.createElement('div');
      status.dataset.wlbWorkbenchLoading = '';
      status.setAttribute('role', 'status');
      status.style.cssText = 'position:fixed;inset:0;z-index:1000;display:grid;place-content:center;justify-items:center;gap:16px;'
        + 'background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-secondary,CanvasText);font:14px system-ui,sans-serif';
      const spinner = document.createElement('span');
      spinner.style.cssText = 'width:20px;height:20px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2,#ddd);border-top-color:var(--dsw-alias-brand-primary,currentColor)';
      const label = document.createElement('span');
      status.append(spinner, label);
      document.body.append(status);
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        spinner.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: 800, iterations: Infinity });
      }
      const update = () => {
        const workspace = workspaces.getSnapshot();
        const pending = workspace.phase !== 'ready';
        if (workspace.state === 'error' || (!pending && sessions.getSnapshot().phase === 'ready')) { finish(); return; }
        const chinese = (document.documentElement.lang || navigator.language).startsWith('zh');
        label.textContent = pending ? (chinese ? '正在加载工作区…' : 'Loading workspaces…')
          : (chinese ? '正在加载会话…' : 'Loading sessions…');
      };
      // Never cover the native error or reconnection controls indefinitely.
      const timeout = setTimeout(finish, 10000);
      const stopWorkspace = workspaces.subscribe(update), stopSessions = sessions.subscribe(update);
      function finish() {
        clearTimeout(timeout);
        stopWorkspace();
        stopSessions();
        status.remove();
      }
      update();
      return finish;
    }
    return {
      inject: ['uiWorkspace', 'sessions', 'workspaces'],
      apply(ctx) {
        ctx.effect(() => {
          const controller = ctx.get('sessions'), sessions = controller.list;
          const finishStartup = showStartup(ctx.get('workspaces').list, sessions);
          let disposed = false, queued = false, refreshing;
          const openRequested = () => {
            const match = /^#wlb-session=(wlb-bot-[a-f0-9]{64})$/.exec(location.hash);
            if (disposed || !match || sessions.getSnapshot().phase !== 'ready') return;
            // A resident tab can receive a jump before its live catalogue has
            // observed the newly created Session. Reconcile once with the Host.
            if (!sessions.getSnapshot().byId[match[1]]) {
              if (refreshing === match[1]) return;
              refreshing = match[1];
              void controller.refresh().catch(() => {}).finally(() => {
                if (disposed || refreshing !== match[1]) return;
                refreshing = undefined;
                if (location.hash !== match[0]) return;
                if (sessions.getSnapshot().byId[match[1]]) openRequested();
                else history.replaceState(history.state, '', location.pathname + location.search);
              });
              return;
            }
            refreshing = undefined;
            history.replaceState(history.state, '', location.pathname + location.search);
            ctx.get('uiWorkspace').openSession(match[1]);
          };
          // DSH 0.4 restores the saved selection inside a list notification.
          // retain() synchronously republishes that list before restoration
          // commits. Navigate once after the outer notification has returned.
          const unsubscribe = sessions.subscribe(() => {
            if (queued || !location.hash.startsWith('#wlb-session=')) return;
            queued = true;
            queueMicrotask(() => { queued = false; openRequested(); });
          });
          // Initiate the workbench's own sign-in flow. No login URL or
          // credential is transported through the companion conversation.
          const signIn = event => {
            const service = ctx.get('accountSignIn');
            if (!service?.open || !event.cancelable) return;
            service.open();
            event.preventDefault();
          };
          window.addEventListener('worldlinebox:account-sign-in', signIn);
          window.addEventListener('hashchange', openRequested);
          openRequested();
          return () => {
            disposed = true;
            finishStartup?.();
            unsubscribe();
            window.removeEventListener('worldlinebox:account-sign-in', signIn);
            window.removeEventListener('hashchange', openRequested);
          };
        }, 'WorldlineBox: open the requested chat session');
      },
    };
  },
});
