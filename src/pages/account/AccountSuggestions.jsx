import SuggestionsBoard from "@/components/suggestions/SuggestionsBoard";

/** The suggestions channel inside a sub-account. The board is the same for everyone: nothing here depends on the account. */
export default function AccountSuggestions() {
  return <SuggestionsBoard title="Suggestions" />;
}
