import { DropdownRoot } from '@/ui/layout/dropdown/components/DropdownRoot';
import { DropdownContent } from '@/ui/layout/dropdown/components/DropdownContent';
import { type ConnectedAccount } from '@/accounts/types/ConnectedAccount';
import { useApolloClient, useMutation } from '@apollo/client/react';
import {
  CalendarChannelSyncStage,
  ConnectedAccountProvider,
  MessageChannelSyncStage,
  SettingsPath,
} from 'twenty-shared/types';
import { getSettingsPath, isDefined } from 'twenty-shared/utils';

import { useHasPermissionFlag } from '@/settings/roles/hooks/useHasPermissionFlag';
import { useTriggerProviderReconnect } from '@/settings/accounts/hooks/useTriggerProviderReconnect';
import { ConfirmationDialog } from '@/ui/layout/dialog/components/ConfirmationDialog';
import { useDialog } from '@/ui/layout/dialog/hooks/useDialog';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  IconAt,
  IconCalendarEvent,
  IconDotsVertical,
  IconMail,
  IconPlayerPlay,
  IconRefresh,
  IconTrash,
  IconUnlink,
  IconUsers,
  IconLock,
} from 'twenty-ui/icon';
import { Dropdown, LightIconButton } from 'twenty-ui/components';
import { Link } from 'react-router-dom';
import { DELETE_CONNECTED_ACCOUNT } from '../graphql/mutations/deleteConnectedAccount';
import { DISCONNECT_CONNECTED_ACCOUNT } from '../graphql/mutations/disconnectConnectedAccount';
import { UPDATE_CONNECTED_ACCOUNT_VISIBILITY } from '../graphql/mutations/updateConnectedAccountVisibility';
import { PermissionFlagType } from '~/generated-metadata/graphql';
import { isConnectedAccountEligibleForProviderReconnect } from '../constants/isConnectedAccountEligibleForProviderReconnect.const';

type SettingsAccountsRowDropdownMenuProps = {
  account: ConnectedAccount;
};

