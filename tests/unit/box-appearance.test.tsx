// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { boxAppearance, type BoxAppearanceResult } from '../../src/shared/box-appearance';
import { botRequestSchema, type BotEvent, type WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { parseThemeFile, themeExample, THEME_PROFILE_IDS } from '../../src/shared/theme-extension';
import { BoxAppearanceBridge } from '../../src/renderer/theme/BoxAppearanceBridge';
import { ThemeProvider } from '../../src/renderer/theme/ThemeProvider';
import { LocaleProvider } from '../../src/renderer/i18n';
import { ElevationProvider } from '../../src/renderer/ElevationProvider';
import { FontSizeProvider } from '../../src/renderer/FontSizeProvider';
import { InspectorCardFeelProvider } from '../../src/renderer/InspectorCardFeelProvider';
import { MenuAcrylicProvider } from '../../src/renderer/MenuAcrylicProvider';
import { RadiusProvider } from '../../src/renderer/RadiusProvider';
import { THEME_COLOR_DRAFTS_KEY } from '../../src/renderer/theme/theme-color-drafts';
import { THEME_PROFILE_PRESETS } from '../../src/renderer/theme/theme-profiles';
import { addUserTheme, EMPTY_USER_THEMES } from '../../src/renderer/theme/user-themes';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  localStorage.clear();
});

function mount() {
  unmount?.();
  const root = createRoot(document.createElement('div'));
  let send!: (event: BotEvent) => void;
  let response: BoxAppearanceResult | undefined;
  let failure: string | undefined;
  const api: WorldlineBoxBotApi = {
    onEvent(listener) { send = listener; return () => {}; },
    async request(value) {
      const parsed = botRequestSchema.parse(value);
      if (parsed.type !== 'box.appearance.result') throw Error();
      failure = parsed.error;
      response = parsed.settings;
      return { ok: true };
    },
  };
  act(() => root.render(<LocaleProvider initialPreference="zh-CN"><ThemeProvider><FontSizeProvider>
    <ElevationProvider><RadiusProvider><MenuAcrylicProvider><InspectorCardFeelProvider>
      <BoxAppearanceBridge api={api} />
    </InspectorCardFeelProvider></MenuAcrylicProvider></RadiusProvider></ElevationProvider>
  </FontSizeProvider></ThemeProvider></LocaleProvider>));
  unmount = () => act(() => root.unmount());
  return (patch: unknown = {}, imageDataUrl?: string): BoxAppearanceResult => {
    response = undefined;
    act(() => send({ type: 'box-appearance', requestId:'test', patch: boxAppearance.parse(patch), imageDataUrl }));
    if (failure) throw Error(failure);
    if (!response) throw Error('Missing appearance result');
    return response;
  };
}

it('discovers the exact settings catalog and selects the real illustrated preset by short name without changing tone', () => {
  const run = mount();
  const original = run();
  expect(original.availableProfiles?.map(p => p.id)).toEqual(THEME_PROFILE_IDS);
  expect(original.accentPresets).toHaveLength(8);
  for (const profile of ['水墨丹青主题', '鲸鱼娘 · 水墨丹青', 'Whale Girl · Ink Wash', 'shuimo-danqing']) {
    expect(run({ profile })).toMatchObject({
      theme: original.theme, profile: 'shuimo-danqing', profileName:'鲸鱼娘 · 水墨丹青',
      backgroundSource: 'theme', showInMainPanel: true, soundAvailable: false,
    });
    expect(document.documentElement.dataset.animatedBackground).toBe('shuimo-danqing');
  }
  expect(() => run({ profile:'missing', theme:'light' })).toThrow('未找到');
  expect(run().theme).toBe(original.theme);
  expect(run({ profile:'水墨丹青' }).profile).toBe('shuimo-danqing');
  expect(run({ profile:'柔和' }).profile).toBe('soft');
});

