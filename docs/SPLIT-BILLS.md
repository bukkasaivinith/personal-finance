# Split bills

Apply `supabase/migrations/20261210120000_split_bills.sql` to the Mumbai project before deploying this code. It supports the public table layout and the separate personal_finance schema layout. Existing transactions are unchanged.

For waivers, also apply `supabase/migrations/20261212180000_split_bill_waivers.sql` before deploying. Existing repayment records remain payments. The client can still read older records before this update, but saving a waiver requires the new database function.

For the summary cards, apply `supabase/migrations/20261212190000_split_bill_totals.sql` after the waiver migration. **Total received** counts actual repayments received from friends, excluding outgoing payments and waivers. **Total waived off** counts waived receivables and waived payables. Both cards use the repayment/waiver date, not the bill date: a November bill repaid in December contributes to December's received total. They also follow the bill-description search and cover every matching record across all pages. The bill list itself continues to use bill dates.

Analysis also shows **Total waived off**, using the same summary function and the selected period's actual waiver dates. It summarizes all split waivers in the period independently of the statement's account, category, type, source and search filters. All time passes no date bounds, including debt-only waivers outside the transaction statement's date range. The card is informational and does not add the waived expense a second time. If the summary function is unavailable, its card shows the error while the rest of Analysis continues to work.

Apply `supabase/migrations/20261213100000_split_payment_times.sql` before deploying the payment-time update. History is always expanded, newest payment date/time first. Older records without a payment time show a clearly labelled recording time from their saved creation timestamp (India time), or “Time not recorded” if unavailable. New payment times are stored with the settlement and any linked expense; no historical payment times are invented.

Open Personal Financing → Split bills, or Add transaction → Split this bill with friends. The phone entry screen also has Split this bill and View split bills buttons.

Enter the full bill, who paid, your expense category, and the number of friends. Equal shares are suggested, with any remainder of a paisa assigned deterministically. Shares can be changed and must add up to the bill. Friend categories and notes describe their shares; only the user's share contributes to expense reports.

When the user pays ₹1,000 and their share is ₹250, the account decreases by ₹1,000 and expense reports show ₹250. Friends' repayments increase the receiving account and reduce the outstanding amount, without being classified as income. Each repayment supports an amount, account, date and time.

When a friend pays, the user's share is owed until Record payment is used. That action creates the user's expense and reduces the selected account. Do not also enter the same payment as an ordinary transaction.

Transactions display the user's expense with expandable split details. The Split page manages the whole bill and repayments. Remove recorded payments before editing the original bill. Deleting a bill atomically removes its linked expenses and payments and recalculates balances.

Use **Waive amount** on a person's row to waive all or part of the unpaid balance. The date and time default to now and can be changed; the date must be on or after the bill date. When the user paid the bill, waiving a friend's share creates an Expense for that amount at the selected date and time, in the original funding account and chosen expense category. This does not debit the bank again: the original full-bill payment already included the amount. The original funding account must remain active to record the expense.

When a friend paid the bill and waives the user's debt, the action only reduces the unpaid share. It creates neither an expense nor a cash transaction. Waivers appear separately from actual payments in history and in Pending transactions details. **Undo waiver** removes the linked expense, if present, and restores the amount owed without changing bank cash. Deleting the bill removes its waivers and their linked expenses atomically. Remove payments and waivers before editing the original bill.

Validation: `node --test tests/split-bills.test.mjs`; repeat with `SPLIT_SCHEMA_TEST=separate` for the separate schema layout. Browser coverage is in `tests/finance-browser.test.mjs`, test name starting with `split bills save`.