export const SettingsAccountsRowDropdownMenu = ({
  account,
}: SettingsAccountsRowDropdownMenuProps) => {
  const dropdownId = `settings-account-row-${account.id}`;
  const deleteAccountModalId = `delete-account-modal-${account.id}`;
  const disconnectAccountModalId = `disconnect-account-modal-${account.id}`;
  const shareAccountModalId = `share-account-modal-${account.id}`;
  const stopSharingAccountModalId = `stop-sharing-account-modal-${account.id}`;
  const accountHandle = account.handle;

  const { t } = useLingui();
  const { openDialog } = useDialog();

  const apolloClient = useApolloClient();
  const [deleteConnectedAccountMutation] = useMutation(
    DELETE_CONNECTED_ACCOUNT,
  );
  const [disconnectConnectedAccountMutation] = useMutation(
    DISCONNECT_CONNECTED_ACCOUNT,
  );
  const [updateConnectedAccountVisibilityMutation] = useMutation(
    UPDATE_CONNECTED_ACCOUNT_VISIBILITY,
  );
  const { triggerProviderReconnect } = useTriggerProviderReconnect();
  const hasWorkspacePermission = useHasPermissionFlag(
    PermissionFlagType.WORKSPACE,
  );

  const isSharedWithWorkspace = account.visibility === 'workspace';
  const canShareWithWorkspace =
    !isSharedWithWorkspace &&
    hasWorkspacePermission &&
    !isDefined(account.archivedAt);

  const hasPendingConfiguration =
    account.messageChannels.some(
      (channel) =>
        channel.syncStage === MessageChannelSyncStage.PENDING_CONFIGURATION,
    ) ||
    account.calendarChannels.some(
      (channel) =>
        channel.syncStage === CalendarChannelSyncStage.PENDING_CONFIGURATION,
    );

  const isEligibleForProviderReconnect =
    isConnectedAccountEligibleForProviderReconnect(account);

  const deleteAccount = async () => {
    await deleteConnectedAccountMutation({
      variables: { id: account.id },
    });
    await apolloClient.refetchQueries({ include: 'active' });
  };

  const disconnectAccount = async () => {
    await disconnectConnectedAccountMutation({
      variables: { id: account.id },
    });
    await apolloClient.refetchQueries({ include: 'active' });
  };

  const updateVisibility = async (visibility: 'user' | 'workspace') => {
    await updateConnectedAccountVisibilityMutation({
      variables: { input: { id: account.id, visibility } },
    });
    await apolloClient.refetchQueries({ include: 'active' });
  };

  return (
    <>
      <DropdownRoot type="menu" dropdownId={dropdownId}>
        <Dropdown.Trigger
          render={
            <LightIconButton emphasis="subtle" aria-label={t`More options`}>
              <IconDotsVertical />
            </LightIconButton>
          }
        />
        <DropdownContent side="right" align="start">
          <Dropdown.Section>
            {hasPendingConfiguration && (
              <Dropdown.ActionItem
                startIcon={<IconPlayerPlay />}
                render={
                  <Link
                    to={getSettingsPath(SettingsPath.AccountsConfiguration, {
                      connectedAccountId: account.id,
                    })}
                  />
                }
              >{t`Complete setup`}</Dropdown.ActionItem>
            )}
            {account.provider === ConnectedAccountProvider.IMAP_SMTP_CALDAV && (
              <Dropdown.ActionItem
                startIcon={<IconAt />}
                render={
                  <Link
                    to={getSettingsPath(
                      SettingsPath.EditImapSmtpCaldavConnection,
                      {
                        connectedAccountId: account.id,
                      },
                    )}
                  />
                }
              >{t`Connection settings`}</Dropdown.ActionItem>
            )}
            <Dropdown.ActionItem
              startIcon={<IconMail />}
              render={
                <Link to={getSettingsPath(SettingsPath.AccountsEmails)} />
              }
            >{t`Emails settings`}</Dropdown.ActionItem>
            <Dropdown.ActionItem
              startIcon={<IconCalendarEvent />}
              render={
                <Link to={getSettingsPath(SettingsPath.AccountsCalendars)} />
              }
            >{t`Calendar settings`}</Dropdown.ActionItem>
            {isEligibleForProviderReconnect && (
              <Dropdown.ActionItem
                startIcon={<IconRefresh />}
                onClick={() => {
                  triggerProviderReconnect(account.provider, account.id, {
                    loginHint: account.handle,
                  });
                }}
              >{t`Reconnect`}</Dropdown.ActionItem>
            )}
            {canShareWithWorkspace && (
              <Dropdown.ActionItem
                startIcon={<IconUsers />}
                onClick={() => {
                  openDialog(shareAccountModalId);
                }}
              >{t`Share with workspace`}</Dropdown.ActionItem>
            )}
            {isSharedWithWorkspace && (
              <Dropdown.ActionItem
                startIcon={<IconLock />}
                onClick={() => {
                  openDialog(stopSharingAccountModalId);
                }}
              >{t`Stop sharing with workspace`}</Dropdown.ActionItem>
            )}
            {!isDefined(account.archivedAt) && (
              <Dropdown.ActionItem
                startIcon={<IconUnlink />}
                onClick={() => {
                  openDialog(disconnectAccountModalId);
                }}
              >{t`Disconnect account`}</Dropdown.ActionItem>
            )}
            <Dropdown.ActionItem
              color="danger"
              startIcon={<IconTrash />}
              onClick={() => {
                openDialog(deleteAccountModalId);
              }}
            >{t`Delete account and synced data`}</Dropdown.ActionItem>
          </Dropdown.Section>
        </DropdownContent>
      </DropdownRoot>
      <ConfirmationDialog
        dialogId={disconnectAccountModalId}
        title={t`Disconnect account`}
        subtitle={
          <Trans>
            Syncing will stop and this account's credentials will be removed.
            Your emails and events will be retained and available after you
            reconnect.
          </Trans>
        }
        onConfirmClick={disconnectAccount}
        confirmButtonText={t`Disconnect account`}
      />
      <ConfirmationDialog
        dialogId={shareAccountModalId}
        title={t`Share with workspace?`}
        subtitle={
          <Trans>
            Everyone in this workspace will be able to send email from{' '}
            {accountHandle}. You keep managing its sync settings.
          </Trans>
        }
        onConfirmClick={() => updateVisibility('workspace')}
        confirmButtonText={t`Share with workspace`}
      />
      <ConfirmationDialog
        dialogId={stopSharingAccountModalId}
        title={t`Stop sharing with workspace?`}
        subtitle={
          <Trans>
            Only you will be able to send email from {accountHandle}.
          </Trans>
        }
        onConfirmClick={() => updateVisibility('user')}
        confirmButtonText={t`Stop sharing`}
      />
      <ConfirmationDialog
        dialogId={deleteAccountModalId}
        title={t`Delete account and synced data?`}
        subtitle={
          <Trans>
            This permanently deletes {accountHandle} and all of its synced
            emails and events. This action cannot be undone.
          </Trans>
        }
        onConfirmClick={deleteAccount}
        confirmButtonText={t`Delete account and data`}
      />
    </>
  );
};
