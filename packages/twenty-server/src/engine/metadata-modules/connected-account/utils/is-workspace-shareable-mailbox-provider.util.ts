import { ConnectedAccountProvider } from 'twenty-shared/types';

const WORKSPACE_SHAREABLE_MAILBOX_PROVIDERS: ReadonlySet<ConnectedAccountProvider> =
  new Set([
    ConnectedAccountProvider.GOOGLE,
    ConnectedAccountProvider.MICROSOFT,
    ConnectedAccountProvider.IMAP_SMTP_CALDAV,
  ]);

export const isWorkspaceShareableMailboxProvider = (
  provider: ConnectedAccountProvider,
): boolean => WORKSPACE_SHAREABLE_MAILBOX_PROVIDERS.has(provider);
