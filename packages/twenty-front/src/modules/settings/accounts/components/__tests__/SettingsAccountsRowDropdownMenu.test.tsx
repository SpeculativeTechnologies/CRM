import { useMutation } from '@apollo/client/react';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConnectedAccountProvider } from 'twenty-shared/types';

import { type ConnectedAccount } from '@/accounts/types/ConnectedAccount';
import { SettingsAccountsRowDropdownMenu } from '@/settings/accounts/components/SettingsAccountsRowDropdownMenu';
import { useHasPermissionFlag } from '@/settings/roles/hooks/useHasPermissionFlag';

const mockMutate = jest.fn();
const mockRefetchQueries = jest.fn();
const mockOpenDialog = jest.fn();

jest.mock('@apollo/client/react', () => ({
  ...jest.requireActual('@apollo/client/react'),
  useMutation: jest.fn(),
  useApolloClient: jest.fn(() => ({ refetchQueries: mockRefetchQueries })),
}));

jest.mock('@/settings/roles/hooks/useHasPermissionFlag', () => ({
  useHasPermissionFlag: jest.fn(),
}));

jest.mock('@/settings/accounts/hooks/useTriggerProviderReconnect', () => ({
  useTriggerProviderReconnect: jest.fn(() => ({
    triggerProviderReconnect: jest.fn(),
  })),
}));

jest.mock('@/ui/layout/dialog/hooks/useDialog', () => ({
  useDialog: jest.fn(() => ({ openDialog: mockOpenDialog })),
}));

jest.mock('@/ui/layout/dialog/components/ConfirmationDialog', () => ({
  ConfirmationDialog: ({
    dialogId,
    onConfirmClick,
  }: {
    dialogId: string;
    onConfirmClick: () => void;
  }) => <button onClick={onConfirmClick}>{`confirm ${dialogId}`}</button>,
}));

const mockedUseMutation = useMutation as jest.MockedFunction<
  typeof useMutation
>;
const mockedUseHasPermissionFlag = useHasPermissionFlag as jest.MockedFunction<
  typeof useHasPermissionFlag
>;

const buildAccount = (
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount => ({
  id: 'account-1',
  handle: 'shared-inbox@example.com',
  provider: ConnectedAccountProvider.GOOGLE,
  authFailedAt: null,
  archivedAt: null,
  scopes: null,
  handleAliases: null,
  lastSignedInAt: null,
  userWorkspaceId: 'user-workspace-1',
  connectionProviderId: null,
  name: null,
  visibility: 'user',
  lastCredentialsRefreshedAt: null,
  connectionParameters: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  messageChannels: [],
  calendarChannels: [],
  __typename: 'ConnectedAccount',
  ...overrides,
});

const renderMenu = (account: ConnectedAccount) =>
  render(
    <I18nProvider i18n={i18n}>
      <MemoryRouter>
        <SettingsAccountsRowDropdownMenu account={account} />
      </MemoryRouter>
    </I18nProvider>,
  );

const openMenu = () =>
  fireEvent.click(screen.getByRole('button', { name: 'More options' }));

describe('SettingsAccountsRowDropdownMenu', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    i18n.activate('en');
    mockedUseMutation.mockReturnValue([
      mockMutate,
      { loading: false },
    ] as never);
  });

  it('should offer sharing a personal mailbox when the user administers the workspace', async () => {
    mockedUseHasPermissionFlag.mockReturnValue(true);

    renderMenu(buildAccount());
    openMenu();

    fireEvent.click(await screen.findByText('Share with workspace'));

    expect(mockOpenDialog).toHaveBeenCalledWith(
      'share-account-modal-account-1',
    );
    expect(screen.queryByText('Stop sharing with workspace')).toBeNull();
  });

  it('should not offer sharing when the user lacks workspace permission', async () => {
    mockedUseHasPermissionFlag.mockReturnValue(false);

    renderMenu(buildAccount());
    openMenu();

    await screen.findByText('Emails settings');
    expect(screen.queryByText('Share with workspace')).toBeNull();
  });

  it('should offer to stop sharing a shared mailbox', async () => {
    mockedUseHasPermissionFlag.mockReturnValue(false);

    renderMenu(buildAccount({ visibility: 'workspace' }));
    openMenu();

    fireEvent.click(await screen.findByText('Stop sharing with workspace'));

    expect(mockOpenDialog).toHaveBeenCalledWith(
      'stop-sharing-account-modal-account-1',
    );
    expect(screen.queryByText('Share with workspace')).toBeNull();
  });

  it('should send the requested visibility when a confirmation is accepted', async () => {
    mockedUseHasPermissionFlag.mockReturnValue(true);

    renderMenu(buildAccount());

    fireEvent.click(screen.getByText('confirm share-account-modal-account-1'));

    await waitFor(() =>
      expect(mockMutate).toHaveBeenCalledWith({
        variables: { input: { id: 'account-1', visibility: 'workspace' } },
      }),
    );

    fireEvent.click(
      screen.getByText('confirm stop-sharing-account-modal-account-1'),
    );

    await waitFor(() =>
      expect(mockMutate).toHaveBeenCalledWith({
        variables: { input: { id: 'account-1', visibility: 'user' } },
      }),
    );
  });
});
