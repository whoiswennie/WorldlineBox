export const LIBRARY_REQUEST_CHANNEL = 'worldlinebox:library:request' as const;
/** Renderer → Main: start an OS file drag during dragstart. */
export const ASSET_NATIVE_DRAG_CHANNEL = 'worldlinebox:asset:native-drag' as const;
/** Renderer → Main: warm drag paths before dragstart, without waiting. */
export const ASSET_NATIVE_DRAG_PRIME_CHANNEL = 'worldlinebox:asset:native-drag-prime' as const;
/** Main → Renderer: ids whose validated OS drag paths are cached in Main. */
export const ASSET_NATIVE_DRAG_READINESS_CHANNEL = 'worldlinebox:asset:native-drag-readiness' as const;
export const LIBRARY_LIFECYCLE_CHANNEL = 'worldlinebox:library:lifecycle' as const;
export const ASSET_CHANGE_CHANNEL = 'worldlinebox:asset:changed' as const;
export const LIBRARY_CHANGED_CHANNEL = 'worldlinebox:library:changed' as const;
export const THUMBNAIL_CHANNEL = 'worldlinebox:thumbnail' as const;
export const PROGRESS_CHANNEL = 'worldlinebox:progress' as const;
export const AI_PROGRESS_CHANNEL = 'worldlinebox:ai:progress' as const;
export const AI_COMPLETED_CHANNEL = 'worldlinebox:ai:completed' as const;
export const AI_CLEARED_CHANNEL = 'worldlinebox:ai:cleared' as const;

export const EXTENSION_SAVE_COMPLETED_CHANNEL =
  'worldlinebox:extension:save-completed' as const;
export const ACTIVE_CONTEXT_CHANNEL = 'worldlinebox:active-context' as const;
/** Renderer → Main: effective UI locale for native dialogs (WorldlineBox-bwb). */
export const APP_LOCALE_CHANNEL = 'worldlinebox:app-locale' as const;
export const OPEN_EXTERNAL_URL_CHANNEL = 'worldlinebox:shell:open-external-url' as const;
/** Renderer → Main: inspect the latest public GitHub Release for WorldlineBox. */
export const APP_UPDATE_CHECK_CHANNEL = 'worldlinebox:app-update:check' as const;
/** Renderer → Main: download and open the verified update asset. */
export const APP_UPDATE_INSTALL_CHANNEL = 'worldlinebox:app-update:install' as const;
/** Renderer → Main: cancel an in-flight update download. */
export const APP_UPDATE_CANCEL_CHANNEL = 'worldlinebox:app-update:cancel' as const;
/** Main → Renderer: update download/install progress for the About dialog. */
export const APP_UPDATE_PROGRESS_CHANNEL = 'worldlinebox:app-update:progress' as const;
/** Renderer → Main: read launch-at-login preferences. */
export const SHORTCUT_BINDINGS_GET_CHANNEL = 'worldlinebox:shortcuts:get' as const;
export const SHORTCUT_BINDINGS_SET_CHANNEL = 'worldlinebox:shortcuts:set' as const;
export const SHORTCUT_BINDINGS_EXPORT_CHANNEL = 'worldlinebox:shortcuts:export' as const;
export const SHORTCUT_BINDINGS_IMPORT_CHANNEL = 'worldlinebox:shortcuts:import' as const;

export const STARTUP_PREFERENCES_GET_CHANNEL = 'worldlinebox:startup-preferences:get' as const;
/** Renderer → Main: persist launch-at-login preferences. */
export const STARTUP_PREFERENCES_SET_CHANNEL = 'worldlinebox:startup-preferences:set' as const;
/** Main → Renderer: script/MCP/plugin user-visible toast or blocking dialog. */
export const SHELL_NOTIFY_CHANNEL = 'worldlinebox:shell:notify' as const;
/** Main → Renderer: plugin requested revealing/opening an asset in the desktop shell. */
export const SHELL_REVEAL_ASSET_CHANNEL = 'worldlinebox:shell:reveal-asset' as const;
/** Main → Renderer: plugin requested switching to a plugin view. */
export const SHELL_OPEN_PLUGIN_VIEW_CHANNEL = 'worldlinebox:shell:open-plugin-view' as const;
/** Main → Renderer: programmatic non-blocking workspace navigation / selection control. */
export const SHELL_WORKSPACE_CONTROL_CHANNEL = 'worldlinebox:shell:workspace-control' as const;
/**
 * Main → Renderer: an automation (MCP) command finished executing with a
 * structured result (WorldlineBox-fmbr); the renderer shows the same toast as the
 * equivalent manual operation. Read-only and failed commands are not emitted.
 */
