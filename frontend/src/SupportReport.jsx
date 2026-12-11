import { useMemo, useState } from 'react'
import { api, json, plural } from './api.js'

export const STATUS = {
  not_available: { label: 'Not available', cls: 'bad', icon: '✗' },
  needs_review: { label: 'Needs review', cls: 'warn', icon: '?' },
  available: { label: 'Available', cls: 'ok', icon: '✓' },
  not_required: { label: 'Not required', cls: 'neutral', icon: '–' },
}
const ORDER = ['not_available', 'needs_review', 'available', 'not_required']

const money = (n) =>
  Number(n) ? Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'

function StatusBadge({ status }) {
  const s = STATUS[status]
  return <span className={`badge ${s.cls}`}><span aria-hidden="true">{s.icon}</span> {s.label}</span>
}

function Stat({ label, value, tone = '' }) {
  return (
    <div className={`stat ${tone}`}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  )
}

export default function SupportReport({ docs, refresh, notify, patch }) {
  const [filter, setFilter] = useState('issues')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState({}) // doc id -> bool (undefined = default)
  const [selected, setSelected] = useState(new Set())

  const all = useMemo(() => docs.flatMap((d) => d.transactions), [docs])
  const totals = useMemo(() => {
    const t = { total: all.length, required: all.filter((x) => x.support_required || x.manual_status).length }
    ORDER.forEach((s) => (t[s] = all.filter((x) => x.status === s).length))
    return t
  }, [all])

  const matchesFilter = (t) =>
    filter === 'all' ? true : filter === 'issues' ? t.status === 'not_available' || t.status === 'needs_review' : t.status === filter
  const matchesSearch = (d, t) =>
    !q ||
    [d.file_name, d.jv_reference, t.narration, t.journal_desc, ...t.lines.map((l) => `${l.account} ${l.account_name}`)]
      .join(' ').toLowerCase().includes(q.toLowerCase())

  const shown = docs
    .map((d) => ({ ...d, rows: d.transactions.filter((t) => matchesFilter(t) && matchesSearch(d, t)) }))
    .filter((d) => d.rows.length || (!d.support_checked && filter !== 'available' && filter !== 'not_required' && !q))

  const isOpen = (d) => open[d.id] ?? (d.counts.not_available + d.counts.needs_review > 0)
  const toggleDoc = (d) => setOpen({ ...open, [d.id]: !isOpen(d) })
  const setAll = (value) => setOpen(Object.fromEntries(docs.map((d) => [d.id, value])))

  const toggle = (id) => {
    const s = new Set(selected)
    s.has(id) ? s.delete(id) : s.add(id)
    setSelected(s)
  }
  const toggleRows = (rows) => {
    const s = new Set(selected)
    const allOn = rows.every((t) => s.has(t.id))
    rows.forEach((t) => (allOn ? s.delete(t.id) : s.add(t.id)))
    setSelected(s)
  }

  const review = async (ids, manual_status) => {
    patch(ids, { manual_status })
    setSelected(new Set())
    try {
      await api('/transactions/review', json('POST', { ids, manual_status }))
    } catch (e) {
      notify(`Couldn't save: ${e.message}`, 'error')
      refresh() // put back what the server has
    }
  }

  const saveNote = async (t, note) => {
    if ((t.note || '') === note.trim()) return
    patch([t.id], { note: note.trim() || null })
    try {
      await api(`/transactions/${t.id}/note`, json('POST', { note }))
    } catch (e) {
      notify(`Couldn't save the note: ${e.message}`, 'error')
      refresh()
    }
  }

  const exportCsv = () => {
    const head = ['File name', 'JV reference', 'Batch', 'Journal', 'Transaction', 'Category', 'Lines', 'Debit', 'Credit',
      'Support required', 'Automatic result', 'Reviewer override', 'Final status', 'Evidence pages', 'Note']
    const rows = shown.flatMap((d) => d.rows.map((t) => [
      d.file_name, d.jv_reference || '', d.batch_name || 'Unassigned', [t.journal, t.journal_desc].filter(Boolean).join(' '),
      t.narration, t.category_label, t.line_count, t.debit_total, t.credit_total, t.support_required ? 'Yes' : 'No',
      STATUS[t.auto_status].label, t.manual_status ? STATUS[t.manual_status].label : '', STATUS[t.status].label,
      t.evidence_pages.join(' '), t.note || '',
    ]))
    const csv = [head, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    a.download = `jv-supporting-documents-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
  }

  const filters = [
    ['issues', 'Needs attention', totals.not_available + totals.needs_review],
    ['not_available', 'Not available', totals.not_available],
    ['needs_review', 'Needs review', totals.needs_review],
    ['available', 'Available', totals.available],
    ['not_required', 'Not required', totals.not_required],
    ['all', 'All', totals.total],
  ]
  const selectedIds = [...selected].filter((id) => all.some((t) => t.id === id))

  return (
    <section>
      <div className="stats support-stats">
        <Stat label="Transactions" value={totals.total} />
        <Stat label="Available" value={totals.available} tone="ok" />
        <Stat label="Not available" value={totals.not_available} tone="bad" />
        <Stat label="Needs review" value={totals.needs_review} tone="warn" />
        <Stat label="Not required" value={totals.not_required} tone="neutral" />
      </div>

      <p className="muted small explain">
        Lines with the same journal and narration are summarised as one transaction. Expense or income, accrual or
        provision, and bank, payable or receivable entries need support. The tool looks for each transaction's amounts on the JV's
        supporting pages and in the reviewer's notes, and shows the pages where it found them. <b>Needs review</b> means
        nothing was found but the JV has scanned pages the tool can't read. Change any result with the status menu.
      </p>

      <div className="toolbar">
        <div className="filters">
          {filters.map(([key, label, n]) => (
            <button key={key} className={`chip ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>
              {label} <span className="chip-count">{n}</span>
            </button>
          ))}
          <input className="search" placeholder="Search transaction, account or file" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="actions">
          {selectedIds.length > 0 && (
            <select value="placeholder" aria-label="Mark selected transactions" onChange={(e) => review(selectedIds, e.target.value || null)}>
              <option value="placeholder" disabled>Mark {selectedIds.length} as…</option>
              <option value="available">✓ Available</option>
              <option value="not_available">✗ Not available</option>
              <option value="not_required">– Not required</option>
              <option value="">Automatic result</option>
            </select>
          )}
          <button onClick={() => setAll(true)}>Expand all</button>
          <button onClick={() => setAll(false)}>Collapse all</button>
          <button onClick={exportCsv} disabled={!shown.length}>Export CSV</button>
        </div>
      </div>

      {shown.length === 0 && (
        <div className="empty">{docs.length ? 'No transactions match this filter.' : 'No documents here yet.'}</div>
      )}

      {shown.map((d) => (
        <div key={d.id} className="card jv-card">
          <button className="jv-head" onClick={() => toggleDoc(d)} aria-expanded={isOpen(d)}>
            <span className={`chev ${isOpen(d) ? 'open' : ''}`} aria-hidden="true">›</span>
            <span className="jv-title">
              <span className="file">{d.file_name}</span>
              <span className="sub">
                {d.jv_reference ? `Ref ${d.jv_reference} · ` : ''}{d.batch_name || 'Unassigned'} · {plural(d.transactions.length, 'transaction')} ·{' '}
                {plural(d.support_pages.length, 'supporting page')}
                {d.unreadable_pages.length > 0 && ` (${d.unreadable_pages.length} scanned: p. ${d.unreadable_pages.join(', ')})`}
              </span>
            </span>
            <span className="jv-counts">
              {ORDER.map((s) => d.counts[s] > 0 && (
                <span key={s} className={`badge ${STATUS[s].cls}`} title={STATUS[s].label}>
                  <span aria-hidden="true">{STATUS[s].icon}</span> {d.counts[s]}<span className="sr-only"> {STATUS[s].label}</span>
                </span>
              ))}
            </span>
          </button>

          {isOpen(d) && !d.support_checked && (
            <div className="notice inset">
              This JV was uploaded before the supporting-document check existed. Upload the same PDF again to run the check.
            </div>
          )}

          {isOpen(d) && d.rows.length > 0 && (
            <div className="table-wrap flat">
              <table className="support-table">
                <thead>
                  <tr>
                    <th><input type="checkbox" aria-label="Select all in this JV" checked={d.rows.every((t) => selected.has(t.id))} onChange={() => toggleRows(d.rows)} /></th>
                    <th>Transaction</th>
                    <th>Category</th>
                    <th className="num">Debit</th>
                    <th className="num">Credit</th>
                    <th>Evidence</th>
                    <th>Supporting document</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((t) => (
                    <tr key={t.id} className={`srow ${t.status}`}>
                      <td><input type="checkbox" checked={selected.has(t.id)} onChange={() => toggle(t.id)} aria-label={`Select ${t.narration}`} /></td>
                      <td>
                        <div className="person">{t.narration}</div>
                        <details className="lines">
                          <summary>{plural(t.line_count, 'line')}{t.journal ? ` · journal ${t.journal}` : ''}</summary>
                          <ul>
                            {t.lines.map((l, i) => (
                              <li key={i}>
                                <span className="acct">{l.account}</span> {l.account_name}
                                <span className="amt">{l.side} {money(l.amount)}</span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      </td>
                      <td className="small">{t.category_label}</td>
                      <td className="num">{money(t.debit_total)}</td>
                      <td className="num">{money(t.credit_total)}</td>
                      <td className="small">
                        {t.evidence_pages.length
                          ? <>Found on p. {t.evidence_pages.join(', ')}<div className="sub">{t.evidence_amounts.map(money).join(', ')}</div></>
                          : <span className="muted">Not found</span>}
                      </td>
                      <td>
                        <StatusBadge status={t.status} />
                        <select
                          className="status-select"
                          value={t.manual_status || ''}
                          onChange={(e) => review([t.id], e.target.value || null)}
                          aria-label={`Supporting document status for ${t.narration}`}
                        >
                          <option value="">Auto: {STATUS[t.auto_status].label}</option>
                          <option value="available">✓ Available</option>
                          <option value="not_available">✗ Not available</option>
                          <option value="not_required">– Not required</option>
                        </select>
                        {t.manual_status && <div className="sub">Marked by reviewer</div>}
                      </td>
                      <td>
                        <input
                          className="note-input"
                          defaultValue={t.note || ''}
                          placeholder="Add a note"
                          onBlur={(e) => saveNote(t, e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
                          aria-label={`Note for ${t.narration}`}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
