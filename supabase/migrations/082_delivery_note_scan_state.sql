-- 082: a scanned delivery note's open questions travel with the receipt draft
-- (Gregor, 2026-12-07). Lines whose supplier article number isn't known yet
-- (and a note still waiting for its supplier) are kept on the document, so a
-- receipt scanned on the phone can be finished on the computer, where typing
-- the article names is easier. Also the notes already read, so the same note
-- isn't added twice. Shape (app-defined):
--   { "done": ["QCDEUN303390"], "pending": { "kind": "article", ... } | null }
-- Drafts only in practice; cleared by the app when nothing is pending.
begin;

alter table public.stock_documents
  add column if not exists delivery_note_scan jsonb
    check (delivery_note_scan is null or octet_length(delivery_note_scan::text) <= 65536);

commit;
