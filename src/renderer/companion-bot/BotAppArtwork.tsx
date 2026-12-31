import { useState } from 'react';
import type { BotAppItem } from '../../shared/companion-app-workbench';
import type { BotAppId } from '../../shared/companion-apps';
import { BotIcon } from './BotIcon';

// A cover can be missing, blocked by a CDN, or still loading. The same title
// gets the same palette in the results, record sleeve and video player.
export function artTone(title: string) {
  return (title.length + Array.from(title).reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0)) % 6;
}

function Horizon({ city,variant }: { city: boolean; variant:number }) {
  return <svg viewBox="0 0 320 200" aria-hidden="true" preserveAspectRatio="xMidYMid slice" className="bot-cover-scene">
    <circle cx="200" cy="86" r="32" fill="#fffbe7" />
    <g fill="#fff" opacity=".75">
      <path d="M0 74 59 70Q61 65 73 65Q77 54 87 59C91 47 117 47 122 62Q132 61 133 66L163 68 76 72Z"/>
      <path d="M162 49 209 46Q218 39 225 41Q231 25 252 32Q271 5 286 22Q298 17 321 17V32L267 37Z" opacity=".68"/>
      <path d="m0 82 126-3-56 4Zm218-5 77-8 25 3-15 2Zm-87-35 37-4 8 1Z"/>
    </g>
    <path d="M0 112 32 103 55 106 78 98 91 102 114 90 127 92 152 104 168 103 186 110 234 95 262 95 320 68V140H0Z"
      fill="var(--far)" opacity=".65"/>
    <path d="M0 72 68 102 80 100 105 111 115 109 135 115 176 119 207 124 242 116 267 102 290 96 320 90V144H0Z"
      fill="var(--far)"/>
    <path d="M0 98 65 110 91 120 122 124 157 135H0ZM320 102 261 120 226 130 200 131 320 140Z" fill="var(--near)" opacity=".74"/>
    <path d="M0 125H320V200H0Z" fill="var(--sea)"/>
    <path d="M0 125 135 132 102 133 152 146 73 143 110 148 0 168ZM320 125 225 131 255 135 207 142 320 155Z"
      fill="var(--far)" opacity=".48"/>
    <path d="M143 128h89l-39 2Zm-31 6h136l-44 2Zm43 8h74l-49 2Zm15 5h32l-1 2Zm12 7h66l-52 2Zm-29 7h61l-41 2Zm10 9h94l-70 2Z" fill="#ffeed9"/>
    {variant===1 ? <g fill="var(--near)">
      <path d="M0 139H320V145H0zM37 125h3v75h-3zm92 0h4v75h-4zm107 0h4v75h-4zm62 0h4v75h-4z"/>
      <path stroke="var(--near)" fill="none" strokeWidth="2" d="M0 125q81-3 137 5t183-22M33 122h14m78 0h16m91 0h15m48 0h12"/>
      <path d="M45 139V125l4-4h123l13 8 6 10z"/>
      <path stroke="#fff3cb" strokeWidth="6" strokeDasharray="7 4" d="M53 129h122"/>
      <path fill="#ffc2b1" d="M45 134h140l1 2H45z"/>
      <path d="M0 200v-39l16 2 28 12 34 5 26 20zM251 200l9-19 34-12 26-25v56z"/>
    </g> : variant===2 ? <g fill="var(--near)">
      <path d="M0 186l42-14 21 2 39-15 48-4 19 4 15 5 53 20 83-11v27H0Z"/>
      <path d="M83 161l4-61h18l5 61zm-3-63h31v5H80zm5-12 11-13 12 13z"/>
      <path fill="#ffefe3" d="M86 86h20v9H86zm1 21h18l1 11H86zm-2 22h22l1 11H84z"/>
      <path fill="#fff6d1" opacity=".4" d="M102 88l218-37v33L102 94z"/>
      <path stroke="#fff" opacity=".8" fill="none" d="M260 140l6-16 3 15zm-5 3h19l-3 2h-12Z"/>
    </g> : city ? <g fill="var(--near)">
      <path d="M0 200V101H32V75H36V69H49V75H52V137H67V107H81V105H88V114H92V134H103V94H117V113H127V164H156V151H169V178H206V154H235V108H251V129H264V82H277V74H298V170H320V200Z"/>
      <path d="M39 84v49m7-49v49m63-31v19m84 60v8m53-71v39m29-58v66m8-66v25" strokeDasharray="3 5" strokeWidth="2" stroke="#fff1bd"/>
    </g> : <path d="M0 200v-54l45 9 1 6 12-2 30 13 12-2 57 21 39 3 35-7 19-11 22-1 48-28v53Z" fill="var(--near)"/>}
    <g stroke="#fff" strokeWidth="1.2" strokeLinecap="round">
      <path d="m72 53 94-43m-50 32 64-34m-12 44 14-6" opacity=".8"/>
      <path d="M125 29v8m-4-4h8M169 83v4m-2-2h4M222 54v7m-3-4h6M195 144v13m-3-6h7" />
    </g>
    <path d="M137 65q5 0 8 3 2-6 8-7m5 1q2-1 4 1 2-4 5-4" fill="none" stroke="var(--near)" strokeWidth="1.4"/>
  </svg>;
}

export function Artwork({ item, app, landscape=false }: { item: BotAppItem; app: BotAppId; landscape?:boolean }) {
  const [failed, setFailed] = useState('');
  const media = app === 'music' || app === 'video';
  return <span className="bot-app-art" data-tone={artTone(item.title)} aria-hidden="true">
    {item.cover && failed !== item.cover
      ? <img src={item.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(item.cover!)} />
      : media ? <Horizon city={app === 'video'} variant={landscape?0:((item.title.codePointAt(0)??0)+item.title.length)%3} />
        : <BotIcon name={item.assetId ? 'image' : app === 'browser' ? 'world' : app === 'box' ? 'box' : 'folder'} />}
  </span>;
}
