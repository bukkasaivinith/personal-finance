import { lazy, Suspense, useState, type FormEvent } from 'react';
import { RupeeInput } from '@/components/rupee-input';
import { AccountCreateForm, AccountPicker, CategoryPicker, TransactionKindSelect, type AccountDraft } from '@/components/transaction-pickers';
import { DatePicker } from '@/components/date-picker';
import { ModalShell } from '@/components/ui';
const SplitBillForm = lazy(() => import('@/components/split-view').then((module) => ({ default: module.SplitBillForm })));
import {
  categoriesFor,
  currentTimeKey,
  parseAmount,
  todayKey,
  type Account,
  type CategoryOption,
  type TransactionDraft,
  type Transaction,
  type TransactionKind,
  type StandardTransactionType,
} from '@/lib/finance';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export function AddAccountModal({
  accounts,
  onCreate,
  onClose,
}: {
  accounts: { name: string }[];
  onCreate: (draft: AccountDraft) => Promise<string>;
  onClose: () => void;
}) {
  return (
    <ModalShell eyebrow="Accounts" title="Add account" labelId="account-modal-title" onClose={onClose}>
      <div className="modal-form">
        <AccountCreateForm accounts={accounts} onCreate={onCreate} onCancel={onClose} />
      </div>
    </ModalShell>
  );
}

