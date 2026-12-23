import { Injectable, Logger } from '@nestjs/common';

import {
  FieldActorSource,
  MessageChannelContactAutoCreationPolicy,
  MessageChannelType,
  MessageParticipantRole,
} from 'twenty-shared/types';
import { isDefined } from 'twenty-shared/utils';

import { ATTRIBUTE_CAMPAIGN_REPLY_JOB } from 'src/engine/core-modules/emailing-domain/constants/campaign.constant';
import { type AttributeCampaignReplyJobData } from 'src/engine/core-modules/emailing-domain/types/attribute-campaign-reply-job-data.type';
import { type MessageChannelEntity } from 'src/engine/metadata-modules/message-channel/entities/message-channel.entity';
import { InjectMessageQueue } from 'src/engine/core-modules/message-queue/decorators/message-queue.decorator';
import { MessageQueue } from 'src/engine/core-modules/message-queue/message-queue.constants';
import { MessageQueueService } from 'src/engine/core-modules/message-queue/services/message-queue.service';
import { WorkspaceOrmManager } from 'src/engine/twenty-orm/workspace-orm.manager';
import { buildSystemAuthContext } from 'src/engine/twenty-orm/utils/build-system-auth-context.util';
import { type ConnectedAccountEntity } from 'src/engine/metadata-modules/connected-account/entities/connected-account.entity';
import {
  CreateCompanyAndContactJob,
  type CreateCompanyAndContactJobData,
} from 'src/modules/contact-creation-manager/jobs/create-company-and-contact.job';
import { isLargeContactList } from 'src/modules/contact-creation-manager/utils/is-large-contact-list.util';
import { MessageDirection } from 'src/modules/messaging/common/enums/message-direction.enum';
import {
  type Participant,
  type ParticipantWithMessageId,
} from 'src/modules/messaging/message-import-manager/drivers/gmail/types/gmail-message.type';
import { MessagingMessageFolderAssociationService } from 'src/modules/messaging/message-import-manager/services/messaging-message-folder-association.service';
import { MessagingMessageService } from 'src/modules/messaging/message-import-manager/services/messaging-message.service';
import { type MessageChannelMessageAssociationFolderAssociation } from 'src/modules/messaging/message-import-manager/types/message-channel-message-association-folder-association.type';
import { type MessageWithParticipants } from 'src/modules/messaging/message-import-manager/types/message.type';
import { buildCampaignReplyAttributions } from 'src/modules/messaging/message-import-manager/utils/build-campaign-reply-attributions.util';
import { isGroupEmail } from 'src/modules/messaging/message-import-manager/utils/is-group-email';
import { MessagingMessageParticipantService } from 'src/modules/messaging/message-participant-manager/services/messaging-message-participant.service';
import { isWorkEmail } from 'src/utils/is-work-email';

@Injectable()
export class MessagingSaveMessagesAndEnqueueContactCreationService {
  private readonly logger = new Logger(
    MessagingSaveMessagesAndEnqueueContactCreationService.name,
  );

  constructor(
    @InjectMessageQueue(MessageQueue.contactCreationQueue)
    private readonly messageQueueService: MessageQueueService,
    @InjectMessageQueue(MessageQueue.emailQueue)
    private readonly emailMessageQueueService: MessageQueueService,
    private readonly messageService: MessagingMessageService,
    private readonly messageParticipantService: MessagingMessageParticipantService,
    private readonly messageFolderAssociationService: MessagingMessageFolderAssociationService,
    private readonly workspaceOrmManager: WorkspaceOrmManager,
  ) {}