export const COMMAND_COMPLETED_CHANNEL = 'worldlinebox:command:completed' as const;
export const REVEAL_APP_LOG_CHANNEL = 'worldlinebox:shell:reveal-app-log' as const;
export const READ_APP_LOG_CHANNEL = 'worldlinebox:shell:read-app-log' as const;
export const SHOW_EDIT_CONTEXT_MENU_CHANNEL =
  'worldlinebox:shell:show-edit-context-menu' as const;
export const SHELL_SWIPE_CHANNEL = 'worldlinebox:shell:swipe' as const;
export const WINDOW_CONTROL_CHANNEL = 'worldlinebox:shell:window-control' as const;
/** Renderer → Main: begin frameless edge resize (Linux). */
export const WINDOW_EDGE_RESIZE_CHANNEL = 'worldlinebox:shell:window-edge-resize' as const;
/** Renderer → Main: setBounds fallback while dragging a resize edge. */
export const WINDOW_SET_BOUNDS_CHANNEL = 'worldlinebox:shell:window-set-bounds' as const;
/** Renderer → Main: read current window bounds (Linux edge-resize fallback). */
export const WINDOW_GET_BOUNDS_CHANNEL = 'worldlinebox:shell:window-get-bounds' as const;
/** Main → Renderer: trigger invert selection (macOS Edit menu, WorldlineBox-te8p). */
export const INVERT_SELECTION_CHANNEL = 'worldlinebox:shell:invert-selection' as const;
/** Main → Renderer: Edit Copy (⌘C) — file copy when assets selected (WorldlineBox-166q). */
export const COPY_SELECTION_CHANNEL = 'worldlinebox:shell:copy-selection' as const;
/** Main → Renderer: dispatch a native menu command through the app menu model. */
export const APPLICATION_MENU_COMMAND_CHANNEL =
  'worldlinebox:shell:application-menu-command' as const;
/** Renderer → Main: sync a native menu item's enabled state (WorldlineBox-q0b1). */
export const APPLICATION_MENU_ITEM_STATE_CHANNEL =
  'worldlinebox:shell:application-menu-item-state' as const;
/** Renderer → Main: whether linked-folder browse includes missing source files. */
export const LINKED_MISSING_VISIBILITY_CHANNEL =
  'worldlinebox:shell:linked-missing-visibility' as const;
/** Renderer → Main: fall back to Chromium text copy when no asset file copy. */
export const NATIVE_EDIT_COPY_CHANNEL = 'worldlinebox:shell:native-edit-copy' as const;
export const NATIVE_EDIT_COMMAND_CHANNEL = 'worldlinebox:shell:native-edit-command' as const;
export const CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL = 'worldlinebox:shell:clipboard-write-image-data-url' as const;
export const CLIPBOARD_WRITE_TEXT_CHANNEL = 'worldlinebox:shell:clipboard-write-text' as const;
export const WINDOW_MAXIMIZED_CHANNEL =
  'worldlinebox:shell:window-maximized' as const;
/** Main → Renderer: BrowserWindow focus state (macOS traffic lights / shell chrome). */
export const WINDOW_FOCUS_CHANNEL = 'worldlinebox:shell:window-focus' as const;
/** Renderer → Main: enable Main before-input capture for video letter keys. */
export const VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL =
  'worldlinebox:viewer:video-shortcuts-active' as const;
/** Main → Renderer: video letter shortcut (D/F/X/C) after before-input. */
export const VIEWER_VIDEO_SHORTCUT_CHANNEL =
  'worldlinebox:viewer:video-shortcut' as const;
/** Renderer → Main: viewer lifetime enables Escape forwarding from embedded frames. */
export const VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL =
  'worldlinebox:viewer:escape-handling-active' as const;
/** Main → Renderer: an embedded page did not consume its Escape key. */
export const VIEWER_ESCAPE_REQUEST_CHANNEL =
  'worldlinebox:viewer:escape-request' as const;
