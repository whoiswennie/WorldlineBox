import type { BotMemoryCatalog, BotMemoryCatalogItem, BotMemoryFullNote, BotMemoryWorkspaceRequest } from '../../shared/companion-bot-memory';
import type { BotMemoryService, BotMemoryScope } from './memory-service';
import type { BotStore } from './store';
import { audienceRooms } from './experience-timeline';

type Read = Extract<BotMemoryWorkspaceRequest, { type: 'memory.note' | 'memory.catalog' }>;
type Room = ReturnType<typeof audienceRooms>[number];
type Entry = BotMemoryCatalogItem & {conversationId:string};
type Position = [string,string,string];
const encode = (tuple:string[]) => Buffer.from(JSON.stringify(tuple)).toString('base64url');
const desc = (a:string,b:string) => a>b ? -1 : a<b ? 1 : 0;
const compare = (a:Entry,b:Entry) => desc(a.createdAt,b.createdAt) || desc(a.id,b.id) || desc(a.conversationId,b.conversationId);

function position(cursor?:string): Position|undefined {
  if (!cursor) return;
  try {
    const tuple = JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));
    if (Array.isArray(tuple) && tuple.length===3 && tuple.every(k=>typeof k==='string' && k.length>0 && k.length<=160)
      && /^[a-f0-9]{64}$/u.test(tuple[1])) return tuple as Position;
  } catch { /* Reject malformed cursors before opening any ledger. */ }
  throw new Error('日记分页位置无效，请重新打开目录。');
}

// A local ledger accepts a strict (time,id) boundary. For a tie in another
// audience, include the equal ID only when that room sorts after the marker.
function ledgerCursor(room:string, marker?:Position) {
  if (!marker) return;
  const [stamp,id,lastRoom] = marker;
  if (room >= lastRoom) return encode([stamp,id]);
  const successor = (BigInt('0x'+id)+1n).toString(16).padStart(64,'0');
  return successor.length<=64 ? encode([stamp,successor]) : encode([stamp+'!',id]);
}

/** Local owner view only. Never feed the merged catalog to a model, an
 * ordinary chat, or a maintenance job. Only the original scope may mutate. */
export async function readCompanionJournal(store:BotStore, memory:Pick<BotMemoryService,'workspaceCatalog'|'workspaceNote'>,
  root:BotMemoryScope, input:Read, prepare:(scope:BotMemoryScope)=>Promise<void>) {
  const authorized = () => store.taskTransaction(sql => audienceRooms(sql,store,root));
  const rooms = authorized();
  const invalid = () => new Error('日记所属会话已变化，请刷新目录。');
  const own = rooms.find(room=>room.id===root.conversationId);
  if (root.companionId==='user' || own?.kind!=='direct' || own.domain!==root.securityDomainId) throw invalid();
  const target = input.sourceConversationId;
  const selected = target ? rooms.filter(room=>room.id===target) : rooms;
  if (!selected.length) throw invalid();
  const check = () => {
    const live = new Map(authorized().map(room=>[room.id,room]));
    if (rooms.some(room=>live.get(room.id)?.domain!==room.domain || live.get(room.id)?.kind!==room.kind)) throw invalid();
  };
  const scopeOf = (room:Room) => ({...root,conversationId:room.id,securityDomainId:room.domain});
  if (input.type==='memory.note') {
    if (!target) throw invalid();
    const scope=scopeOf(selected[0]!);
    await prepare(scope);
    check();
    const note=await memory.workspaceNote(scope,{id:input.id}) as BotMemoryFullNote;
    check();
    if (note.id!==input.id) throw invalid();
    return {...note,conversationId:target};
  }
  const limit=input.limit ?? 24, marker=position(input.cursor);
  let total=0, more=false, unavailableCount=0, liveEligibleCount=0;
  const tags = new Map<string,number>();
  const items:Entry[]=[];
  // Bound outstanding ledgers and keep only the newest page of previews in
  // memory. Scope metadata stays available even for an empty search result.
  let index=0;
  const readNext = async () => {
    while (index<selected.length) {
      const room=selected[index++]!;
      const scope=scopeOf(room);
      try {
        await prepare(scope);
        const page=await memory.workspaceCatalog(scope,{
          cursor:ledgerCursor(room.id,marker), query:input.query, tag:input.tag, limit,
        }) as BotMemoryCatalog;
        total+=page.total ?? page.items.length;
        liveEligibleCount+=page.liveEligibleCount ?? 0;
        for (const tag of page.tags) tags.set(tag.name,(tags.get(tag.name)??0)+tag.count);
        for (const row of page.items) items.push({...row,conversationId:room.id});
        items.sort(compare);
        more ||= !!page.nextCursor || items.length>limit;
        if (items.length>limit) items.length=limit;
      } catch (error) {
        if (selected.length===1) throw error;
        unavailableCount++;
      }
    }
  };
  await Promise.all(Array.from({length:Math.min(3,selected.length)},readNext));
  check();
  if (unavailableCount===selected.length) throw Error('日记目录暂时无法读取，请稍后刷新。');
  const last=items.at(-1);
  return {
    items, total, liveEligibleCount, unavailableCount,
    conversations:rooms.map(({id,title,kind})=>({id,title,kind})).sort((a,b)=>
      Number(b.id===root.conversationId)-Number(a.id===root.conversationId) || a.title.localeCompare(b.title)),
    tags:[...tags].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name)).slice(0,100),
    nextCursor:more && last ? encode([last.createdAt,last.id,last.conversationId]) : undefined,
    activity:store.memoryActivity(root),
  } satisfies BotMemoryCatalog;
}
