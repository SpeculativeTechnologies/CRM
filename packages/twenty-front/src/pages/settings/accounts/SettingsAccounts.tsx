import { currentWorkspaceMemberState } from '@/auth/states/currentWorkspaceMemberState';
import { SettingsAccountsBlocklistSection } from '@/settings/accounts/components/SettingsAccountsBlocklistSection';
import { SettingsAccountsConnectedAccountsListCard } from '@/settings/accounts/components/SettingsAccountsConnectedAccountsListCard';
import { SettingsAccountsSettingsSection } from '@/settings/accounts/components/SettingsAccountsSettingsSection';
import { useMyConnectedAccounts } from '@/settings/accounts/hooks/useMyConnectedAccounts';
import { SettingsPageContainer } from '@/settings/components/SettingsPageContainer';
import { SettingsSectionSkeletonLoader } from '@/settings/components/SettingsSectionSkeletonLoader';
import { SettingsPageLayout } from '@/settings/components/layout/SettingsPageLayout';
import { useAtomStateValue } from '@/ui/utilities/state/jotai/hooks/useAtomStateValue';
import { useLingui } from '@lingui/react/macro';
import { SettingsPath } from 'twenty-shared/types';
import { getSettingsPath, isDefined } from 'twenty-shared/utils';
import { Section } from 'twenty-ui/components';

export const SettingsAccounts = () => {
  const { t } = useLingui();

  const currentWorkspaceMember = useAtomStateValue(currentWorkspaceMemberState);
  const { accounts: allAccounts, loading } = useMyConnectedAccounts();

  // Mailboxes colleagues share with the workspace are usable for sending but
  // are not this user's to manage, so they stay off the personal list.
  const currentUserWorkspaceId = currentWorkspaceMember?.userWorkspaceId;
  const ownAccounts = isDefined(currentUserWorkspaceId)
    ? allAccounts.filter(
        (account) => account.userWorkspaceId === currentUserWorkspaceId,
      )
    : allAccounts;

  return (
    <SettingsPageLayout
      title={t`Account`}
      links={[
        {
          children: t`User`,
          href: getSettingsPath(SettingsPath.ProfilePage),
        },
        { children: t`Account` },
      ]}
    >
      <SettingsPageContainer>
        {loading ? (
          <SettingsSectionSkeletonLoader />
        ) : (
          <>
            <Section.Root>
              <Section.Header
                title={t`Connected accounts`}
                description={t`Manage your internet accounts.`}
              />
              <SettingsAccountsConnectedAccountsListCard
                accounts={ownAccounts}
              />
            </Section.Root>
            <SettingsAccountsBlocklistSection />
            <SettingsAccountsSettingsSection />
          </>
        )}
      </SettingsPageContainer>
    </SettingsPageLayout>
  );
};