/** Main → Renderer: Windows F2 / Delete / Shift+Delete (WorldlineBox-g8u9). */
export const BROWSE_SHORTCUT_CHANNEL =
  'worldlinebox:shell:browse-shortcut' as const;
/** Renderer → Main: disable hidden F2/Delete accelerators in text fields. */
export const BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL =
  'worldlinebox:shell:browse-shortcut-menu-enabled' as const;
/** Renderer → Main: enable app accelerators independently of browse/viewer scope. */
export const APPLICATION_SHORTCUTS_ENABLED_CHANNEL =
  'worldlinebox:shell:application-shortcuts-enabled' as const;
/** Renderer → Main: sanitized live desktop workspace, selection, and viewer state. */
export const DESKTOP_STATE_SYNC_CHANNEL =
  'worldlinebox:shell:desktop-state-sync' as const;

/** Renderer Desktop Console → Main-owned Automation Execution/Gateway bridge. */
export const AUTOMATION_SCRIPT_OPEN_CHANNEL = 'worldlinebox:automation:script-open' as const;
export const AUTOMATION_SCRIPT_SAVE_CHANNEL = 'worldlinebox:automation:script-save' as const;
export const AUTOMATION_SCRIPT_START_CHANNEL = 'worldlinebox:automation:script-start' as const;
/** Renderer Desktop Console → Main: run an already Main-authorized execution. */
export const AUTOMATION_SCRIPT_EXECUTE_CHANNEL = 'worldlinebox:automation:script-execute' as const;
export const AUTOMATION_SCRIPT_COMMAND_CHANNEL = 'worldlinebox:automation:script-command' as const;
export const AUTOMATION_SCRIPT_COMPLETE_CHANNEL = 'worldlinebox:automation:script-complete' as const;
export const AUTOMATION_SCRIPT_CANCEL_CHANNEL = 'worldlinebox:automation:script-cancel' as const;
export const AUTOMATION_SCRIPT_HISTORY_CHANNEL = 'worldlinebox:automation:script-history' as const;
export const AUTOMATION_SCRIPT_UNDO_CHANNEL = 'worldlinebox:automation:script-undo' as const;
export const AUTOMATION_SCRIPT_RECENT_LIST_CHANNEL = 'worldlinebox:automation:script-recent-list' as const;
export const AUTOMATION_SCRIPT_RECENT_OPEN_CHANNEL = 'worldlinebox:automation:script-recent-open' as const;
/** Renderer ↔ Main: device-level embedded MCP service settings. */
export const MCP_SETTINGS_REQUEST_CHANNEL = 'worldlinebox:mcp:settings-request' as const;
export const MCP_SETTINGS_EVENT_CHANNEL = 'worldlinebox:mcp:settings-event' as const;
/** Critical confirmation child window: the preload exposes only these two calls. */
export const CRITICAL_CONFIRMATION_GET_CHANNEL = 'worldlinebox:critical-confirmation:get' as const;
export const CRITICAL_CONFIRMATION_DECIDE_CHANNEL = 'worldlinebox:critical-confirmation:decide' as const;
/** Main → renderer: show the themed in-app critical confirmation dialog. */
export const CRITICAL_CONFIRMATION_PROMPT_CHANNEL = 'worldlinebox:critical-confirmation:prompt' as const;
/** Renderer → Main: the in-app dialog's cancel/confirm decision. */
export const CRITICAL_CONFIRMATION_RESPOND_CHANNEL = 'worldlinebox:critical-confirmation:respond' as const;
/** Renderer plugin manager → Main. File paths remain Main-owned. */
export const PLUGIN_MANAGER_CHANNEL = 'worldlinebox:plugin-manager:request' as const;
/** Main → Renderer: progress and terminal state for a GitHub plugin install. */
export const PLUGIN_INSTALL_PROGRESS_CHANNEL = 'worldlinebox:plugin:install-progress' as const;
/** Main → Renderer: semantic model / runtime download progress. */
export const EMBEDDING_INSTALL_PROGRESS_CHANNEL = 'worldlinebox:embedding:install-progress' as const;
/** Main → Renderer: plugin contributions changed after install/enable/refresh. */
export const PLUGIN_CONTRIBUTIONS_CHANGED_CHANNEL =
  'worldlinebox:plugin:contributions-changed' as const;
/** Main → Renderer: active plugin input capture sessions for fan-in gating. */
export const PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL =
  'worldlinebox:plugin:input-capture-sessions' as const;
