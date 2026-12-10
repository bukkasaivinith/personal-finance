# Split bills

Apply `supabase/migrations/20261210120000_split_bills.sql` to the Mumbai project before deploying this code. It supports the public table layout and the separate personal_finance schema layout. Existing transactions are unchanged.

Open Personal Financing → Split bills, or Add transaction → Split this bill with friends. The phone entry screen also has Split this bill and View split bills buttons.

Enter the full bill, who paid, your expense category, and the number of friends. Equal shares are suggested, with any remainder of a paisa assigned deterministically. Shares can be changed and must add up to the bill. Friend categories and notes describe their shares; only the user's share contributes to expense reports.

When the user pays ₹1,000 and their share is ₹250, the account decreases by ₹1,000 and expense reports show ₹250. Friends' repayments increase the receiving account and reduce the outstanding amount, without being classified as income. Each repayment supports an amount, account, and date.

When a friend pays, the user's share is owed until Record payment is used. That action creates the user's expense and reduces the selected account. Do not also enter the same payment as an ordinary transaction.

Transactions display the user's expense with expandable split details. The Split page manages the whole bill and repayments. Remove recorded payments before editing the original bill. Deleting a bill atomically removes its linked expenses and payments and recalculates balances.

Validation: `node --test tests/split-bills.test.mjs`; repeat with `SPLIT_SCHEMA_TEST=separate` for the separate schema layout. Browser coverage is in `tests/finance-browser.test.mjs`, test name starting with `split bills save`.
