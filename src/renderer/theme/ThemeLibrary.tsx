import { useRef, useState, type ReactNode } from 'react';
import {
  CUSTOM_THEME_OVERRIDE_TOKENS, parseThemeFile, THEME_FILE_MAX_BYTES, THEME_PROFILE_IDS,
  themeExample, USER_THEME_NAME_MAX, USER_THEMES_MAX, THEME_CATEGORY_LIMIT, type ThemeExtension, type ThemeProfileId,
} from '../../shared/theme-extension';
import { Icon } from '../Icons';
import { useT } from '../i18n';
import { Button, TextField } from '../ui/primitives';
import { PROFILE_LABELS } from './appearance-fields';
import { themeCatalog } from './theme-catalog';
import type { UserTheme } from './user-themes';
import { ThemeMiniDialog } from './ThemeMiniDialog';
import { useTheme } from './ThemeProvider';
import './theme-library.css';

function download(theme: ThemeExtension) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(theme, null, 2) + '\n'], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = theme.name.replace(/[\\/:*?"<>|]/gu, '_') + '.wlb-theme.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export type PickerEntry =
  | { kind: 'user'; key: string; theme: UserTheme; actions: ReactNode }
  | { kind: 'preset'; key: string; preset: ThemeProfileId };

type Dialog = { kind: 'create' | 'spec' | 'categoryCreate' }
  | { kind: 'rename' | 'delete' | 'categoryRename' | 'categoryDelete'; id: string; name: string };

export function ThemeLibrary({ children, onEdit }: {
  children(entries: PickerEntry[], view: string): ReactNode;
  onEdit(): void;
}) {
  const t = useT();
  const theme = useTheme();
  const active = theme.activeUserTheme;
  const items = theme.userThemes.themes;
  const selectedId = active?.id ?? theme.themeProfile.preset;
  const [view, setView] = useState({ selectedId, extensions: !!active, category: '', search: '' });
  const { extensions, search, category } = view;
  const catalog = themeCatalog(theme.userThemes, t, search, category);
  const entries: PickerEntry[] = extensions
    ? catalog.extensions.map(item => ({ kind: 'user', key: item.id, theme: item, actions: cardActions(item) }))
    : catalog.builtins.map(item => ({ kind: 'preset', key: item.id, preset: item.id }));
  const visible = entries.some(item => item.key === selectedId);
  const groups = catalog.categories.filter(item => item.builtin !== extensions);
  const customGroup = theme.userThemes.categories?.find(item => item.id === category);
  const clear = { selectedId, extensions, category: '', search: '' };
  if (view.selectedId !== selectedId) setView(visible ? { ...view, selectedId } : { ...clear, extensions: !!active });
  else if (category && !groups.some(item => item.id === category)) setView(clear);
  const [dialog, setDialog] = useState<Dialog>();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const full = items.length >= USER_THEMES_MAX;
  const label = active?.name || t('settings.customThemeUntitled');

  const destructive = dialog?.kind === 'delete' || dialog?.kind === 'categoryDelete';
  const categoryDialog = dialog?.kind.startsWith('category');
  const duplicate = (dialog?.kind === 'categoryCreate' || dialog?.kind === 'categoryRename')
    && groups.some(item => item.name.toLowerCase() === name.trim().toLowerCase() && (!('id' in dialog) || item.id !== dialog.id));

  function run(action: () => void) {
    setError('');
    try { action(); }
    catch { setError(t('settings.extensionSaveError')); }
  }

  function cardActions(item: UserTheme) {
    const title = item.name || t('settings.customThemeUntitled');
    return <div className="theme-library-card-actions" role="group" aria-label={title}>
      <button type="button" onClick={() => run(() => download(theme.exportExtension(item.id)))}>
        <Icon name="download" size={14} />{t('settings.extensionExport')}
      </button>
      <button type="button" className="theme-library-delete"
        onClick={() => setDialog({ kind: 'delete', id: item.id, name: title })}>
        <Icon name="trash" size={14} />{t('settings.customThemeDeleteConfirm')}
      </button>
    </div>;
  }

  async function importFile(input: File) {
    try {
      if (input.size > THEME_FILE_MAX_BYTES) throw Error();
      const extension = parseThemeFile(await input.text());
      run(() => theme.installExtension(extension, { categoryId: customGroup?.id }));
    } catch { setError(t('settings.extensionInvalid')); }
  }

  function confirm() {
    if (!dialog) return;
    setDialog(undefined);
    run(() => {
      if (dialog.kind === 'create') theme.createUserTheme(name.trim(), customGroup?.id);
      if (dialog.kind === 'rename') theme.renameUserTheme(dialog.id, name.trim());
      if (dialog.kind === 'delete') theme.deleteUserTheme(dialog.id);
      if (dialog.kind === 'spec') download(themeExample);
      if (dialog.kind === 'categoryCreate') {
        const id = theme.manageCategory({ action:'create', name });
        setView({ ...clear, category: id });
      }
      if (dialog.kind === 'categoryRename') theme.manageCategory({ action:'rename', id:dialog.id, name });
      if (dialog.kind === 'categoryDelete') {
        theme.manageCategory({ action:'delete', id:dialog.id });
        setView(clear);
      }
    });
  }

  return <section className="theme-library">
    <div className="theme-library-bar">
      <div className="theme-library-switch">
        <button type="button" aria-pressed={!extensions} onClick={() => setView({ ...clear, extensions:false })}>
          {t('settings.themeBuiltins')} <span>{THEME_PROFILE_IDS.length}</span>
        </button>
        <button type="button" aria-pressed={extensions} onClick={() => setView({ ...clear, extensions:true })}>
          {t('settings.themeExtensions')} <span>{items.length}</span>
        </button>
      </div>
      <div className="theme-library-actions">
        <button type="button" onClick={() => setDialog({ kind: 'spec' })}>{t('settings.extensionGuide')}</button>
        <button type="button" disabled={full} onClick={() => file.current?.click()}>
          <Icon name="upload" size={14} />{t('settings.extensionImport')}
        </button>
        <Button size="sm" variant="primary" iconName="plus" disabled={full} onClick={() => { setName(''); setDialog({ kind: 'create' }); }}>
          {t('settings.extensionNew')}
        </Button>
        <input type="file" hidden accept=".json,application/json" ref={file} onChange={event => {
          const input = event.target.files?.[0];
          event.target.value = '';
          if (input) void importFile(input);
        }} />
      </div>
    </div>
    <div className="theme-library-filters">
      <label className="theme-library-search">
        <Icon name="search" size={15} />
        <input type="search" aria-label={t('settings.themeSearch')} placeholder={t('settings.themeSearch')}
          maxLength={100} value={search} onChange={event => {
            const query = event.target.value;
            const found = themeCatalog(theme.userThemes, t, query, category);
            const autoSwitch = !category && !!query && (extensions
              ? !found.extensions.length && !!found.builtins.length : !found.builtins.length && !!found.extensions.length);
            setView({ ...view, search:query, extensions:autoSwitch ? !extensions : extensions });
          }} />
      </label>
      <select aria-label={t('settings.themeCategory')} value={category}
        onChange={event => setView({ ...view, category:event.target.value })}>
        <option value="">{t('settings.themeAllCategories')}</option>
        {groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {extensions && <div className="theme-library-actions">
        <button type="button" disabled={(theme.userThemes.categories?.length ?? 0) >= THEME_CATEGORY_LIMIT}
          onClick={() => { setName(''); setDialog({ kind:'categoryCreate' }); }}>
          <Icon name="plus" size={14} />{t('settings.themeCategoryCreate')}
        </button>
        {customGroup && <>
          <button type="button" aria-label={t('settings.themeCategoryRename')} title={t('settings.themeCategoryRename')}
            onClick={() => { setName(customGroup.name); setDialog({ kind:'categoryRename', ...customGroup }); }}>
            <Icon name="edit" size={14} />
          </button>
          <button type="button" className="theme-library-delete" aria-label={t('settings.themeCategoryDelete')} title={t('settings.themeCategoryDelete')}
            onClick={() => setDialog({ kind:'categoryDelete', ...customGroup })}><Icon name="trash" size={14} /></button>
        </>}
      </div>}
    </div>
    {!entries.length ? <div className="theme-library-empty">
      {extensions && !items.length ? t('settings.extensionEmpty') : t('settings.themeNoResults')}
      {(search || category) && <button type="button" className="text-button" onClick={() => setView(clear)}>{t('settings.themeSearchClear')}</button>}
    </div> : children(entries, extensions ? 'extensions' : 'builtin')}
    {extensions && active && visible && <div className="theme-library-bar theme-library-selected">
      <label className="theme-library-move" title={t('settings.extensionBasedOn', { name: t(PROFILE_LABELS[active.base]) })}>
        {t('settings.themeCategoryMove')}
        <select value={active.categoryId ?? 'uncategorized'} onChange={event => {
          const id = event.target.value;
          run(() => {
            theme.manageCategory({ action:'move', themeId:active.id, id:id === 'uncategorized' ? null : id });
            setView({ ...clear, category:category ? id : '' });
          });
        }}>
          {groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <div className="theme-library-actions">
        <button type="button" onClick={onEdit}><Icon name="edit" size={14} />{t('settings.extensionEdit')}</button>
        <button type="button" onClick={() => { setName(label); setDialog({ kind: 'rename', id:active.id, name:label }); }}>
          {t('settings.extensionRename')}
        </button>
      </div>
    </div>}
    {full && <span role="status">{t('settings.extensionLimit')}</span>}
    {error && <span role="alert">{error}</span>}
    {dialog && <ThemeMiniDialog
      cancelLabel={t('settings.customThemeCancel')}
      confirmLabel={destructive ? t('settings.customThemeDeleteConfirm') : dialog.kind === 'spec'
        ? t('settings.extensionSample') : t('settings.customThemeDone')}
      confirmDisabled={!destructive && dialog.kind !== 'spec' && (!name.trim() || duplicate)}
      danger={destructive} dialogId={'theme-' + dialog.kind + '-dialog'}
      onCancel={() => setDialog(undefined)} onConfirm={confirm}
      title={dialog.kind === 'delete' ? t('settings.customThemeDeleteTitle', { name: dialog.name })
        : dialog.kind === 'categoryDelete' ? t('settings.themeCategoryConfirm', { name: dialog.name })
        : dialog.kind === 'categoryCreate' ? t('settings.themeCategoryCreate')
        : dialog.kind === 'categoryRename' ? t('settings.themeCategoryRename')
        : dialog.kind === 'spec' ? t('settings.extensionGuide')
        : dialog.kind === 'rename' ? t('settings.extensionRename') : t('settings.extensionNew')}>
      {dialog.kind === 'delete' ? <p className="theme-mini-dialog-body">{t('settings.customThemeDeleteBody')}</p>
        : dialog.kind === 'categoryDelete' ? <p className="theme-mini-dialog-body">{t('settings.themeCategoryRetain')}</p>
        : dialog.kind === 'spec' ? <div className="theme-file-guide">
          <p>{t('settings.extensionFormat')}</p>
          <pre>{JSON.stringify(themeExample, null, 2)}</pre>
          <details><summary>{t('settings.extensionBases')}</summary>
            {THEME_PROFILE_IDS.map(id => <div key={id}>{t(PROFILE_LABELS[id])} <code>{id}</code></div>)}
          </details>
          <details><summary>{t('settings.extensionColors')}</summary>
            {CUSTOM_THEME_OVERRIDE_TOKENS.map(token => <div key={token}><code>{token}</code></div>)}
          </details>
        </div> : <>
          {dialog.kind === 'create' && <p className="theme-mini-dialog-body">{t('settings.extensionCopy', {
            name: active ? label : t(PROFILE_LABELS[theme.themeProfile.preset]),
          })}</p>}
          <TextField aria-label={t(categoryDialog ? 'settings.themeCategoryName' : 'settings.customThemeName')} maxLength={categoryDialog ? 24 : USER_THEME_NAME_MAX}
            onChange={event => setName(event.target.value)} placeholder={t(categoryDialog ? 'settings.themeCategoryName' : 'settings.customThemeUntitled')} value={name} />
          {duplicate && <p role="alert">{t('settings.themeCategoryDuplicate')}</p>}
        </>}
    </ThemeMiniDialog>}
  </section>;
}
