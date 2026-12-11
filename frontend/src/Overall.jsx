import { useState } from 'react'
import { plural } from './api.js'

export const RESULT = {
  Passed: { cls: 'ok', icon: '✓' },
  Failed: { cls: 'bad', icon: '✗' },
  'Pending review': { cls: 'warn', icon: '?' },
}

/** One sample's overall result, from the preparer/reviewer check and the supporting-documents check. */
export function overallResult(doc, support) {
  const reasons = []
  if (doc.status === 'Not Matched') reasons.push('Preparer or reviewer is not on the approved list')
  if (doc.status === 'Incomplete') reasons.push(doc.issues?.[0] || 'Prepared or Reviewed stamp is missing')
  const c = support?.counts
  if (c?.not_available) reasons.push(`${plural(c.not_available, 'transaction')} without a supporting document`)
  if (reasons.length) return { result: 'Failed', reasons }
  if (!support?.support_checked) return { result: 'Pending review', reasons: ['Supporting documents not checked yet: upload the PDF again'] }
  if (c.needs_review) return { result: 'Pending review', reasons: [`${plural(c.needs_review, 'transaction')} to check by hand (scanned pages)`] }
  return { result: 'Passed', reasons: [] }
}

export function ResultBadge({ result }) {
  const r = RESULT[result]
  return <span className={`badge ${r.cls}`}><span aria-hidden="true">{r.icon}</span> {result}</span>
}

export default function Overall({ samples, onOpen }) {
  const [filter, setFilter] = useState('all')
  const [q, setQ] = useState('')

  const count = (r) => samples.filter((s) => s.result === r).length
  const filters = [['all', 'All', samples.length], ['Passed', 'Passed', count('Passed')], ['Failed', 'Failed', count('Failed')]]
  if (count('Pending review')) filters.push(['Pending review', 'Pending review', count('Pending review')])

  const shown = samples.filter((s) =>
    (filter === 'all' || s.result === filter) &&
    (!q || [s.doc.file_name, s.doc.jv_reference, s.doc.batch_name, s.doc.preparer_name, s.doc.reviewer_name]
      .join(' ').toLowerCase().includes(q.toLowerCase())))

  const exportCsv = () => {
    const head = ['Sample', 'JV reference', 'Batch', 'Prepared by', 'Reviewed by', 'Preparer & reviewer check',
      'Transactions', 'Supporting documents available', 'Not available', 'Needs review', 'Overall result', 'Reasons']
    const rows = shown.map(({ doc: d, support: s, result, reasons }) => [
      d.file_name, d.jv_reference || '', d.batch_name || 'Unassigned', d.preparer_display || d.preparer_name || '',
      d.reviewer_display || d.reviewer_name || '', d.status, s?.transactions.length ?? '', s?.counts.available ?? '',
      s?.counts.not_available ?? '', s?.counts.needs_review ?? '', result, reasons.join('; '),
    ])
    const csv = [head, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    a.download = `control-test-results-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
  }

  return (
    <section>
      <div className="toolbar">
        <div className="filters">
          {filters.map(([key, label, n]) => (
            <button key={key} className={`chip ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>
              {label} <span className="chip-count">{n}</span>
            </button>
          ))}
          <input className="search" placeholder="Search sample, JV no., batch or name" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="actions">
          <button onClick={exportCsv} disabled={!shown.length}>Export CSV</button>
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="empty">{samples.length ? 'No samples match this filter.' : 'No samples here yet. Upload JV PDFs above.'}</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Sample</th>
                <th>Preparer &amp; reviewer</th>
                <th>Supporting documents</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ doc: d, support: s, result, reasons }) => (
                <tr key={d.id} className={`orow ${RESULT[result].cls}`}>
                  <td>
                    <div className="file">{d.file_name}</div>
                    <div className="sub">{d.jv_reference ? `Ref ${d.jv_reference} · ` : ''}{d.batch_name || 'Unassigned'}</div>
                  </td>
                  <td>
                    <button className="linklike" onClick={() => onOpen('maker')}>
                      {d.status === 'Matched' ? '✓ Matched' : d.status === 'Not Matched' ? '✗ Not matched' : '✗ Incomplete'}
                    </button>
                    <div className="sub">{[d.preparer_display || d.preparer_name, d.reviewer_display || d.reviewer_name].filter(Boolean).join(' → ') || '—'}</div>
                  </td>
                  <td>
                    {s?.support_checked ? (
                      <button className="linklike" onClick={() => onOpen('support')}>
                        {s.counts.available} of {s.transactions.length - s.counts.not_required} available
                      </button>
                    ) : <span className="muted">Not checked</span>}
                    {s?.support_checked && (s.counts.not_available > 0 || s.counts.needs_review > 0) && (
                      <div className="sub">
                        {[s.counts.not_available && `${s.counts.not_available} not available`,
                          s.counts.needs_review && `${s.counts.needs_review} need review`].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </td>
                  <td className="result-cell">
                    <ResultBadge result={result} />
                    {reasons.map((r) => <div key={r} className="reason">{r}</div>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
