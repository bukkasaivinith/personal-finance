# Pending transactions

Apply `supabase/migrations/20261212120000_pending_transactions.sql` to the Mumbai project before deploying this version. It requires the existing Split bills and IPO migrations. It supports both public tables and the separate personal_finance schema layout. No existing transaction amounts are changed by the migration.

Personal Financing → Pending transactions combines unpaid split shares, recorded IPO repayments awaiting receipt, and manually tracked amounts. Automatic records retain their original workflows: Manage split and Manage IPO open their source pages. Settling them there updates this list on the next read.

For manual records, enter who owes money, the direction, amount, description, recorded date and an optional due date. This does not post any cash movement. Record payment supports partial settlement and requires an account, category and date. Money received creates an Income transaction; money paid creates an Expense transaction. The transaction and pending payment are saved atomically. Choose categories with this classification in mind; avoid recording the payment again in Transactions.

Enable Include settled manual entries to review completed payments. Undo removes the linked transaction and reopens that portion of the pending amount. Undo existing payments before editing or deleting the original pending record. Linked payment transactions are protected from ordinary transaction edits so account balances and the pending ledger cannot diverge.

Search and direction filters affect the displayed totals. Results are paginated in groups of 50; summary totals cover the entire filtered result.

Verification: `node --test tests/pending-transactions.test.mjs`; repeat with `SPLIT_SCHEMA_TEST=separate` to verify the separate schema layout. The `Pending transactions combines` browser test covers save rejection, fresh reads, edits, repayments, undo, deletion and phone layout. The `split bills save` browser test covers the redesigned Split page and entry form.
