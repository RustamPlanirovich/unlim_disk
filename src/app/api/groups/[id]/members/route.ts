import { NextResponse, type NextRequest } from 'next/server';
import { getTelegramClient } from '@/lib/telegram/client';
import { Api } from 'telegram';
import { handleApiError } from '@/lib/api-error';
import { requireAdmin } from '@/lib/auth/access';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const client = await getTelegramClient();
    const { id } = await params;
    const groupId = decodeURIComponent(id);

    let entity;
    try {
      entity = await client.getEntity(groupId);
    } catch {
      return NextResponse.json({ error: 'Group not found' }, { status: 404 });
    }

    if (entity instanceof Api.Channel || entity instanceof Api.ChannelForbidden) {
      const result = await client.invoke(
        new Api.channels.GetParticipants({
          channel: entity,
          filter: new Api.ChannelParticipantsRecent(),
          offset: 0,
          limit: 200,
          hash: 0 as any,
        })
      ) as Api.channels.ChannelParticipants;

      if (!result.count) {
        return NextResponse.json({ members: [], total: 0 });
      }

      const members = result.participants.map((p) => {
        let userId: string | undefined;
        let role = 'Участник';

        if (p instanceof Api.ChannelParticipant) {
          userId = String(p.userId);
        } else if (p instanceof Api.ChannelParticipantSelf) {
          userId = String(p.userId); role = 'Я';
        } else if (p instanceof Api.ChannelParticipantCreator) {
          userId = String(p.userId); role = 'Создатель';
        } else if (p instanceof Api.ChannelParticipantAdmin) {
          userId = String(p.userId); role = 'Администратор';
        } else if (p instanceof Api.ChannelParticipantBanned) {
          userId = p.peer instanceof Api.PeerUser ? String(p.peer.userId) : undefined;
          role = 'Заблокирован';
        }

        const user = result.users.find(
          (u) => u instanceof Api.User && String(u.id) === userId
        ) as Api.User | undefined;

        const name = user
          ? [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || userId || ''
          : userId || '';

        return { id: userId ?? '', name, role };
      });

      return NextResponse.json({ members, total: result.count });
    }

    // Regular chat (Chat)
    const full = await client.invoke(
      new Api.messages.GetFullChat({ chatId: entity.id })
    ) as Api.messages.ChatFull;

    const chatFull = full.fullChat as Api.ChatFull;
    const participants = (chatFull.participants instanceof Api.ChatParticipants)
      ? chatFull.participants.participants
      : [];

    const members = participants.map((p) => {
      let userId: string;
      let role = 'Участник';

      if (p instanceof Api.ChatParticipantCreator) {
        userId = String(p.userId); role = 'Создатель';
      } else if (p instanceof Api.ChatParticipantAdmin) {
        userId = String(p.userId); role = 'Администратор';
      } else {
        userId = String((p as Api.ChatParticipant).userId);
      }

      const user = full.users.find(
        (u) => u instanceof Api.User && String(u.id) === userId
      ) as Api.User | undefined;

      const name = user
        ? [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || userId
        : userId;

      return { id: userId, name, role };
    });

    return NextResponse.json({ members, total: members.length });
  } catch (e) {
    return handleApiError(e, 'groups members GET');
  }
}
