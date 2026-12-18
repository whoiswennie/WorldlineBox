import { useId, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type {
  BotCompanion,
  BotConversation,
  BotRequest,
  BotResponse,
  BotSnapshot,
} from '../../shared/companion-bot';
import { contactGroupName, type BotContactGroup } from '../../shared/companion-relationships';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';
import { ContextMenuItem, ContextMenuSection, LocalContextMenu } from '../context-menu';
import { isImeKeyboardEvent } from '../ime-safe-dismiss';
import { useDialogFocusTrap } from '../use-dialog-focus-trap';
import { BotPersonLabel } from './BotCompanionSource';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { BotPeerAvatar } from './BotPeerAvatar';
import { PendingCount } from './BotPendingActions';
import { BotPresenceText } from './BotPresence';
import './bot-directory.css';

type MenuAnchor = { anchor: HTMLElement; x: number; y: number };
export type DirectoryMenu = MenuAnchor & { id: string };
export type ContactGroupEdit =
  { action: 'create'; person?: BotCompanion } | { action: 'rename' | 'delete'; group: BotContactGroup };
export type ContactGroupRequest = Extract<BotRequest, { type: `contacts.${string}` }>;
const normalize = (v: string) => v.normalize('NFKC').trim().toLocaleLowerCase();
const ungrouped = (zh: boolean) => (zh ? '未分组' : 'Ungrouped');
function below(anchor: HTMLElement): MenuAnchor {
  const rect = anchor.getBoundingClientRect();
  return { anchor, x: rect.left, y: rect.bottom + 4 };
}
function contextHandlers(open?: (target: MenuAnchor) => void) {
  if (!open) return {};
  return {
    onContextMenu(event: MouseEvent<HTMLButtonElement>) {
      event.preventDefault();
      event.stopPropagation();
      open(
        event.clientX || event.clientY
          ? { anchor: event.currentTarget, x: event.clientX, y: event.clientY }
          : below(event.currentTarget),
      );
    },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        open(below(event.currentTarget));
      }
    },
  };
}

export function BotDirectoryAdd({
  zh,
  create,
}: {
  zh: boolean;
  create(kind: 'companion' | 'group' | 'folder'): void;
}) {
  const [anchor, setAnchor] = useState<MenuAnchor>();
  const label = zh ? '添加' : 'Add';
  return (
    <>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(event) => setAnchor(anchor ? undefined : below(event.currentTarget))}
      >
        <BotIcon name="plus" />
      </button>
      {anchor && (
        <LocalContextMenu
          label={label}
          position={anchor}
          anchor={anchor.anchor}
          onClose={() => setAnchor(undefined)}
        >
          <ContextMenuItem
            icon={<BotIcon name="profile" />}
            label={zh ? '新伙伴' : 'New companion'}
            onAction={() => create('companion')}
          />
          <ContextMenuItem
            icon={<BotIcon name="users" />}
            label={zh ? '新群聊' : 'New group chat'}
            onAction={() => create('group')}
          />
          <ContextMenuItem
            icon={<BotIcon name="folder" />}
            label={zh ? '新建分组' : 'New contact group'}
            onAction={() => create('folder')}
          />
        </LocalContextMenu>
      )}
    </>
  );
}