  async saveMessagesAndEnqueueContactCreation(
    messagesToSave: MessageWithParticipants[],
    messageChannel: MessageChannelEntity,
    connectedAccount: ConnectedAccountEntity,
    workspaceId: string,
  ): Promise<
    | {
        messageExternalIdsAndIdsMap: Map<string, string>;
        messageExternalIdToMessageThreadIdMap: Map<string, string>;
      }
    | undefined
  > {
    const handleAliases = connectedAccount.handleAliases || [];
    const authContext = buildSystemAuthContext(workspaceId);

    const savedMessagesResult =
      await this.workspaceOrmManager.executeInWorkspaceContext(
        async () => {
          return this.workspaceOrmManager.runInWorkspaceTransaction(
            async (transactionScope) => {
              const {
                messageExternalIdsAndIdsMap,
                messageExternalIdToMessageChannelMessageAssociationIdMap,
                messageExternalIdToMessageThreadIdMap,
              } = await this.messageService.saveMessagesWithinTransaction(
                messagesToSave,
                messageChannel.id,
                transactionScope,
                workspaceId,
              );

              const participantsWithMessageId: (ParticipantWithMessageId & {
                shouldCreateContact: boolean;
              })[] = messagesToSave.flatMap((message) => {
                const messageId = messageExternalIdsAndIdsMap.get(
                  message.externalId,
                );

                if (!messageId) {
                  return [];
                }

                const fromHandle =
                  message.participants.find(
                    (participant) =>
                      participant.role === MessageParticipantRole.FROM,
                  )?.handle || '';

                const isMessageSentByConnectedAccount =
                  handleAliases.includes(fromHandle) ||
                  fromHandle === connectedAccount.handle;

                // A shared recipient list is not a relationship. Keep the
                // participants for matching, but only consider the sender for creation.
                const isLargeIncomingEmail =
                  message.direction === MessageDirection.INCOMING &&
                  !isMessageSentByConnectedAccount &&
                  (messageChannel.type === MessageChannelType.EMAIL ||
                    messageChannel.type === MessageChannelType.EMAIL_GROUP) &&
                  isLargeContactList(
                    message.participants
                      .filter(
                        ({ role }) =>
                          role === MessageParticipantRole.TO ||
                          role === MessageParticipantRole.CC ||
                          role === MessageParticipantRole.BCC,
                      )
                      .map(({ handle }) => handle),
                    fromHandle,
                  );

                return message.participants.map((participant: Participant) => {
                  const isParticipantConnectedAccount =
                    handleAliases.includes(participant.handle) ||
                    participant.handle === connectedAccount.handle;

                  const isExcludedByNonProfessionalEmails =
                    messageChannel.excludeNonProfessionalEmails &&
                    !isWorkEmail(participant.handle);

                  const isExcludedByGroupEmails =
                    messageChannel.excludeGroupEmails &&
                    isGroupEmail(participant.handle);

                  // Drafts are outgoing, so don't turn recipients of an
                  // unsent email into CRM contacts.
                  const shouldCreateContact =
                    !message.isDraft &&
                    (!isLargeIncomingEmail ||
                      participant.role === MessageParticipantRole.FROM) &&
                    !!participant.handle &&
                    !isParticipantConnectedAccount &&
                    !isExcludedByNonProfessionalEmails &&
                    !isExcludedByGroupEmails &&
                    (messageChannel.contactAutoCreationPolicy ===
                      MessageChannelContactAutoCreationPolicy.SENT_AND_RECEIVED ||
                      (messageChannel.contactAutoCreationPolicy ===
                        MessageChannelContactAutoCreationPolicy.SENT &&
                        isMessageSentByConnectedAccount));

                  return {
                    ...participant,
                    messageId,
                    shouldCreateContact,
                  };
                });
              });

              const savedMessageParticipants =
                await this.messageParticipantService.saveMessageParticipants(
                  participantsWithMessageId,
                  workspaceId,
                  transactionScope,
                );

              const folderAssociations: MessageChannelMessageAssociationFolderAssociation[] =
                messagesToSave.flatMap((message) => {
                  const messageFolderIds = message.messageFolderIds ?? [];

                  if (messageFolderIds.length === 0) {
                    return [];
                  }

                  const associationId =
                    messageExternalIdToMessageChannelMessageAssociationIdMap.get(
                      message.externalId,
                    );

                  if (!isDefined(associationId)) {
                    return [];
                  }

                  return [
                    {
                      messageChannelMessageAssociationId: associationId,
                      messageFolderIds,
                    },
                  ];
                });

              await this.messageFolderAssociationService.saveMessageFolderAssociations(
                folderAssociations,
                workspaceId,
                transactionScope,
              );

              return {
                participantsWithMessageId,
                savedMessageParticipants,
                messageExternalIdsAndIdsMap,
                messageExternalIdToMessageThreadIdMap,
              };
            },
          );
        },
        authContext,
        { lite: true },
      );

    if (messageChannel.isContactAutoCreationEnabled && savedMessagesResult) {
      const contactsToCreate =
        savedMessagesResult.participantsWithMessageId.filter(
          (participant) => participant.shouldCreateContact,
        );

      await this.messageQueueService.add<CreateCompanyAndContactJobData>(
        CreateCompanyAndContactJob.name,
        {
          workspaceId,
          connectedAccount,
          contactsToCreate,
          source: FieldActorSource.EMAIL,
        },
      );
    }

    if (!isDefined(savedMessagesResult)) {
      return undefined;
    }

    const messageIds = [
      ...new Set(
        savedMessagesResult.participantsWithMessageId.map(
          ({ messageId }) => messageId,
        ),
      ),
    ];

    // The matcher resolves a participant by looking its handle up as an email
    // address. On a channel whose handles are not email addresses that finds
    // nothing and writes personId back to null, discarding the identities the
    // caller supplied at save time, so those channels only reconcile targets.
    await this.messageParticipantService.matchMessageParticipants({
      participants: savedMessagesResult.savedMessageParticipants,
      messageIds,
      workspaceId,
      matchWith:
        messageChannel.type === MessageChannelType.APP
          ? 'targetsOnly'
          : 'workspaceMemberAndPerson',
    });
    await this.enqueueCampaignReplyAttribution(
      messagesToSave,
      savedMessagesResult.messageExternalIdToMessageThreadIdMap,
      workspaceId,
    );

    return {
      messageExternalIdsAndIdsMap:
        savedMessagesResult.messageExternalIdsAndIdsMap,
      messageExternalIdToMessageThreadIdMap:
        savedMessagesResult.messageExternalIdToMessageThreadIdMap,
    };
  }

  // Attribution runs on the email queue rather than inline: the campaign lookup
  // is unrelated to importing the message, and must not fail the import.
  private async enqueueCampaignReplyAttribution(
    messagesToSave: MessageWithParticipants[],
    messageExternalIdToMessageThreadIdMap: Map<string, string>,
    workspaceId: string,
  ): Promise<void> {
    // Building the payload sits inside the boundary with the enqueue: this runs
    // on every imported message of every mailbox sync, and campaign bookkeeping
    // is unrelated to importing the message, so nothing here may fail it.
    try {
      const replies = buildCampaignReplyAttributions(
        messagesToSave,
        messageExternalIdToMessageThreadIdMap,
      );

      if (replies.length === 0) {
        return;
      }

      await this.emailMessageQueueService.add<AttributeCampaignReplyJobData>(
        ATTRIBUTE_CAMPAIGN_REPLY_JOB,
        { workspaceId, replies },
      );
    } catch (error) {
      this.logger.error(
        `Failed to enqueue campaign reply attribution for workspace ${workspaceId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