/** Renderer → Main: DOM input capture fan-in event. */
export const PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL =
  'worldlinebox:plugin:input-capture-event' as const;
/** Renderer → Main: system modal pause seam (dialogs outrank plugins). */
export const PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL =
  'worldlinebox:plugin:input-capture-system-modal' as const;

/**
 * Offscreen model-thumbnail renderer channels (slice E, WorldlineBox-hnmg).
 * Main → offscreen window: a render job (payload = model-thumbnail.render-request).
 * Offscreen window → Main: the rendered frame (payload = model-thumbnail.render-response).
 */
export const OFFSCREEN_THUMBNAIL_RENDER_CHANNEL =
  'worldlinebox:offscreen-thumbnail:render' as const;
export const OFFSCREEN_THUMBNAIL_FRAME_CHANNEL =
  'worldlinebox:offscreen-thumbnail:frame' as const;

export const WORKER_READY_MESSAGE_TYPE = 'worker.ready' as const;
export const WORKER_SHUTDOWN_MESSAGE_TYPE = 'worker.shutdown' as const;
export const WORKER_SHUTDOWN_ACK_MESSAGE_TYPE = 'worker.shutdown.ack' as const;

/** Renderer ↔ Main: global network proxy & webpage security settings. */
export const NETWORK_SETTINGS_GET_CHANNEL = 'worldlinebox:online:get' as const;
export const NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL =
  'worldlinebox:online:set-allow-any-webpage' as const;
export const NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL =
  'worldlinebox:online:add-trusted-domain' as const;
export const NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL =
  'worldlinebox:online:remove-trusted-domain' as const;
export const NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL =
  'worldlinebox:online:read-clipboard-online-link' as const;
export const NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL =
  'worldlinebox:online:resolve-online-link-preview' as const;
export const NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL =
  'worldlinebox:online:resolve-embed-frame-url' as const;

/** Multi-window lifecycle, cross-window tab tear-off/docking & asset drag coordination. */
export const WINDOW_ALWAYS_ON_TOP_CHANNEL =
  'worldlinebox:shell:window-always-on-top' as const;
export const MULTI_WINDOW_BOOTSTRAP_CHANNEL =
  'worldlinebox:multi-window:bootstrap' as const;
export const MULTI_WINDOW_ACK_BOOTSTRAP_CHANNEL =
  'worldlinebox:multi-window:ack-bootstrap' as const;
export const MULTI_WINDOW_PRIMARY_PROMOTED_CHANNEL =
  'worldlinebox:multi-window:primary-promoted' as const;
export const MULTI_WINDOW_COUNT_CHANGED_CHANNEL =
  'worldlinebox:multi-window:window-count-changed' as const;
export const MULTI_WINDOW_OPEN_NEW_CHANNEL =
  'worldlinebox:multi-window:open-new' as const;
export const MULTI_WINDOW_SYNC_LAYOUT_CHANNEL =
  'worldlinebox:multi-window:sync-layout' as const;
export const MULTI_WINDOW_SET_TITLE_CHANNEL =
  'worldlinebox:multi-window:set-title' as const;
export const MULTI_WINDOW_TAB_DRAG_UPDATE_CHANNEL =
  'worldlinebox:multi-window:tab-drag-update' as const;
export const MULTI_WINDOW_TAB_DRAG_CANCEL_CHANNEL =
  'worldlinebox:multi-window:tab-drag-cancel' as const;
export const MULTI_WINDOW_TAB_DRAG_DROP_CHANNEL =
  'worldlinebox:multi-window:tab-drag-drop' as const;
export const MULTI_WINDOW_TAB_DRAG_HOVER_CHANNEL =
  'worldlinebox:multi-window:tab-drag-hover' as const;
export const MULTI_WINDOW_TAB_DOCK_INCOMING_CHANNEL =
  'worldlinebox:multi-window:tab-dock-incoming' as const;
export const MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL =
  'worldlinebox:multi-window:asset-drag-state' as const;
export const MULTI_WINDOW_CLOSE_GUARD_STATE_CHANNEL =
  'worldlinebox:multi-window:close-guard-state' as const;
export const MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL =
  'worldlinebox:multi-window:close-requested' as const;
export const MULTI_WINDOW_CONFIRM_CLOSE_CHANNEL =
  'worldlinebox:multi-window:confirm-close' as const;
