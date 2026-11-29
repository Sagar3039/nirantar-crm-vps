-- Documents & Contracts (docs/vps/APPS.md; Firebase collections Document, DocumentTemplate, DocumentEvent).
-- Only e-signature documents (with `blocks`) live here; uploaded contact files of the Document collection stay with
-- the contacts module. The signing-link lookup is `doc @> {"token_hashes": [<sha256>]}` on the GIN index.
SELECT crm_docstore_create('app_documents', 'document');
SELECT crm_docstore_create('app_document_templates', 'document_template');
SELECT crm_docstore_create('app_document_events', 'document_event');
-- The daily sweep reads open documents across sub-accounts.
CREATE INDEX app_documents_open ON app_documents ((doc ->> 'status')) WHERE doc ->> 'status' IN ('sent', 'viewed', 'partially_signed');
