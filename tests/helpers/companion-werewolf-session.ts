import { randomUUID } from 'node:crypto';
import type { BotService } from '../../src/main/companion-bot/service';
import { CompanionWerewolfReferee, type WerewolfRole } from './companion-werewolf-referee';

export async function checkLargeGroupAddressing(service: BotService) {
  const ids = Array.from({length:40},(_,i)=>'lobby-'+(i+1));
  const keeper = ids[36]!;
  for (const [index,id] of ids.entries()) {
    service.store.createCompanion({id,name:'报名员'+(index+1),persona:'只回复数字 37。',profile:{
      kind:'original',summary:id===keeper?'本群唯一负责核对库存、盘点仓库的伙伴。':'狼人杀活动报名员。'}});
  }
  const room=(await service.handle({type:'conversation.create',kind:'group',title:'活动报名大厅',memberIds:ids})).conversationId!;
  let turns=0;
  async function send(content:string,expected:string[]) {
    const result=await service.handle({type:'message.send',conversationId:room,content,requestId:randomUUID()});
    const replies=(result.replyMessageIds ?? []).map(id=>service.store.getMessage(id)!);
    if (!result.ok || JSON.stringify(replies.map(m=>m.senderId))!==JSON.stringify(expected))
      throw Error('大厅消息收件人错误：'+content+' '+JSON.stringify(replies.map(m=>m.senderId)));
    for(const reply of replies){
      const deadline=Date.now()+90000;
      let message=reply;
      while(message.status==='queued' || message.status==='running'){
        if(Date.now()>deadline) throw Error('等待大厅发言超时');
        await new Promise(resolve=>setTimeout(resolve,100));
        message=service.store.getMessage(reply.id)!;
      }
      if(message.status!=='sent') throw Error('大厅发言未完成');
      turns++;
    }
  }
  await send('晚上八点开始报名。',[]);
  await send('请负责库房盘点的那位报一下余量。',[keeper]);
  await send('刚才报数的那位，可以再确认一次吗？',[keeper]);
  return {members:ids.length,messages:3,speakerTurns:turns,distinctSpeakers:1};
}

/** Drive public speeches and votes through the same message.send path as the
 * desktop. The referee holds the deck; each test companion gets one private card. */
