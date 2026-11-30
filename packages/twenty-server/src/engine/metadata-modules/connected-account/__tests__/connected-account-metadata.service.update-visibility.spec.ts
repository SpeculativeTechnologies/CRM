import { type Repository } from 'typeorm';

import { PermissionFlagType } from 'twenty-shared/constants';
import { ConnectedAccountProvider } from 'twenty-shared/types';

import { type AppOAuthRevokeService } from 'src/engine/core-modules/application/connection-provider/refresh/services/app-oauth-revoke.service';
import { type ConnectionProviderLifecycleHookService } from 'src/engine/core-modules/application/connection-provider/connection-provider-lifecycle-hook.service';
import { type CalendarChannelEntity } from 'src/engine/metadata-modules/calendar-channel/entities/calendar-channel.entity';
import { ConnectedAccountMetadataService } from 'src/engine/metadata-modules/connected-account/connected-account-metadata.service';
import { ConnectedAccountExceptionCode } from 'src/engine/metadata-modules/connected-account/connected-account.exception';
import {
  type ConnectedAccountEntity,
  type ConnectedAccountVisibility,
} from 'src/engine/metadata-modules/connected-account/entities/connected-account.entity';
import { type MessageChannelEntity } from 'src/engine/metadata-modules/message-channel/entities/message-channel.entity';
import { type PermissionsService } from 'src/engine/metadata-modules/permissions/permissions.service';
import { type WorkspaceEventEmitter } from 'src/engine/workspace-event-emitter/workspace-event-emitter';
import { type CalendarWebhookSubscriptionService } from 'src/modules/connected-account/webhook-subscription-manager/services/calendar-webhook-subscription.service';
import { type MessagingWebhookSubscriptionService } from 'src/modules/connected-account/webhook-subscription-manager/services/messaging-webhook-subscription.service';

jest.mock(
  'src/engine/core-modules/application/connection-provider/connection-provider-lifecycle-hook.service',
  () => ({ ConnectionProviderLifecycleHookService: class {} }),
);

const WORKSPACE_ID = '20202020-1111-4111-8111-111111111111';
const OWNER_USER_WORKSPACE_ID = '20202020-2222-4222-8222-222222222222';
const OTHER_USER_WORKSPACE_ID = '20202020-3333-4333-8333-333333333333';
const CONNECTED_ACCOUNT_ID = '20202020-4444-4444-8444-444444444444';

const buildConnectedAccount = (
  overrides: Partial<ConnectedAccountEntity> = {},
): ConnectedAccountEntity =>
  ({
    id: CONNECTED_ACCOUNT_ID,
    workspaceId: WORKSPACE_ID,
    handle: 'shared-inbox@example.com',
    provider: ConnectedAccountProvider.GOOGLE,
    userWorkspaceId: OWNER_USER_WORKSPACE_ID,
    visibility: 'user',
    ...overrides,
  }) as ConnectedAccountEntity;

