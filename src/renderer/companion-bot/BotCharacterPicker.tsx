import { useEffect, useRef, useState } from 'react';
import type { BotCompanion } from '../../shared/companion-bot';
import { BotPersonLabel, BotSourceTag, companionName } from './BotCompanionSource';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';

export function BotCharacterPicker({
  companion,
  companions,
  zh,
  dirty,
  onChoose,
}: {
  companion: BotCompanion;
  companions: readonly BotCompanion[];
  zh: boolean;
  dirty: boolean;
  onChoose: (person: BotCompanion) => void;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(''),
    [pending, setPending] = useState<BotCompanion>();
  const container = useRef<HTMLDivElement>(null),
    search = useRef<HTMLInputElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const close = (e: PointerEvent) => {
      if (e.target instanceof Node && !container.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const choose = (person: BotCompanion) => {
    if (person.id === companion.id) {
      close();
      return;
    }
    if (dirty) {
      setPending(person);
      return;
    }
    onChoose(person);
    setOpen(false);
  };
  const entries = companions.filter((c) => c.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return (
    <div
      className="gj-picker"
      ref={container}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="gj-picker-trigger"
        aria-expanded={open}
        aria-label={zh ? '切换角色卡' : 'Switch character card'}
        onClick={() => {
          setQuery('');
          setPending(undefined);
          setOpen(!open);
        }}
      >
        <BotAvatar companion={companion} />
        <strong>
          {zh ? '角色卡' : 'Character card'} · {companionName(companion)}
        </strong>
        <BotSourceTag person={companion} />
        <BotIcon name="chevron-down" />
      </button>
      {open && (
        <div className="gj-picker-panel">
          {pending ? (
            <>
              <p>{zh ? '当前角色卡有未保存的修改。' : 'This character card has unsaved changes.'}</p>
              <button type="button" onClick={() => onChoose(pending)}>
                {zh ? '放弃修改并切换' : 'Discard and switch'}
              </button>
              <button type="button" onClick={() => setPending(undefined)}>
                {zh ? '继续编辑' : 'Keep editing'}
              </button>
            </>
          ) : (
            <>
              <input
                ref={search}
                aria-label={zh ? '查找伙伴' : 'Find companion'}
                placeholder={zh ? '查找伙伴…' : 'Find a companion…'}
                maxLength={80}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && entries.length === 1) choose(entries[0]!);
                }}
              />
              <div className="gj-picker-list">
                {entries.map((c) => (
                  <button type="button" key={c.id} aria-pressed={c.id === companion.id} onClick={() => choose(c)}>
                    <BotAvatar companion={c} />
                    <BotPersonLabel person={c} />
                    {c.id === companion.id && <BotIcon name="check" />}
                  </button>
                ))}
              </div>
              {!entries.length && <p>{zh ? '没有匹配的伙伴' : 'No matching companions'}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
