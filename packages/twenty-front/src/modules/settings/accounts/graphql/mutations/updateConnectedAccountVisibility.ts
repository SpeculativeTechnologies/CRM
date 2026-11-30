import { gql } from '@apollo/client';

export const UPDATE_CONNECTED_ACCOUNT_VISIBILITY = gql`
  mutation UpdateConnectedAccountVisibility(
    $input: UpdateConnectedAccountVisibilityInput!
  ) {
    updateConnectedAccountVisibility(input: $input) {
      id
      visibility
    }
  }
`;
