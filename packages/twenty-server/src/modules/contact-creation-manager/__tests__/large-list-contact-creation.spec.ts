import {
  MessageChannelContactAutoCreationPolicy,
  MessageChannelType,
  MessageParticipantRole,
} from 'twenty-shared/types';
import { isDefined } from 'twenty-shared/utils';

import { type MessageQueueService } from 'src/engine/core-modules/message-queue/services/message-queue.service';
import { type CalendarChannelEntity } from 'src/engine/metadata-modules/calendar-channel/entities/calendar-channel.entity';
import { type ConnectedAccountEntity } from 'src/engine/metadata-modules/connected-account/entities/connected-account.entity';
import { type MessageChannelEntity } from 'src/engine/metadata-modules/message-channel/entities/message-channel.entity';
import { type WorkspaceOrmManager } from 'src/engine/twenty-orm/workspace-orm.manager';
import { CalendarSaveEventsService } from 'src/modules/calendar/calendar-event-import-manager/services/calendar-save-events.service';
import { CalendarEventParticipantService } from 'src/modules/calendar/calendar-event-participant-manager/services/calendar-event-participant.service';
import { type CalendarEventParticipantWorkspaceEntity } from 'src/modules/calendar/common/standard-objects/calendar-event-participant.workspace-entity';
import { type FetchedCalendarEvent } from 'src/modules/calendar/common/types/fetched-calendar-event.type';
import { type MatchParticipantService } from 'src/modules/match-participant/match-participant.service';
import { MessageDirection } from 'src/modules/messaging/common/enums/message-direction.enum';
import { parseAndFormatGmailMessage } from 'src/modules/messaging/message-import-manager/drivers/gmail/utils/parse-and-format-gmail-message.util';
import { type MessagingMessageFolderAssociationService } from 'src/modules/messaging/message-import-manager/services/messaging-message-folder-association.service';
import { type MessagingMessageService } from 'src/modules/messaging/message-import-manager/services/messaging-message.service';
import { MessagingSaveMessagesAndEnqueueContactCreationService } from 'src/modules/messaging/message-import-manager/services/messaging-save-messages-and-enqueue-contact-creation.service';
import { type MessageWithParticipants } from 'src/modules/messaging/message-import-manager/types/message.type';
import { filterEmails } from 'src/modules/messaging/message-import-manager/utils/filter-emails.util';
import { type MessagingMessageParticipantService } from 'src/modules/messaging/message-participant-manager/services/messaging-message-participant.service';

const account = { handle: 'me@example.com' } as ConnectedAccountEntity;
const sender = 'sender@example.org';
const guest = (index: number) => `guest-${index}@example.org`;
const guests = Array.from({ length: 20 }, (_, index) => guest(index));

const queue = () => {
  const add = jest.fn();

  return {
    service: { add } as unknown as MessageQueueService,
    contacts: () =>
      add.mock.calls.flatMap(([, payload]) =>
        payload.contactsToCreate.map(
          ({ handle }: { handle: string }) => handle,
        ),
      ),
  };
};

