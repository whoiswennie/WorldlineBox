import { useState, type CSSProperties } from 'react';
import { useT } from '../i18n';
import { PROFILE_LABELS } from '../theme/appearance-fields';
import { DSH_BACKGROUND_MEDIA, isAnimatedTheme } from '../theme/dsh-background-media';
import { BackgroundSettings, ThemeAccentPicker, ThemeModePicker } from '../theme/ThemeAppearanceControls';
import { useOptionalTheme } from '../theme/ThemeProvider';
import { THEME_PROFILE_PRESETS, type ThemeProfileId } from '../theme/theme-profiles';
import { BotIcon } from './BotIcon';
import './computer-apps.css';

function useBoxBackground():CSSProperties {
  const settings=useOptionalTheme();
  const profile=settings?.themeProfile.preset;
  const bg=settings?.backgroundPreferences;
  const poster=profile && isAnimatedTheme(profile) ? DSH_BACKGROUND_MEDIA[profile].poster : undefined;
  const image=bg?.enabled && (bg.imageDataUrl || poster);
  const mode=image && bg?.imageDataUrl ? bg.mode : 'cover';
  if (!image) return {backgroundColor:'var(--ui-surface-pane)'};
  return {backgroundImage:'url("'+image+'")',
    backgroundRepeat:mode==='tile'?'repeat':'no-repeat', backgroundSize:mode==='fill'?'100% 100%':mode==='tile'?'auto':'cover'};
}

export function ComputerAppearance({zh,background=false}:{zh:boolean;background?:boolean}) {
  const theme=useOptionalTheme();
  const t=useT();
  const wallpaper=useBoxBackground();
  const [showBackground,setBackground]=useState(background);
  if (!theme) return null;
  const {themeProfile,resolved,activeUserTheme,userThemes,setThemeProfile,selectUserTheme}=theme;
  const name=activeUserTheme?.name || t(PROFILE_LABELS[themeProfile.preset]);
  return <div className="pc-appearance" data-wallpaper={showBackground}>
    <div className="pc-look-preview">
      <div className="pc-look-shell" style={wallpaper}>
        <div><BotIcon name="box"/><BotIcon name="apps"/><BotIcon name="world"/></div>
        <div><strong>WorldlineBox</strong><i/><i/><i/></div>
      </div>
      <div className="pc-look-current"><small>{zh?'世界线盒子 · 软件全局外观':'WorldlineBox · App appearance'}</small>
        <strong>{name}</strong><ThemeModePicker/></div>
    </div>
    <div className="pc-look-options">
      <nav>
        <button type="button" aria-pressed={!showBackground} onClick={()=>setBackground(false)}>{zh?'主题':'Themes'}</button>
        <button type="button" aria-pressed={showBackground} onClick={()=>setBackground(true)}>{zh?'壁纸':'Wallpaper'}</button>
      </nav>
      {showBackground ? <BackgroundSettings/> : <>
        <ThemeAccentPicker/>
        <div className="pc-presets">
          {[...(Object.keys(PROFILE_LABELS) as ThemeProfileId[]).map(key=>({id:key,base:key,title:t(PROFILE_LABELS[key]),
            selected:!activeUserTheme && themeProfile.preset===key,choose:()=>setThemeProfile(key)})),
            ...userThemes.themes.map(item=>({id:item.id,base:item.base,title:item.name,
              selected:item.id===activeUserTheme?.id,choose:()=>selectUserTheme(item.id)}))].map(item=>{
              const tokens=THEME_PROFILE_PRESETS[item.base].tokens[resolved];
              const poster=isAnimatedTheme(item.base) && DSH_BACKGROUND_MEDIA[item.base].poster;
              return <button type="button" data-profile={item.id} key={item.id} aria-pressed={item.selected} onClick={item.choose}>
                <span style={{background:poster ? 'center / cover url("'+poster+'")' : tokens['--ui-surface-canvas']}}>
                  {!poster && <><i style={{background:tokens['--ui-surface-pane']}}/>
                    <b style={{background:tokens['--ui-action-accent']}}/></>}
                  {item.selected && <BotIcon name="check"/>}
                </span>
                <strong>{item.title}</strong>
              </button>;
            })}
        </div>
      </>}
    </div>
  </div>;
}