it('roundtrips all non-color appearance controls through the real providers, including false and zero', () => {
  const run = mount();
  const patch = {
    profile:'whale-fantasy', theme:'dark', newUI:true, fontSize:'large', shadowSize:0, shadowIntensity:70,
    cornerRadius:0, menuAcrylic:2, inspectorCardFeel:false, backgroundMotion:false, backgroundSound:false,
    backgroundEnabled:true, skinOpacity:0.65, imageOpacity:0, backgroundMode:'tile', showInMainPanel:false, panelOpacity:0.8,
  };
  expect(run(patch)).toMatchObject(patch);
  const reloaded = mount();
  expect(reloaded()).toMatchObject(patch);
  expect(reloaded({ shadowSize:40 })).toMatchObject({ shadowSize:40, shadowIntensity:70 });
  const image = 'data:image/jpeg;base64,/9j/2Q==';
  const result = reloaded({ backgroundImage:{ workspacePath:'cover.jpg' }, panelOpacity:0.88 }, image);
  expect(result).toMatchObject({ backgroundSource:'image', panelOpacity:0.88, hasBackgroundImage:true });
  expect(JSON.stringify(result)).not.toContain('base64');
  expect(reloaded({ backgroundImage:null })).toMatchObject({ backgroundSource:'theme', hasBackgroundImage:false });
  expect(reloaded({ backgroundEnabled:false }).backgroundSource).toBe('none');
  expect(() => reloaded({ panelOpacity:0.1 })).toThrow();
  expect(() => reloaded({ colors:{ primary:'url(bad)' } })).toThrow();
});

it('keeps presets immutable and applies compound changes to the newly selected theme only', () => {
  const run = mount();
  const original = run({ profile:'vscode', theme:'light' });
  const result = run({ profile:'soft', theme:'dark', accent:'#eeccff', colors:{ primary:'#eeffaa', accentSoft:'#445566' } });
  expect(result).toMatchObject({ baseProfile:'soft', profileKind:'extension', accent:'#eeccff', hasColorDraft:false });
  expect(run({ profile:'vscode', theme:'light' }).accent).toBe(original.accent);
  expect(run({ profile:'soft' }).accent).toBe(THEME_PROFILE_PRESETS.soft.tokens.light['--ui-action-accent']);
  const { extension } = run({ userTheme:{ action:'export', id:result.profile } });
  expect(extension?.light).toEqual({ '--ui-action-accent':'#eeccff' });
  expect(extension?.dark).toMatchObject({ '--ui-content-primary':'#eeffaa','--ui-action-accent-soft':'#445566','--ui-island-select':'#445566' });
  const copy = run({ profile:result.profile, colors:{ card:'#778899' }, colorMode:'both', userTheme:{ action:'saveAs', name:'新副本' } });
  expect(copy.profile).not.toBe(result.profile);
  expect(copy.colorOverrides?.light.card).toBe('#778899');
  expect(run({ profile:result.profile }).colorOverrides?.light.card).toBeUndefined();
});

it('imports, updates, exports and deletes extensions by stable id without colliding with names or built-ins', () => {
  const run = mount();
  const json = JSON.stringify(themeExample);
  const id = run({ userTheme:{ action:'import', json } }).profile;
  const other = run({ userTheme:{ action:'import', json } }).profile;
  expect(other).not.toBe(id);
  expect(() => run({ profile:themeExample.name })).toThrow('多个');
  expect(run({ userTheme:{ action:'export', id } }).extension).toEqual(themeExample);
  expect(run({ userTheme:{ action:'rename', id, name:'海风' } }).userThemes?.[0]?.name).toBe('海风');
  const edited = { ...themeExample, name:'海风', base:'forest', dark:{ '--ui-island-card':'#123456' } };
  expect(run({ userTheme:{ action:'update', id, json:JSON.stringify(edited) } })).toMatchObject({ profile:id, baseProfile:'forest' });
  const again = mount();
  expect(again().profileName).toBe('海风');
  expect(again({ userTheme:{ action:'export', id } }).extension).toEqual(edited);
  expect(() => again({ userTheme:{ action:'delete', id:'forest' } })).toThrow();
  expect(() => again({ userTheme:{ action:'update', id, json:'{}' } })).toThrow();
  expect(again({ userTheme:{ action:'delete', id } })).toMatchObject({ profile:'forest', profileKind:'builtin' });
  expect(again().userThemes?.map(item => item.id)).toEqual([other]);
});