describe('Contact creation from email recipients', () => {
  const message = (recipients: string[], outgoing = false) =>
    ({
      externalId: outgoing ? 'sent' : 'received',
      direction: outgoing
        ? MessageDirection.OUTGOING
        : MessageDirection.INCOMING,
      participants: [
        {
          handle: outgoing ? account.handle : sender,
          role: MessageParticipantRole.FROM,
        },
        { handle: 'reply@example.org', role: MessageParticipantRole.REPLY_TO },
        ...recipients.map((handle, index) => ({
          handle,
          role: [
            MessageParticipantRole.TO,
            MessageParticipantRole.CC,
            MessageParticipantRole.BCC,
          ][index % 3],
        })),
      ],
    }) as MessageWithParticipants;

  const sync = async (
    messages: MessageWithParticipants[],
    policy = MessageChannelContactAutoCreationPolicy.SENT_AND_RECEIVED,
  ) => {
    const creation = queue();
    const matchMessageParticipants = jest.fn();
    const service = new MessagingSaveMessagesAndEnqueueContactCreationService(
      creation.service,
      queue().service,
      {
        saveMessagesWithinTransaction: async () => ({
          messageExternalIdsAndIdsMap: new Map(
            messages.map(({ externalId }) => [externalId, externalId]),
          ),
        }),
      } as unknown as MessagingMessageService,
      {
        saveMessageParticipants: async (rows: unknown[]) => rows,
        matchMessageParticipants,
      } as unknown as MessagingMessageParticipantService,
      {
        saveMessageFolderAssociations: jest.fn(),
      } as unknown as MessagingMessageFolderAssociationService,
      {
        executeInWorkspaceContext: (callback: () => unknown) => callback(),
        runInWorkspaceTransaction: (callback: () => unknown) => callback(),
      } as unknown as WorkspaceOrmManager,
    );

    await service.saveMessagesAndEnqueueContactCreation(
      messages,
      {
        type: MessageChannelType.EMAIL,
        isContactAutoCreationEnabled: true,
        contactAutoCreationPolicy: policy,
      } as MessageChannelEntity,
      account,
      'workspace',
    );

    expect(matchMessageParticipants.mock.calls[0][0].participants).toEqual(
      messages.flatMap(({ participants }) =>
        participants.map(({ handle, role }) =>
          expect.objectContaining({ handle, role }),
        ),
      ),
    );

    return creation.contacts();
  };

  it('keeps the sender of an incoming list and matches every participant', async () => {
    expect(await sync([message(guests)])).toEqual([sender]);
  });

  it('matches a long Gmail Cc list and still accepts a later direct reply from a copied guest', async () => {
    const copied = Array.from({ length: 300 }, (_, index) => guest(index));
    const cc = copied
      .map((address, index) => `"Guest, ${index}" <${address}>`)
      .join(', ');
    const directSender = guest(299);
    const parseIncoming = (id: string, from: string, ccHeader?: string) =>
      parseAndFormatGmailMessage(
        {
          id,
          threadId: 'thread',
          historyId: '42',
          internalDate: '1700000000000',
          payload: {
            headers: [
              { name: 'Message-ID', value: `<${id}@example.org>` },
              { name: 'From', value: from },
              { name: 'To', value: account.handle },
              ...(ccHeader ? [{ name: 'Cc', value: ccHeader }] : []),
            ],
          },
        },
        account,
      );
    const messages = filterEmails(
      account.handle,
      [],
      [
        parseIncoming('update', sender, cc),
        parseIncoming('reply', directSender),
      ].filter(isDefined),
      [],
    );

    expect(messages).toHaveLength(2);
    expect(
      messages[0].participants
        .filter(({ role }) => role === MessageParticipantRole.CC)
        .map(({ handle }) => handle),
    ).toEqual(copied);
    expect(await sync(messages)).toEqual([sender, directSender]);
    expect(
      await sync(messages, MessageChannelContactAutoCreationPolicy.SENT),
    ).toEqual([]);
  });

  it('counts distinct recipients only, ignoring From, Reply-To and duplicates', async () => {
    const recipients = [
      ...guests.slice(0, 19),
      guest(0).toUpperCase(),
      sender,
      '',
    ];
    expect(await sync([message(recipients)])).toContain(guest(18));
  });

  it('allows a later outgoing contact in the same batch and respects sent-only settings', async () => {
    expect(await sync([message(guests), message([guest(0)], true)])).toEqual([
      sender,
      'reply@example.org',
      guest(0),
    ]);
    expect(
      await sync(
        [message(guests)],
        MessageChannelContactAutoCreationPolicy.SENT,
      ),
    ).toEqual([]);
  });

  it('retains intentional outgoing recipients and skips drafts', async () => {
    expect(await sync([message(guests, true)])).toContain(guest(19));
    expect(await sync([{ ...message(guests, true), isDraft: true }])).toEqual(
      [],
    );
  });
});

describe('Contact creation from calendar invitations', () => {
  const event = (id: string, handles: string[]) =>
    ({
      id,
      participants: handles.map((handle) => ({
        handle,
        isOrganizer: handle === sender,
        displayName: handle,
        responseStatus: 'ACCEPTED',
      })),
    }) as FetchedCalendarEvent;

  const sync = async (
    events: FetchedCalendarEvent[],
    existing: string[] = [],
  ) => {
    const creation = queue();
    const matchParticipants = jest.fn();
    const existingParticipants = existing.map((handle) => ({
      id: handle,
      calendarEventId: 'large',
      handle,
    }));
    const participants = {
      insert: jest.fn(),
      updateMany: jest.fn(),
      find: jest
        .fn()
        .mockResolvedValueOnce(existingParticipants)
        .mockImplementation(async () =>
          participants.insert.mock.calls.flatMap(([rows]) => rows),
        ),
    };
    const repository = {
      insert: jest.fn(),
      updateMany: jest.fn(),
      find: async () =>
        existing.length
          ? [
              {
                eventExternalId: 'large',
                calendarEventId: 'large',
                id: 'association',
              },
            ]
          : [],
    };
    const getRepository = (name: string) =>
      name === 'calendarEventParticipant' ? participants : repository;
    const manager = {
      getRepository,
      executeInWorkspaceContext: (callback: () => unknown) => callback(),
      runInWorkspaceTransaction: (callback: (scope: unknown) => unknown) =>
        callback({ getRepository }),
    } as unknown as WorkspaceOrmManager;

    const service = new CalendarSaveEventsService(
      manager,
      new CalendarEventParticipantService(
        manager,
        {
          matchParticipants,
        } as unknown as MatchParticipantService<CalendarEventParticipantWorkspaceEntity>,
        creation.service,
      ),
    );
    await service.saveCalendarEventsAndEnqueueContactCreationJob(
      events,
      { isContactAutoCreationEnabled: true } as CalendarChannelEntity,
      account,
      'workspace',
    );

    expect(matchParticipants.mock.calls[0][0].participants).toHaveLength(
      events.flatMap(({ participants }) => participants).length -
        existing.length,
    );
    return creation.contacts();
  };

  it('keeps the organizer and small meetings separate from a large guest list in the same batch', async () => {
    const small = guests.slice(0, 19);
    const contacts = await sync([
      event('large', [sender, ...guests]),
      event('small', small),
    ]);
    expect(contacts).toEqual([sender, ...small]);
  });

  it('uses the whole invitation when only one guest was added', async () => {
    const existing = [sender, ...guests.slice(0, 18)];
    expect(
      await sync([event('large', [...existing, guest(18)])], existing),
    ).toEqual([]);
  });
});
