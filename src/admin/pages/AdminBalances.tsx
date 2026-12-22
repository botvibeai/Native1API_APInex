import { useEffect, useMemo, useState } from 'react'
import { adminApi, type AdminCryptoOrder } from '../api'
import type { BalanceTransaction } from '../types'
import {
  AdminPageHeader,
  CopyText,
  EmptyState,
  formatDate,
  SearchField,
  StatusBadge,
  useAdminMutation,
} from '../AdminShared'
import { formatUsdExact } from '../../../shared/billing'
import './AdminPages.css'

export function AdminBalances() {
  const [transactions, setTransactions] = useState<BalanceTransaction[]>([])
  const [cryptoOrders, setCryptoOrders] = useState<AdminCryptoOrder[]>([])
  const [query, setQuery] = useState('')
  const [email, setEmail] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')

  const refresh = () => {
    void Promise.all([adminApi.balances(), adminApi.cryptoPayments()])
      .then(([balanceData, cryptoData]) => {
        setTransactions(balanceData.transactions)
        setCryptoOrders(cryptoData.payments)
      })
      .catch(() => undefined)
  }

  useEffect(refresh, [])
  const { run, busy } = useAdminMutation(refresh)

  const filtered = useMemo(
    () =>
      transactions.filter((tx) =>
        `${tx.email} ${tx.type} ${tx.note}`.toLowerCase().includes(query.toLowerCase().trim()),
      ),
    [transactions, query],
  )

  const filteredCrypto = useMemo(
    () =>
      cryptoOrders.filter((order) =>
        `${order.userEmail} ${order.flow} ${order.token} ${order.network} ${order.txHash ?? ''} ${order.senderNote ?? ''}`
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
      ),
    [cryptoOrders, query],
  )

  function adjust() {
    const usd = Number(amount)
    if (!email.trim() || !Number.isFinite(usd) || Math.abs(usd) < 0.01 || !note.trim()) return
    void run(
      () => adminApi.adjustBalance({ email: email.trim(), amountUsd: usd, note }),
      'Balance adjusted',
    )
  }

  function reviewOrder(
    order: AdminCryptoOrder,
    action: 'verify' | 'approve' | 'reject',
  ) {
    const label =
      action === 'verify'
        ? 'Verified on-chain and credited'
        : action === 'approve'
          ? 'Crypto payment manually approved & credited'
          : 'Crypto payment rejected'
    void run(
      () => adminApi.reviewCryptoPayment(order.flow, order.id, { action }),
      label,
    )
  }

  return (
    <div className="admin-page">
      <AdminPageHeader
        title="Balances"
        description="Ledger of real top-ups, debits, crypto payment verification, and manual adjustments."
        actions={<SearchField value={query} onChange={setQuery} placeholder="Search transactions or TXIDs…" />}
      />

      <section className="admin-card admin-adjust-card">
        <div>
          <span className="eyebrow">Manual adjustment</span>
          <h2>Credit or debit a user balance</h2>
          <p>Enter the customer email and USD amount (positive or negative, min $0.01). Every adjustment creates a transaction and an audit log entry.</p>
        </div>
        <div className="admin-adjust-fields">
          <input
            className="input"
            type="email"
            placeholder="user@email.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <input
            className="input"
            inputMode="decimal"
            placeholder="USD, e.g. 5.00 or -1.25"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
          <input
            className="input"
            placeholder="Reason"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy || !email.trim() || !amount || !note.trim() || Math.abs(Number(amount) || 0) < 0.01}
            onClick={adjust}
          >
            Apply
          </button>
        </div>
      </section>

      <section className="admin-card admin-crypto-review-card">
        <div className="admin-card-header">
          <div>
            <span className="eyebrow">Direct crypto cashier</span>
            <h2>Crypto payment review queue</h2>
            <p>
              Automatic 5-second chain verification handles matching transfers. Use Verify, Approve, or Reject for manual review or delayed confirmations.
            </p>
          </div>
          <span className="admin-result-count">
            {filteredCrypto.filter((o) => !o.creditedAt && o.status === 'confirming').length} awaiting review
          </span>
        </div>

        <div className="admin-table-wrap admin-balances-table-wrap">
          {filteredCrypto.length === 0 ? (
            <EmptyState
              title="No crypto invoices yet"
              description="Customer crypto top-ups, subscription orders, and RPM upgrades will appear here."
            />
          ) : (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Flow</th>
                  <th>Amount</th>
                  <th>Asset</th>
                  <th>TXID / Note</th>
                  <th>Status</th>
                  <th className="table-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredCrypto.map((order) => (
                  <tr key={`${order.flow}-${order.id}`}>
                    <td>
                      <CopyText value={order.userEmail} label="Email">
                        {order.userEmail}
                      </CopyText>
                      <small>{formatDate(order.createdAt)}</small>
                    </td>
                    <td>
                      <span className="admin-chip">{order.flow}</span>
                    </td>
                    <td className="mono">
                      <strong>{formatUsdExact(order.amountUsd)}</strong>
                      <small>{order.payAmount} {order.token}</small>
                    </td>
                    <td>
                      <strong>{order.token}</strong>
                      <small>{order.network}</small>
                    </td>
                    <td>
                      {order.txHash ? (
                        <div className="admin-crypto-tx-cell">
                          <CopyText value={order.txHash} label="TXID">
                            <span className="mono">{order.txHash.slice(0, 10)}…{order.txHash.slice(-6)}</span>
                          </CopyText>
                          {order.explorerUrl ? (
                            <a
                              className="text-link"
                              href={order.explorerUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Explorer ↗
                            </a>
                          ) : null}
                        </div>
                      ) : (
                        <small className="admin-muted">Awaiting TXID</small>
                      )}
                      {order.senderNote ? <small>{order.senderNote}</small> : null}
                    </td>
                    <td>
                      <StatusBadge value={order.creditedAt ? 'completed' : order.status} />
                    </td>
                    <td className="table-actions">
                      {!order.creditedAt && order.uiStatus !== 'failed' ? (
                        <div className="admin-crypto-review-actions">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() => reviewOrder(order, 'verify')}
                          >
                            Verify
                          </button>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => reviewOrder(order, 'approve')}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={busy}
                            onClick={() => reviewOrder(order, 'reject')}
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <small className="admin-muted">
                          {order.creditedAt ? 'Credited' : 'Closed'}
                        </small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <div className="admin-card admin-table-wrap admin-balances-table-wrap">
        {filtered.length === 0 ? (
          <EmptyState
            title="No transactions yet"
            description="Top-ups and adjustments will appear here as soon as they happen."
          />
        ) : (
          <table className="admin-table admin-table-fixed-rows">
            <thead>
              <tr>
                <th>Email</th>
                <th>Type</th>
                <th>Amount</th>
                <th>Note</th>
                <th>Status</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((tx) => (
                <tr key={tx.id}>
                  <td>
                    <CopyText value={tx.email} label="Email">
                      {tx.email}
                    </CopyText>
                  </td>
                  <td>
                    <span className="admin-chip">{tx.type}</span>
                  </td>
                  <td className={`mono ${(tx.amount_cents ?? 0) >= 0 ? 'money-positive' : 'money-negative'}`}>
                    {(tx.amount_cents ?? 0) > 0 ? '+' : ''}
                    {formatUsdExact((tx.amount_cents ?? 0) / 100)}
                  </td>
                  <td>{tx.note}</td>
                  <td>
                    <StatusBadge value={tx.status} />
                  </td>
                  <td>{formatDate(tx.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
