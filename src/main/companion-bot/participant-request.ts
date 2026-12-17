import type { BotConversation, BotEvent } from './types';
import { BOT_PEER_RETURN_SOURCE } from './peer-returns';

// Only the authenticated computer transport creates this event. Authorize
// live work against the in-process request as well (BotService.assertCurrentEvent).
export function isComputerChat(event: BotEvent): boolean {
  return event.source === 'gateway' && event.sourceInstanceId === 'computer-chat'
    && event.senderType === 'companion' && event.senderId.startsWith('linked-');
}

export function isMainChatRequest(event: BotEvent): boolean {
  return event.source === 'user' && event.senderType === 'user' && event.senderId === 'user' || isComputerChat(event);
}

/** Chat participants have equal task privileges. System notices, observations
 * and text claiming to be a participant are not participant requests. Callers
 * still verify the durable event, room ACL and withdrawal lineage. */
export function isBotParticipantRequest(event: BotEvent, room: BotConversation | undefined): boolean {
  const returned = event.sourceInstanceId === BOT_PEER_RETURN_SOURCE && event.source === 'companion' && event.senderType === 'companion'
    && event.payload.peerReturn && room?.memberIds.includes(event.companionId);
  return !!room && (room.memberIds.includes(event.senderId) || !!returned) && (isMainChatRequest(event) && (!isComputerChat(event) || room.kind === 'peer')
    || ['companion', 'group'].includes(event.source) && event.senderType === 'companion' && event.senderId !== event.companionId);
}

/** A companion may also initiate a conversation while carrying out its own scheduled or world activity. */
export function canContactFromTurn(event: BotEvent, room: BotConversation | undefined): boolean {
  if (!room?.memberIds.includes(event.companionId)) return false;
  return isBotParticipantRequest(event, room)
    || event.source === 'schedule' && event.senderId === 'schedule' && room.kind === 'direct'
    || event.source === 'world' && event.senderType === 'world' && room.kind === 'world'
    || event.source === 'gateway' && event.senderId === 'user' && room.memberIds.includes('user');
}