it('searches the shared catalog, manages only extension categories and preserves moved themes on category deletion', () => {
  const run = mount();
  const { categories, availableProfiles } = run();
  expect(availableProfiles).toHaveLength(36);
  expect(availableProfiles?.every(item => categories?.some(c => c.builtin && c.id === item.categoryId))).toBe(true);
  expect(run({search:'鲸鱼娘'}).availableProfiles?.map(p => p.id)).toEqual(['whale-fantasy','shuimo-danqing']);
  expect(run({categoryId:'editors', search:'VS Code'}).availableProfiles).toHaveLength(2);
  expect(run({search:'辉夜姬'}).availableProfiles).toHaveLength(0);
  const themeId = run({userTheme:{action:'saveAs',name:'极夜'}}).profile;
  const id = run({category:{action:'create', name:'私藏'}}).changedCategoryId;
  expect(id).toMatch(/^category-/);
  expect(() => run({ category:{action:'rename', id:'basics', name:'test'} })).toThrow();
  expect(() => run({ category:{action:'move', id, themeId:'worldlinebox'} })).toThrow();
  expect(() => run({ category:{action:'move', id:'whale', themeId} })).toThrow();
  run({ category:{action:'move', id, themeId} });
  run({ category:{action:'rename', id, name:'星夜'} });
  const again = mount();
  expect(again({search:'星夜'}).userThemes).toMatchObject([{id:themeId, categoryId:id}]);
  expect(again({categoryId:id}).userThemes).toHaveLength(1);
  again({category:{action:'delete', id}});
  expect(again({categoryId:'uncategorized'}).userThemes).toMatchObject([{id:themeId,name:'极夜'}]);
  expect(again().profile).toBe(themeId);
});

it('falls back from the retired video theme, keeping extensions and their independent colors', () => {
  const preset = 'cosmic-princess-kaguya';
  localStorage.setItem('worldlinebox.theme-profile.v3', JSON.stringify({version:3,preset,overrides:{}}));
  localStorage.setItem('worldlinebox.user-themes.v1', JSON.stringify({version:1,activeId:null,
    themes:[{id:'user-old',name:'旧版',base:preset,light:{},dark:{'--ui-action-accent':'#123456'}}]}));
  const run = mount();
  expect(run().profile).toBe('worldlinebox');
  expect(run({profile:'user-old',theme:'dark'})).toMatchObject({accent:'#123456',baseProfile:'worldlinebox',backgroundSource:'none'});
});

it('recovers previously saved preset drafts as extensions exactly once', () => {
  localStorage.setItem(THEME_COLOR_DRAFTS_KEY, JSON.stringify({version:1, drafts:{
    'preset:worldlinebox':{ customTheme:{ version:1, light:{}, dark:{} }, accentHex:'#aa1122' },
  }}));
  expect(mount()()).toMatchObject({ profileKind:'extension', accent:'#aa1122' });
  const again = mount();
  expect(again().userThemes).toHaveLength(1);
  expect(again({profile:'worldlinebox'}).accent).not.toBe('#aa1122');
});

it('rejects invalid formats and never evicts another theme to make space', () => {
  for (const invalid of [{ version:2 },{ base:'invalid' },{ id:'soft' },{ script:'code' },
    { light:{ '--ui-action-accent':'url(https://example.invalid)' } }, { dark:{ '--arbitrary':'#fff' } }]) {
    expect(() => parseThemeFile(JSON.stringify({ ...themeExample, ...invalid }))).toThrow();
  }
  expect(() => parseThemeFile(' '.repeat(65537))).toThrow();
  let state = EMPTY_USER_THEMES;
  for (let i=0; i<48; i++) state = addUserTheme(state, { ...themeExample, id:'user-' + i }).state;
  expect(() => addUserTheme(state, themeExample)).toThrow();
  expect(state.themes[0]?.id).toBe('user-0');
});
