-- Opportunity timeline entries (Activity type "opportunity", data.deal_id): the opportunity window's Activity tab
-- reads them by deal (GET /v1/accounts/:a/deals/:id/activity). Imported Firestore entries carry deal_id too.
CREATE INDEX IF NOT EXISTS activities_deal ON activities (sub_account_id, (data ->> 'deal_id'), created_at DESC) WHERE data ? 'deal_id';