export function ContactGroupDialog({
  edit,
  groups,
  zh,
  save,
  close,
}: {
  edit: ContactGroupEdit;
  groups: readonly BotContactGroup[];
  zh: boolean;
  save(input: ContactGroupRequest): Promise<BotResponse>;
  close(): void;
}) {
  useDialogFocusTrap(true, 'directory-group');
  const [name, setName] = useState(edit.action === 'rename' ? edit.group.name : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const removing = edit.action === 'delete';
  const title = removing
    ? zh
      ? '删除分组'
      : 'Delete contact group'
    : edit.action === 'rename'
      ? zh
        ? '重命名分组'
        : 'Rename contact group'
      : zh
        ? '新建分组'
        : 'New contact group';
  const submit = async () => {
    if (busy) return;
    const value = name.trim();
    if (!removing) {
      if (!contactGroupName.safeParse(value).success) {
        setError(
          zh
            ? '请输入 1–24 个字符的名称，避开「未分组」、Ungrouped 和不可见字符。'
            : 'Use 1–24 visible characters. “Ungrouped” and “未分组” are reserved.',
        );
        return;
      }
      if (
        groups.some(
          (g) => normalize(g.name) === normalize(value) && (edit.action === 'create' || g.id !== edit.group.id),
        )
      ) {
        setError(zh ? '已有同名分组，请换个名字。' : 'A group with this name already exists.');
        return;
      }
    }
    setBusy(true);
    const result = await save(
      edit.action === 'create'
        ? { type: 'contacts.create', name: value, ...(edit.person && { companionId: edit.person.id }) }
        : edit.action === 'rename'
          ? { type: 'contacts.rename', id: edit.group.id, name: value }
          : { type: 'contacts.delete', id: edit.group.id },
    );
    if (result.ok) close();
    else {
      setBusy(false);
      setError(result.error || (zh ? '未能保存分组，请重试。' : 'Could not save your group. Try again.'));
    }
  };
  return (
    <div
      className="bot-history-backdrop"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target && !busy) close();
      }}
    >
      <form
        className="bot-identity-dialog bot-directory-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !isImeKeyboardEvent(event.nativeEvent)) {
            event.stopPropagation();
            if (!busy) close();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2>{title}</h2>
        {removing ? (
          <p>
            {zh
              ? `删除「${edit.group.name}」后，组内伙伴将移回「未分组」。聊天、记忆和伙伴自己的关系判断都会保留。`
              : `Companions in “${edit.group.name}” will move to Ungrouped. Chats, memories and their own relationships will be kept.`}
          </p>
        ) : (
          <>
            <label>
              {zh ? '分组名称' : 'Group name'}
              <input
                data-dialog-initial-focus="true"
                required
                maxLength={24}
                value={name}
                disabled={busy}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => {
                  setName(event.target.value);
                  setError('');
                }}
              />
            </label>
            <p>
              {edit.action === 'create' &&
                edit.person &&
                (zh
                  ? `新建后会将「${edit.person.name}」移入这个分组。`
                  : `${edit.person.name} will move to this group. `)}
              {zh
                ? '伙伴能看到自己所在的分组名。分组不会改变伙伴自己的关系判断。'
                : 'Each companion can see their own group name. Their view of the relationship stays independent.'}
            </p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div>
          <button type="button" disabled={busy} data-dialog-initial-focus={removing} onClick={close}>
            {zh ? '取消' : 'Cancel'}
          </button>
          <button
            type="submit"
            className={removing ? 'is-danger' : undefined}
            disabled={
              busy || (!removing && !name.trim()) || (edit.action === 'rename' && name.trim() === edit.group.name)
            }
          >
            {removing ? (zh ? '删除分组' : 'Delete group') : zh ? '保存' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ContactMoveMenu({
  menu,
  person,
  zh,
  groups,
  move,
  create,
  close,
}: {
  menu: DirectoryMenu;
  person: BotCompanion;
  zh: boolean;
  groups: readonly BotContactGroup[];
  move(groupId: string | null): void;
  create(): void;
  close(): void;
}) {
  const current = groups.find((g) => g.companionIds.includes(person.id))?.id ?? null;
  const choice = (id: string | null, name: string) => (
    <ContextMenuItem
      key={id ?? 'ungrouped'}
      label={name}
      disabled={current === id}
      icon={<BotIcon name={current === id ? 'check' : 'folder'} />}
      onAction={() => move(id)}
    />
  );
  return (
    <LocalContextMenu
      label={zh ? '移动到分组' : 'Move to group'}
      anchor={menu.anchor}
      position={menu}
      onClose={close}
    >
      <ContextMenuSection
        label={zh ? '伙伴可见自己所在的组名' : 'Each companion sees their group name'}
        labelCase="preserve"
      >
        {groups.map((group) => choice(group.id, group.name))}
        {choice(null, ungrouped(zh))}
      </ContextMenuSection>
      <ContextMenuSection>
        <ContextMenuItem
          icon={<BotIcon name="plus" />}
          label={zh ? '新建分组' : 'New contact group'}
          onAction={create}
        />
      </ContextMenuSection>
    </LocalContextMenu>
  );
}

const pageSize = 40;

function DirectorySection<T>({
  label,
  items,
  zh,
  query,
  children,
  empty,
  action,
  openMenu,
  collapsed,
}: {
  label: string;
  items: T[];
  zh: boolean;
  query: string;
  children(item: T): ReactNode;
  empty: ReactNode;
  action?: ReactNode;
  openMenu?(menu: MenuAnchor): void;
  collapsed?: boolean;
}) {
  const [folded, setFolded] = useState<boolean>();
  const [paging, setPaging] = useState({ query: '', index: 0 });
  const pages = Math.ceil(items.length / pageSize);
  const page = Math.min(query === paging.query ? paging.index : 0, Math.max(0, pages - 1));
  const expanded = !!query || !(folded ?? collapsed ?? !items.length);
  const id = useId();
  const header = (
    <>
      <span title={label}>{label}</span>
      <small>{items.length}</small>
    </>
  );
  return (
    <section className="bot-directory-section" aria-label={label}>
      <div className="bot-directory-line">
        {query ? (
          <div className="bot-directory-title">{header}</div>
        ) : (
          <button
            className="bot-directory-title"
            type="button"
            aria-expanded={expanded}
            aria-controls={id}
            {...contextHandlers(openMenu)}
            onClick={() => setFolded(expanded)}
          >
            <BotIcon name={expanded ? 'chevron-down' : 'chevron-right'} />
            {header}
          </button>
        )}
        {action}
      </div>
      <div hidden={!expanded} id={id}>
        {expanded &&
          (items.length ? (
            items.slice(page * pageSize, (page + 1) * pageSize).map(children)
          ) : (
            <p className="bot-directory-empty">{empty}</p>
          ))}
        {expanded && pages > 1 && (
          <nav className="bot-sidebar-pagination" aria-label={label}>
            <button
              type="button"
              disabled={!page}
              onClick={() => setPaging({ query, index: page - 1 })}
              aria-label={zh ? '上一页' : 'Previous page'}
            >
              ‹
            </button>
            <small>
              {page + 1} / {pages}
            </small>
            <button
              type="button"
              disabled={page + 1 >= pages}
              onClick={() => setPaging({ query, index: page + 1 })}
              aria-label={zh ? '下一页' : 'Next page'}
            >
              ›
            </button>
          </nav>
        )}
      </div>
    </section>
  );
}

interface DirectoryProps {
  snapshot: BotSnapshot;
  locale: 'zh-CN' | 'en';
  search: string;
  pending: ReadonlyMap<string, number>;
  contactMenu?: DirectoryMenu;
  roomMenu?: DirectoryMenu;
  onContactMenu(menu: DirectoryMenu): void;
  onRoomMenu(menu: DirectoryMenu): void;
  onContact(id: string): void;
  onRoom(room: BotConversation): void;
  onManage(id: string): void;
  onEdit(edit: ContactGroupEdit): void;
  onNotify(id: string): void;
  onCreateRoom(): void;
}

export function BotDirectory({
  snapshot,
  locale,
  search,
  pending,
  contactMenu,
  roomMenu,
  onContactMenu,
  onRoomMenu,
  onContact,
  onRoom,
  onManage,
  onEdit,
  onNotify,
  onCreateRoom,
}: DirectoryProps) {
  const zh = locale === 'zh-CN';
  const query = normalize(search);
  const [menu, setMenu] = useState<DirectoryMenu>();
  const { people, groups, rooms } = useMemo(() => {
    const people = new Map(snapshot.companions.map((person) => [person.id, person]));
    const byId = new Map<string, string>();
    const groups = (snapshot.contactGroups ?? []).map((group) => {
      for (const id of group.companionIds) byId.set(id, group.id);
      return { group, name: group.name, members: [] as BotCompanion[] };
    });
    const membersByGroup = new Map(groups.map((item) => [item.group.id, item.members]));
    const unassigned: BotCompanion[] = [];
    const matches = (name: string) => normalize(name).includes(query);
    // Maintain the host's contact order even after renaming or moving a group.
    const devices = new Map<string, { group: undefined; name: string; members: BotCompanion[] }>();
    for (const person of snapshot.companions) {
      const linked = person.linked;
      if (!linked) {
        (membersByGroup.get(byId.get(person.id) ?? '') ?? unassigned).push(person);
        continue;
      }
      if (!linked.available) continue;
      const device = devices.get(linked.peer) ?? {
        group: undefined,
        name: linked.device,
        members: [] as BotCompanion[],
      };
      if (linked.agent === '@device') device.members.unshift(person);
      else device.members.push(person);
      devices.set(linked.peer, device);
    }
    const connected = (item: { members: BotCompanion[] }) => item.members[0]?.linked?.online;
    const sections = [
      ...[...devices.values()].filter(connected),
      ...groups,
      ...(unassigned.length ? [{ group: undefined, name: ungrouped(zh), members: unassigned }] : []),
      ...[...devices.values()].filter((item) => !connected(item)),
    ]
      .map((section) => ({
        ...section,
        members:
          !query || matches(section.name)
            ? section.members
            : section.members.filter((person) => matches(person.name)),
      }))
      .filter((section) => !query || section.members.length || matches(section.name));
    const rooms = snapshot.conversations.filter(
      (room) => room.kind === 'group' && !room.dissolvedAt && (!query || matches(room.title)),
    );
    return { people, groups: sections, rooms };
  }, [snapshot.companions, snapshot.contactGroups, snapshot.conversations, zh, query]);
  const target = menu && snapshot.contactGroups?.find((group) => group.id === menu.id);
  return (
    <div className="bot-directory">
      {(!query || rooms.length > 0) && (
        <DirectorySection
          label={zh ? '群聊' : 'Group chats'}
          items={rooms}
          zh={zh}
          query={query}
          collapsed
          empty={zh ? '还没有群聊' : 'No group chats yet'}
          action={
            <button
              className="bot-directory-action"
              type="button"
              aria-label={zh ? '新群聊' : 'New group chat'}
              title={zh ? '新群聊' : 'New group chat'}
              onClick={onCreateRoom}
            >
              <BotIcon name="plus" />
            </button>
          }
        >
          {(room) => {
            const manage = zh ? `管理群聊 · ${room.title}` : `Manage group · ${room.title}`;
            return (
              <div key={room.id} className="bot-directory-room">
                <button
                  type="button"
                  className="bot-contact"
                  title={room.title}
                  aria-haspopup="menu"
                  aria-expanded={roomMenu?.id === room.id}
                  {...contextHandlers((menu) => onRoomMenu({ ...menu, id: room.id }))}
                  onClick={() => onRoom(room)}
                >
                  <BotPeerAvatar
                    companions={room.memberIds.flatMap((id) => people.get(id) ?? [])}
                    presence={snapshot.presence}
                    locale={locale}
                  />
                  <span>
                    <strong>{room.title}</strong>
                    <small>
                      {zh ? `${room.memberIds.length} 位成员` : `${room.memberIds.length} members`}
                      {room.archived && (zh ? ' · 已归档' : ' · Archived')}
                    </small>
                  </span>
                </button>
                <button
                  className="bot-directory-action"
                  type="button"
                  title={manage}
                  aria-label={manage}
                  onClick={() => onManage(room.id)}
                >
                  <BotIcon name="settings" />
                </button>
              </div>
            );
          }}
        </DirectorySection>
      )}
      {groups.map(({ group, name, members }) => {
        const deviceInfo = members[0]?.linked;
        const label = zh ? `管理分组 · ${name}` : `Manage contact group · ${name}`;
        const openMenu = group ? (anchor: MenuAnchor) => setMenu({ ...anchor, id: group.id }) : undefined;
        return (
          <DirectorySection
            key={group?.id ?? deviceInfo?.peer ?? 'ungrouped'}
            collapsed={deviceInfo ? !deviceInfo.online : undefined}
            label={name}
            items={members}
            zh={zh}
            query={query}
            openMenu={openMenu}
            empty={
              group
                ? zh
                  ? '右键伙伴，选择「移动到分组」'
                  : 'Right-click a companion and choose Move to group.'
                : zh
                  ? '所有伙伴都已分组'
                  : 'All companions have a group.'
            }
            action={
              deviceInfo ? (
                <small className="bot-directory-link" data-online={deviceInfo.online}>
                  {deviceInfo.paused
                    ? zh
                      ? '已暂停'
                      : 'Paused'
                    : deviceInfo.online
                      ? zh
                        ? '在线'
                        : 'Online'
                      : zh
                        ? '离线'
                        : 'Offline'}
                </small>
              ) : (
                group && (
                  <button
                    className="bot-directory-action"
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={menu?.id === group.id}
                    title={label}
                    aria-label={label}
                    onClick={(event) => openMenu?.(below(event.currentTarget))}
                  >
                    <BotIcon name="more" />
                  </button>
                )
              )
            }
          >
            {(item) => {
              const linked = item.linked;
              if (linked) {
                const device = linked.agent === '@device';
                return (
                  <div key={item.id} className="bot-contact-row">
                    <button
                      type="button"
                      className="bot-contact"
                      onClick={() => onContact(item.id)}
                      title={item.name}
                    >
                      <BotAvatar companion={item} locale={locale} />
                      <span>
                        {device ? <strong>{zh ? '消息与文件' : 'Messages and files'}</strong> : <BotPersonLabel person={item} />}
                        <small>
                          {device
                            ? linked.phone
                              ? zh
                                ? '手机'
                                : 'Phone'
                              : zh
                                ? '电脑'
                                : 'Computer'
                            : (item.profile?.summary ??
                              builtinBotCompanion(linked.agent)?.summary ??
                              linked.device)}
                        </small>
                      </span>
                    </button>
                  </div>
                );
              }
              const count = pending.get(item.id) ?? 0;
              const presence = snapshot.presence?.[item.id];
              const options = zh ? `伙伴操作 · ${item.name}` : `Actions · ${item.name}`;
              const showMenu = (anchor: MenuAnchor) => onContactMenu({ ...anchor, id: item.id });
              return (
                <div key={item.id} className="bot-contact-row">
                  <button
                    type="button"
                    className="bot-contact"
                    aria-haspopup="menu"
                    aria-expanded={contactMenu?.id === item.id}
                    {...contextHandlers(showMenu)}
                    onClick={() => onContact(item.id)}
                  >
                    <BotAvatar companion={item} presence={presence} locale={locale} />
                    <span>
                      <BotPersonLabel person={item} />
                      {(item.enabled === false || presence) && (
                        <small className="bot-contact-status">
                          <BotPresenceText presence={presence} locale={locale} enabled={item.enabled} />
                        </small>
                      )}
                      <small>
                        {builtinBotCompanion(item.id)?.summary ??
                          item.profile?.summary ??
                          item.persona.slice(0, 42)}
                      </small>
                    </span>
                  </button>
                  {count > 0 && (
                    <button
                      className="bot-contact-notifications"
                      type="button"
                      aria-label={zh ? `查看${item.name}的通知` : `Notifications for ${item.name}`}
                      title={zh ? '查看通知' : 'View notifications'}
                      onClick={() => onNotify(item.id)}
                    >
                      <PendingCount count={count} zh={zh} />
                    </button>
                  )}
                  <button
                    className="bot-directory-action"
                    type="button"
                    title={options}
                    aria-label={options}
                    aria-haspopup="menu"
                    aria-expanded={contactMenu?.id === item.id}
                    onClick={(event) => showMenu(below(event.currentTarget))}
                  >
                    <BotIcon name="more" />
                  </button>
                </div>
              );
            }}
          </DirectorySection>
        );
      })}
      {!groups.length && !rooms.length && (
        <p className="bot-sidebar-no-results">
          {zh ? '没有匹配的伙伴、分组或群聊' : 'No matching companions or groups'}
        </p>
      )}
      {target && menu && (
        <LocalContextMenu
          position={menu}
          anchor={menu.anchor}
          label={target.name}
          onClose={() => setMenu(undefined)}
        >
          <ContextMenuItem
            icon={<BotIcon name="edit" />}
            label={zh ? '重命名分组' : 'Rename contact group'}
            onAction={() => onEdit({ action: 'rename', group: target })}
          />
          <ContextMenuItem
            danger
            label={zh ? '删除分组' : 'Delete contact group'}
            onAction={() => onEdit({ action: 'delete', group: target })}
          />
        </LocalContextMenu>
      )}
    </div>
  );
}