describe('ConnectedAccountMetadataService.updateVisibility', () => {
  let storedAccount: ConnectedAccountEntity;
  let repository: {
    findOne: jest.Mock;
    findOneOrFail: jest.Mock;
    update: jest.Mock;
  };
  let permissionsService: { userHasWorkspaceSettingPermission: jest.Mock };
  let service: ConnectedAccountMetadataService;

  const updateVisibility = (
    visibility: ConnectedAccountVisibility,
    userWorkspaceId: string,
  ) =>
    service.updateVisibility({
      id: CONNECTED_ACCOUNT_ID,
      visibility,
      userWorkspaceId,
      workspaceId: WORKSPACE_ID,
    });

  beforeEach(() => {
    jest.clearAllMocks();

    storedAccount = buildConnectedAccount();

    repository = {
      findOne: jest.fn(async () => storedAccount),
      findOneOrFail: jest.fn(async () => storedAccount),
      update: jest.fn(
        async (
          _criteria: unknown,
          data: { visibility: ConnectedAccountVisibility },
        ) => {
          storedAccount = {
            ...storedAccount,
            ...data,
          } as ConnectedAccountEntity;
        },
      ),
    };

    permissionsService = {
      userHasWorkspaceSettingPermission: jest.fn(async () => true),
    };

    service = new ConnectedAccountMetadataService(
      repository as unknown as Repository<ConnectedAccountEntity>,
      {} as Repository<CalendarChannelEntity>,
      {} as Repository<MessageChannelEntity>,
      {} as AppOAuthRevokeService,
      {} as ConnectionProviderLifecycleHookService,
      permissionsService as unknown as PermissionsService,
      {} as WorkspaceEventEmitter,
      {} as CalendarWebhookSubscriptionService,
      {} as MessagingWebhookSubscriptionService,
    );
  });

  it('should share the mailbox when its owner administers the workspace', async () => {
    const result = await updateVisibility('workspace', OWNER_USER_WORKSPACE_ID);

    expect(result.visibility).toBe('workspace');
    expect(
      permissionsService.userHasWorkspaceSettingPermission,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        userWorkspaceId: OWNER_USER_WORKSPACE_ID,
        setting: PermissionFlagType.WORKSPACE,
      }),
    );
  });

  it('should refuse to share when the owner lacks workspace permission', async () => {
    permissionsService.userHasWorkspaceSettingPermission.mockResolvedValue(
      false,
    );

    await expect(
      updateVisibility('workspace', OWNER_USER_WORKSPACE_ID),
    ).rejects.toMatchObject({
      code: ConnectedAccountExceptionCode.CONNECTED_ACCOUNT_OWNERSHIP_VIOLATION,
    });
    expect(repository.update).not.toHaveBeenCalled();
  });

  it("should refuse to share another member's mailbox, even for an admin", async () => {
    await expect(
      updateVisibility('workspace', OTHER_USER_WORKSPACE_ID),
    ).rejects.toMatchObject({
      code: ConnectedAccountExceptionCode.CONNECTED_ACCOUNT_OWNERSHIP_VIOLATION,
    });
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('should let the owner stop sharing without workspace permission', async () => {
    storedAccount = buildConnectedAccount({ visibility: 'workspace' });
    permissionsService.userHasWorkspaceSettingPermission.mockResolvedValue(
      false,
    );

    const result = await updateVisibility('user', OWNER_USER_WORKSPACE_ID);

    expect(result.visibility).toBe('user');
  });

  it('should let a workspace admin stop sharing a mailbox they do not own', async () => {
    storedAccount = buildConnectedAccount({ visibility: 'workspace' });

    const result = await updateVisibility('user', OTHER_USER_WORKSPACE_ID);

    expect(result.visibility).toBe('user');
  });

  it('should refuse to stop sharing for a member without workspace permission', async () => {
    storedAccount = buildConnectedAccount({ visibility: 'workspace' });
    permissionsService.userHasWorkspaceSettingPermission.mockResolvedValue(
      false,
    );

    await expect(
      updateVisibility('user', OTHER_USER_WORKSPACE_ID),
    ).rejects.toMatchObject({
      code: ConnectedAccountExceptionCode.CONNECTED_ACCOUNT_OWNERSHIP_VIOLATION,
    });
  });

  it('should refuse to share an account that is not a mailbox', async () => {
    storedAccount = buildConnectedAccount({
      provider: ConnectedAccountProvider.APP,
    });

    await expect(
      updateVisibility('workspace', OWNER_USER_WORKSPACE_ID),
    ).rejects.toMatchObject({
      code: ConnectedAccountExceptionCode.INVALID_CONNECTED_ACCOUNT_INPUT,
    });
  });

  it('should reject an unknown visibility value', async () => {
    await expect(
      updateVisibility(
        'everyone' as ConnectedAccountVisibility,
        OWNER_USER_WORKSPACE_ID,
      ),
    ).rejects.toMatchObject({
      code: ConnectedAccountExceptionCode.INVALID_CONNECTED_ACCOUNT_INPUT,
    });
  });
});