export function EditAccountModal({
  account,
  onSubmit,
  onClose,
}: {
  account: Account;
  onSubmit: (input: { name: string; description: string }) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(account.name);
  const [description, setDescription] = useState(account.description);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim()) {
      setError('Give the account a name.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSubmit({ name: name.trim(), description: description.trim() });
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  return (
    <ModalShell eyebrow="Accounts" title="Edit account" labelId="edit-account-title" onClose={onClose}>
      <form className="modal-form" onSubmit={submit}>
        <p className="modal-description">Existing transactions will use the corrected account name. Opening balance cannot be changed here.</p>
        <div className="form-grid">
          <label className="full-field">
            Account name
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={40} autoFocus />
          </label>
          <label className="full-field">
            Description (optional)
            <input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={200} />
          </label>
        </div>
        {error ? <p className="form-error">{error}</p> : null}
        <div className="modal-actions">
          <button className="secondary-button" type="button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="primary-button" type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save account'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

export function AddTransactionModal({
  accounts,
  standardTypes,
  categories,
  onClose,
  onSubmit,
  onCreateCategory,
  onUpdateCategory,
  onCreateAccount,
  onUpdateAccount,
  onSplitSaved,
  transaction,
}: {
  accounts: Account[];
  standardTypes: StandardTransactionType[];
  categories: CategoryOption[];
  onClose: () => void;
  onSubmit: (draft: TransactionDraft) => Promise<void>;
  onCreateCategory: (input: { name: string; emoji: string | null; parentId: null; transactionTypeIds: string[] }) => Promise<string>;
  onUpdateCategory: (id: string, input: { name: string; emoji: string | null; parentId: string | null; transactionTypeIds: string[] }) => Promise<void>;
  onCreateAccount: (draft: AccountDraft) => Promise<string>;
  onUpdateAccount: (id: string, input: { name: string; description: string }) => Promise<void>;
  onSplitSaved?: () => Promise<void>;
  transaction?: Transaction | null;
}) {
  const editing = Boolean(transaction);
  const [splitting, setSplitting] = useState(false);
  const [kind, setKind] = useState<TransactionKind>(transaction?.kind ?? 'expense');
  const [name, setName] = useState(transaction?.name ?? '');
  const [amount, setAmount] = useState(transaction ? String(transaction.amount) : '');
  const [categoryId, setCategoryId] = useState(transaction?.categoryId ?? '');
  const [accountId, setAccountId] = useState(transaction?.accountId ?? '');
  const [toAccountId, setToAccountId] = useState(transaction?.toAccountId ?? '');
  const [date, setDate] = useState(transaction?.date ?? todayKey());
  const [time, setTime] = useState(transaction?.time ?? currentTimeKey());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const selectedType = standardTypes.find((option) => option.kind === kind);
  const isTransfer = kind === 'transfer';
  const compatibleCategories = selectedType ? categoriesFor(categories, selectedType.id) : [];
  const activeCategoryId = compatibleCategories.some((option) => option.id === categoryId) ? categoryId : '';
  const activeAccountId = accounts.some((account) => account.id === accountId) ? accountId : '';
  const destinationAccounts = accounts.filter((account) => account.id !== activeAccountId);
  const activeToAccountId = destinationAccounts.some((account) => account.id === toAccountId) ? toAccountId : '';

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedType) {
      setError('The database update for the standard types is pending.');
      return;
    }
    const value = parseAmount(amount);
    if (!name.trim()) {
      setError('Add a name or description for this transaction.');
      return;
    }
    if (!Number.isFinite(value) || value <= 0) {
      setError('Enter an amount greater than zero.');
      return;
    }
    if (!isTransfer && !activeCategoryId) {
      setError('Choose a category that fits this transaction type.');
      return;
    }
    if (!activeAccountId) {
      setError(isTransfer ? 'Choose the account to move money from.' : 'Choose an account.');
      return;
    }
    if (isTransfer && !activeToAccountId) {
      setError('Choose the account to move money into.');
      return;
    }
    if (!date) {
      setError('Choose a date.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSubmit({
        name: name.trim(),
        typeId: selectedType.id,
        categoryId: isTransfer ? null : activeCategoryId,
        amount: value,
        date,
        time: time || null,
        accountId: activeAccountId,
        toAccountId: isTransfer ? activeToAccountId : null,
      });
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  if (splitting && !editing) return (
    <ModalShell eyebrow="Transactions" title="Split a bill" labelId="transaction-modal-title" onClose={onClose}>
      <Suspense fallback={<p role="status">Loading split form…</p>}><SplitBillForm accounts={accounts} categories={categories} standardTypes={standardTypes}
        onCancel={() => setSplitting(false)} onSaved={async () => { await onSplitSaved?.(); }} /></Suspense>
    </ModalShell>
  );

  return (
    <ModalShell eyebrow="Transactions" title={editing ? 'Edit transaction' : 'Add transaction'} labelId="transaction-modal-title" onClose={onClose}>
      {!editing ? <button className="secondary-button" type="button" onClick={() => setSplitting(true)}>Split this bill with friends</button> : null}
      <form className="modal-form" onSubmit={submit}>
        {editing ? <p className="modal-description">Update the details below. Account balances and reports recalculate from the corrected entry.</p> : null}
        <div className="form-grid">
          <label>Type<TransactionKindSelect value={kind} onChange={setKind} /></label>
          <label>
            Amount (₹)
            <RupeeInput
              value={amount}
              onValueChange={setAmount}
              placeholder="0"
              autoFocus
            />
          </label>
          <label className="full-field">
            Description
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={60}
              placeholder="e.g. Grocery run"
            />
          </label>
          {selectedType ? (
            <>
              {!isTransfer ? (
                <CategoryPicker
                  value={activeCategoryId}
                  options={compatibleCategories}
                  onChange={setCategoryId}
                  onCreate={(category) =>
                    onCreateCategory({ ...category, parentId: null, transactionTypeIds: [selectedType.id] })
                  }
                  onUpdate={onUpdateCategory}
                />
              ) : null}
              <AccountPicker
                label={isTransfer ? 'From account' : 'Account'}
                value={activeAccountId}
                accounts={accounts}
                onChange={setAccountId}
                onCreate={onCreateAccount}
                onUpdate={onUpdateAccount}
              />
              {isTransfer ? (
                <AccountPicker
                  label="To account"
                  value={activeToAccountId}
                  accounts={destinationAccounts}
                  onChange={setToAccountId}
                  onCreate={onCreateAccount}
                  onUpdate={onUpdateAccount}
                />
              ) : null}
            </>
          ) : (
            <p className="modal-description full-field">The database update for the standard types is pending.</p>
          )}
          <DatePicker label="Date" value={date} onChange={setDate} />
          <label>
            Time
            <input type="time" value={time} onChange={(event) => setTime(event.target.value)} />
          </label>
        </div>
        {error ? <p className="form-error">{error}</p> : null}
        <div className="modal-actions">
          <button className="secondary-button" type="button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="primary-button" type="submit" disabled={saving}>
            {saving ? 'Saving...' : editing ? 'Save changes' : 'Save transaction'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
