import { createContext, useContext } from 'react';
import type { BotCompanion, BotConversation } from '../../shared/companion-bot';
import { BotIcon } from './BotIcon';
import './bot-companion-source.css';

// Linked names in stored conversations and mentions are qualified for routing.
// Read the original label from the directory, even for older messages and renamed devices.
export function companionName(person: BotCompanion | undefined, fallback?: string) {
  return person?.linked?.label ?? fallback ?? person?.name ?? '';
}

export function sameCompanion(a: BotCompanion, b: BotCompanion) {
  return a.linked?.peer === b.linked?.peer && companionName(a) === companionName(b);
}

export function conversationName(room: BotConversation, members: readonly BotCompanion[]) {
  if (room.kind === 'direct') return companionName(members[0], room.title);
  if (room.kind === 'peer' && members.length === 2 && members.some(member => member.linked)) {
    const prefix = room.title.startsWith('跨设备群聊 · ') ? '跨设备群聊 · ' : '';
    return prefix + members.map(member => companionName(member)).join(' × ');
  }
  return room.title;
}

function shortDeviceName(name: string) {
  if (/^(LAPTOP|DESKTOP)-[a-z0-9]{4,}$/iu.test(name)) return name.slice(-4);
  const chars = Array.from(name);
  return chars.length > 7 ? chars.slice(0, 2).join('') + '…' + chars.slice(-3).join('') : name;
}

export function companionSources(people: readonly BotCompanion[], zh: boolean) {
  const devices = new Map<string, string>();
  for (const { linked } of people) {
    if (linked && linked.agent !== '@device') devices.set(linked.peer, shortDeviceName(linked.device));
  }
  const local = zh ? '本机' : 'Local';
  // A shortened hostname can collide even when the original hostnames differ.
  const labels = new Set([local]);
  const duplicates = new Set<string>();
  for (const label of devices.values()) {
    if (labels.has(label)) duplicates.add(label);
    labels.add(label);
  }
  for (const [peer, label] of [...devices].sort(([a], [b]) => a.localeCompare(b))) {
    if (!duplicates.has(label)) continue;
    let n = 1;
    while (labels.has(n + '·' + label)) n++;
    const distinct = n + '·' + label;
    devices.set(peer, distinct);
    labels.add(distinct);
  }
  return { devices, local, zh };
}

export const BotCompanionSources = createContext(companionSources([], true));

export function BotSourceTag({ person, full = false }: { person?: BotCompanion; full?: boolean }) {
  const { devices, local, zh } = useContext(BotCompanionSources);
  const linked = person?.linked;
  if (!person || linked?.agent === '@device' || (!linked && !devices.size)) return null;
  const device = linked?.device ?? local;
  const label = linked && !full ? devices.get(linked.peer) ?? shortDeviceName(device) : device;
  const description = zh ? `来源：${device}` : `Source: ${device}`;
  return <span className="bot-companion-source" data-remote={!!linked} title={description} role="img" aria-label={description}>
    <BotIcon name={linked?.phone ? 'mobile' : linked ? 'laptop' : 'monitor'} /><bdi>{label}</bdi>
  </span>;
}

export function BotPersonLabel({ person, fallback }: { person?: BotCompanion; fallback?: string }) {
  const name = companionName(person, fallback);
  return <span className="bot-person-label"><strong title={name}>{name}</strong><BotSourceTag person={person} /></span>;
}

function PeerSummary({ first, second, group }: { first: BotCompanion; second: BotCompanion; group: boolean }) {
  const { devices, local, zh } = useContext(BotCompanionSources);
  const firstName = companionName(first), secondName = companionName(second);
  const sharedName = firstName === secondName;
  const source = (person: BotCompanion) => person.linked?.device ?? local;
  const label = (person: BotCompanion) => person.linked ? devices.get(person.linked.peer) ?? shortDeviceName(source(person)) : local;
  const details = [first, second].map(person => `${companionName(person)} (${source(person)})`).join(' × ');
  const title = group ? (zh ? '跨设备群聊 · ' : 'Cross-device group · ') + details : details;
  return <span className="bot-peer-summary" data-group={group} title={title} role="group" aria-label={title}>
    {group && <BotIcon name="users" />}
    <strong>
      <bdi>{firstName}</bdi>
      {!sharedName && !group && <><span>×</span><bdi>{secondName}</bdi></>}
    </strong>
    <span className="bot-companion-source bot-peer-source" data-remote="true" aria-hidden="true">
      {sharedName && <bdi data-local={!first.linked}>{label(first)}</bdi>}
      <BotIcon name="exchange" />
      {sharedName ? <bdi data-local={!second.linked}>{label(second)}</bdi> : <span className="bot-peer-more">+1</span>}
    </span>
  </span>;
}

export function BotRoomTitle({ room, members, heading }: {
  room: BotConversation; members: readonly BotCompanion[]; heading?: boolean;
}) {
  const Title = heading ? 'h2' : 'strong';
  const name = conversationName(room, members);
  if (room.kind === 'peer' && members.length === 2 && members.some(member => member.linked)) {
    const group = room.title.startsWith('跨设备群聊 · ');
    if (!heading) return <PeerSummary first={members[0]!} second={members[1]!} group={group} />;
    return <h2 className="bot-peer-names" title={name}>
      {group && <span>跨设备群聊</span>}
      <BotPersonLabel person={members[0]} /><span>×</span><BotPersonLabel person={members[1]} />
    </h2>;
  }
  if (room.kind !== 'direct') return <Title title={name}>{name}</Title>;
  return heading
    ? <div className="bot-person-label"><h2 title={name}>{name}</h2><BotSourceTag person={members[0]} /></div>
    : <BotPersonLabel person={members[0]} fallback={name} />;
}
