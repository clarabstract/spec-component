// Names of record files that more than one script needs. On its own, because
// commit-records.mjs loads the page's code while it runs, and that code can't
// wait for commit-records.mjs in turn.

/** What goes-ahead.mjs keeps of the items there were, without which a clone couldn't tell that one is gone. */
export const NOTED = 'review/rated-contract.json';
