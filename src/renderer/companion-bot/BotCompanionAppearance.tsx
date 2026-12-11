import { useState } from 'react';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { useCallAppearance } from './use-call-appearance';
import type { BotCallPreferences } from './call-preferences';

export function BotCompanionAppearance({ companion, api, locale, active = true, onMeet }: { companion: BotCompanion; api?: WorldlineBoxBotApi; locale: 'zh-CN' | 'en'; active?: boolean; onMeet?(): void }) {
  const zh = locale === 'zh-CN', [error, setError] = useState('');
  const { preferences, update: save } = useCallAppearance(companion.id, api, active);
  const update = async (value: Partial<BotCallPreferences>) => {
    setError(await save(value) ? '' : zh ? '会面偏好保存失败，请重试。' : 'Could not save meeting preferences.');
  };
  return <section className="bot-settings-scroll bot-settings-appearance">
    <header className="bot-settings-section-heading"><h3>{zh ? '会面形象' : 'Meeting appearance'}</h3><p>{zh ? '会面偏好按伙伴保存在本设备，调整后立即生效。' : 'Meeting preferences are saved on this device for this companion and apply immediately.'}</p></header>
    <div className="bot-settings-profile-card"><BotAvatar companion={companion} large /><div><strong>{companion.name}</strong></div>{onMeet && <button type="button" onClick={onMeet}><BotIcon name="phone" />{zh ? '进入会面' : 'Open meeting'}</button>}</div>
    <div className="bot-settings-card"><h4>{zh ? '场景' : 'Scene'}</h4><label className="bot-settings-field">{zh ? '默认背景场景' : 'Default background'}<select value={preferences.scene.startsWith('data:') ? 'custom' : preferences.scene} onChange={event => update({ scene: event.target.value })}>
      <option value="evening">{zh ? '暮色书房' : 'Evening studio'}</option><option value="plain">{zh ? '静谧留白' : 'Quiet space'}</option>{preferences.scene.startsWith('data:') && <option value="custom" disabled>{zh ? '会面中选择的图片' : 'Image selected in a meeting'}</option>}
    </select></label><p>{zh ? '自选背景图片、取景、表情与姿态可在会面的“场景与互动”中调整。' : 'Choose a background image, framing, expressions and poses from Scene & interactions during a meeting.'}</p></div>
    <div className="bot-settings-card"><h4>{zh ? '形象互动' : 'Character interaction'}</h4>{[
      ['gazeEnabled', zh ? '视线跟随鼠标' : 'Follow pointer', zh ? '让动态形象的目光跟随屏幕上的鼠标位置。' : 'Let the character follow the pointer across the screen.'],
      ['idleEnabled', zh ? '自然待机动作' : 'Idle motion', zh ? '启用动态形象的自然待机表现。' : 'Enable the character’s idle animation.'],
    ].map(([field, label, hint]) => <label className="bot-settings-toggle" key={field}><span><strong>{label}</strong><small>{hint}</small></span><input type="checkbox" aria-label={label} checked={preferences[field as 'gazeEnabled' | 'idleEnabled']} onChange={event => update({ [field!]: event.target.checked })} /></label>)}<p>{zh ? '动态互动适用于配有 Live2D 模型的伙伴。' : 'Dynamic interaction applies to companions with a Live2D model.'}</p></div>
    {error && <p role="alert" className="bot-error">{error}</p>}
  </section>;
}