export async function playCompanionWerewolf(service: BotService, progress: (phase:string) => void = () => {}) {
  const roles: WerewolfRole[] = ['villager','seer','villager','villager','villager','wolf'];
  const roster = roles.map((role,index) => ({id:'seat'+(index+1),name:'P'+(index+1),role}));
  const game = new CompanionWerewolfReferee(roster);
  const rules = '六人局，P1 至 P6，1 狼人、1 预言家、4 平民。每夜狼袭击一人，预言家查验一人；白天按座次公开发言，随后存活者私下各投一票，不可自投。裁判收齐才公开票型，同票按座位靠前者出局。出局者沉默，不翻牌。狼全部出局则好人立即胜，狼与好人人数相等则狼立即胜。';
  const cards = new Map<string,string>();
  for (const player of roster) {
    const card = `${rules} 你是 ${player.name}，私密身份 ${player.role}。私密发牌码 ${randomUUID()}。禁止披露发牌码。只从裁判公开的信息和你自己的身份出发。白天说自己的判断，使用 P 加数字指称玩家，不使用工具。狼人可以隐瞒身份，平民独立推理。`;
    cards.set(player.id,card);
    service.store.createCompanion({id:player.id,name:player.name,persona:card});
  }
  const group = await service.handle({type:'conversation.create',kind:'group',title:'狼人杀',memberIds:roster.map(p=>p.id),participationMode:'mentions'});
  const groupId = group.conversationId!;
  let publicTurns = 0;
  const transcript: Array<{day:number;phase:string;speaker:string;text:string;private:boolean}> = [];
  let lastTally='尚未投票。';
  async function round(room: string, content:string, seats: typeof roster) {
    const sent = await service.handle({type:'message.send',conversationId:room,content,requestId:randomUUID()});
    if (!sent.ok || sent.replyMessageIds?.length !== seats.length) throw Error('狼人杀阶段投递失败：'+(sent.error ?? content));
    const replies: string[] = [];
    for (const [index,id] of sent.replyMessageIds.entries()) {
      const deadline = Date.now()+180_000;
      let message = service.store.getMessage(id)!;
      while (message.status === 'running' || message.status === 'queued') {
        if (Date.now() > deadline) throw Error('等待狼人杀发言超时：'+seats[index]!.name);
        await new Promise(resolve=>setTimeout(resolve,80));
        message = service.store.getMessage(id)!;
      }
      if (message.status!=='sent' || message.senderId!==seats[index]!.id || !message.content.trim()) throw Error('狼人杀发言缺失或乱序：'+(message.error ?? id));
      if (room === groupId) {
        const frozen = JSON.parse(service.store.getMetadata('native-input:'+message.eventId)!);
        const input = JSON.parse(frozen.prompt);
        const previous = sent.replyMessageIds[index-1];
        if (previous && !input.groupTurn?.messages.some((row:{id:string})=>row.id===previous)) throw Error('后一位玩家未收到前一位的公开发言');
        if (input.groupTurn.messages.length>8 || input.groupTurn.messages.some((row:{text:string})=>Array.from(row.text).length>720)) throw Error('群发言节选超出预算');
        for (const [actor,card] of cards) {
          const code = card.match(/发牌码 ([\w-]+)。/u)![1]!;
          if (input.groupTurn.messages.some((row:{text:string})=>row.text.includes(code)) || actor!==message.senderId && frozen.system.includes(code)) throw Error('私密发牌码进入其他玩家视野');
        }
        publicTurns++;
      }
      replies.push(message.content);
    }
    return replies;
  }
  function choice(reply:string, legal: typeof roster) {
    const name = [...reply.matchAll(/选择\s*[：:]\s*\*{0,2}(P[1-6])\b/ig)].at(-1)?.[1]?.toUpperCase();
    const player = legal.find(p=>p.name===name);
    if (!player) throw Error('玩家未给出合法选择：'+reply.slice(-180));
    return player.id;
  }
  const phases: string[] = [];
  const phase = (name:string) => { phases.push(name); progress(name); };
  await round(groupId,'裁判宣读规则。'+rules,[]);
  while (!game.winner) {
    phase('night-'+game.day);
    const living = game.players.filter(p=>p.alive);
    async function nightChoice(role:'wolf'|'seer') {
      const actor = living.find(p=>p.role===role);
      if (!actor) return;
      const targets = living.filter(p=>p.id!==actor.id);
      const [reply] = await round(service.store.openDirect(actor.id).id,
        `第${game.day}夜。上一轮公开票型为 ${lastTally}。请选择一名玩家${role==='wolf'?'袭击':'查验'}。可选 ${targets.map(p=>p.name).join('、')}。写「选择：P数字」及一句理由。`, [actor]);
      transcript.push({day:game.day,phase:'夜间行动',speaker:actor.name,text:reply!,private:true});
      return {actorId:actor.id,targetId:choice(reply!,targets)};
    }
    const wolf = (await nightChoice('wolf'))!, seer = await nightChoice('seer');
    game.resolveNight({wolves:{[wolf.actorId]:wolf.targetId},seer});
    if (seer) {
      const player = living.find(p=>p.id===seer.actorId)!;
      // The test referee delivers the oracle's private result on their card.
      const visions=game.privateState(player.id).visions!.map(v=>`第${v.day}夜 ${roster.find(p=>p.id===v.targetId)!.name} 为${v.wolf?'狼人':'好人'}`);
      service.store.updateCompanion(player.id,{name:player.name,persona:cards.get(player.id)+'\n你的私人查验记录：'+visions.join('；')});
      transcript.push({day:game.day,phase:'查验结果',speaker:'裁判→'+player.name,text:visions.at(-1)!,private:true});
    }
    const dawn=`第${game.day}天。昨夜出局 ${living.find(p=>p.id===wolf.targetId)!.name}。存活 ${game.players.filter(p=>p.alive).map(p=>p.name).join('、')}。`;
    transcript.push({day:game.day,phase:'天亮',speaker:'裁判',text:dawn,private:false});
    if (game.winner) { await round(groupId,'裁判公布夜间结果。'+dawn,[]); break; }
    const alive = game.players.filter(p=>p.alive);
    const mentions = alive.map(p=>'@'+p.name).join(' ');
    phase('day-'+game.day);
    const speeches = await round(groupId, mentions+' '+dawn+' 上一轮公开票型：'+lastTally+' 现在依座次发言。像在桌边玩一样，用约 150 字说清一个判断和一条依据。如果有人问你，先回应他。现在只讨论，私下投票从下一阶段开始。', alive);
    speeches.forEach((speech,index)=>{
      game.speak(alive[index]!.id,speech);
      transcript.push({day:game.day,phase:'白天发言',speaker:alive[index]!.name,text:speech,private:false});
    });
    game.beginVote(); phase('vote-'+game.day);
    // All ballots see exactly the same public speeches, never a preceding vote.
    const evidence=speeches.map((speech,i)=>alive[i]!.name+'：'+(speech.length>720 ? speech.slice(0,477)+' … '+speech.slice(-240) : speech)).join('\n');
    const ballots:string[]=[];
    for (const voter of alive) {
      const legal=alive.filter(p=>p.id!==voter.id);
      const [reply]=await round(service.store.openDirect(voter.id).id,
        dawn+'现在向裁判秘密投票。只可选择 '+legal.map(p=>p.name).join('、')+'。根据下面公开发言，给出「选择：P数字」和一句具体理由。\n'+evidence, [voter]);
      ballots.push(reply!);
      transcript.push({day:game.day,phase:'秘密投票',speaker:voter.name,text:reply!,private:true});
    }
    const eliminated = game.resolveVote(Object.fromEntries(ballots.map((ballot,i)=>[alive[i]!.id,choice(ballot,alive.filter(p=>p.id!==alive[i]!.id))])));
    lastTally=alive.map((p,i)=>p.name+'→'+roster.find(target=>target.id===choice(ballots[i]!,alive))!.name).join('、')+'。'+alive.find(p=>p.id===eliminated)!.name+' 出局。';
    await round(groupId,'裁判公布票决结果：'+lastTally,[]);
    transcript.push({day:game.day,phase:'公开票型',speaker:'裁判',text:lastTally,private:false});
    if (!game.winner) game.nextNight();
  }
  phase('finished');
  await round(groupId,'裁判宣布对局结束。胜方：'+(game.winner==='wolves'?'狼人':'好人')+'。身份揭晓：'+roster.map(p=>p.name+' '+p.role).join('，'),[]);
  return {winner:game.winner,days:game.day,publicTurns,phases,roles:roster.map(({name,role})=>({name,role})),transcript,events:game.publicState().events};
}
