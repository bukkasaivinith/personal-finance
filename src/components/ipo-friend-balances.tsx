import { useState } from 'react';
import { ArrowLeft, HandCoins } from 'lucide-react';
import { Link } from 'react-router';
import { EmptyPanel } from '@/components/ui';
import { formatMoney } from '@/lib/finance';
import { useFinanceReport } from '@/lib/finance-reports';
import { loadIpoFriendBalances } from '@/lib/ipo-portfolio-api';
import { viewPaths } from '@/lib/navigation';
import './ipo-portfolio.css';

export function IpoFriendBalances() {
  const [attempt, setAttempt] = useState(0);
  const { data, error } = useFinanceReport(loadIpoFriendBalances, attempt);

  return (
    <>
      <div className="ipo-subpage-actions">
        <Link className="text-button" to={viewPaths['ipo-portfolio']}><ArrowLeft size={15} aria-hidden="true" /> Back to portfolio</Link>
      </div>
      <section className="surface-card" aria-labelledby="ipo-friend-balances-title">
        <h3 id="ipo-friend-balances-title">Outstanding by friend</h3>
        {error ? <>
          <p className="form-error" role="alert">{error}</p>
          <button className="text-button" type="button" onClick={() => setAttempt((current) => current + 1)}>Try again</button>
        </> : !data ? <p className="card-note" role="status">Loading balances…</p>
          : data.length === 0 ? <EmptyPanel icon={<HandCoins size={20} />} title="No money outstanding"
            description="Money from unpaid friend-funded IPO applications will appear here." />
            : <div className="table-scroll ipo-friend-balances">
              <table aria-labelledby="ipo-friend-balances-title">
                <thead>
                  <tr>
                    <th scope="col">Friend</th>
                    <th scope="col" className="amount-column">Awaiting result</th>
                    <th scope="col" className="amount-column">Awaiting repayment</th>
                    <th scope="col" className="amount-column">Total outstanding</th>
                  </tr>
                </thead>
                <tbody>{data.map((friend) => (
                  <tr key={friend.friend_id}>
                    <td><b>{friend.holder}</b></td>
                    <td className="amount-column">{formatMoney(friend.awaiting_result)}</td>
                    <td className="amount-column">{formatMoney(friend.awaiting_repayment)}</td>
                    <td className="amount-column"><strong>{formatMoney(friend.total_outstanding)}</strong></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>}
      </section>
    </>
  );
}
