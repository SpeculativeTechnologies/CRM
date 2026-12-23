const LARGE_CONTACT_LIST_SIZE = 20;

// Count distinct addresses on one message or event, never the sync batch.
export const isLargeContactList = (
  handles: (string | null)[],
  sender?: string,
): boolean => {
  if (handles.length < LARGE_CONTACT_LIST_SIZE) {
    return false;
  }

  const addresses = new Set<string>();
  const senderAddress = sender?.trim().toLowerCase();

  for (const handle of handles) {
    const address = handle?.trim().toLowerCase();

    if (address && address !== senderAddress) {
      addresses.add(address);
    }
  }

  return addresses.size >= LARGE_CONTACT_LIST_SIZE;
};
