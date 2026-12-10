import { createContext, useContext } from 'react';

// The umpire desk for this event: help calls / medical timeouts, auto-assign
// line-ups and the auto-assign switch, polled once by EventWorkspaceLayout
// (useUmpireRequests) and shared with the alerts, the Match List strip and
// the Umpires page so they don't each poll.
export const UmpireDeskContext = createContext({
  requests: [],
  onDeck: [],
  phones: [], // { match_id, umpire_id, last_seen_at } for phones scoring a live match
  autoAssign: false,
  skewMs: 0,
  enabled: false,
  refresh: () => {},
  setAutoAssign: () => {},
});

export const useUmpireDesk = () => useContext(UmpireDeskContext);
